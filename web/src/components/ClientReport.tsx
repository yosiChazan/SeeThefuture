import { Alert, Box, Button, Group, Loader, Modal, SegmentedControl, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { notifications } from '@mantine/notifications';
import { IconBrandWhatsapp, IconDownload, IconFileTypePdf } from '@tabler/icons-react';
import dayjs from 'dayjs';
import { useMemo, useRef, useState } from 'react';
import { ACCOUNT_KIND_HE, balanceOrder, categoryLabel, CURRENCY_SIGN } from '../lib/format';
import { useAccountEntries, useClientAccounts } from '../lib/queries';
import { buildStatement, combine, mergeFees, type AccountStatement } from '../lib/statement';

const FEES = new Set(['mgmt_fee', 'office_fee']);
import { supabase } from '../lib/supabase';
import type { Currency } from '../lib/types';

// A client's statement from the chat (SPEC decision 208): dates and a level (a line per month, or
// every entry), a preview, and then it goes to the client as a PDF in WhatsApp, or is downloaded.
// The PDF is a picture of the preview, so it looks exactly as shown. It carries no name or mark of
// the company (decision 208): a statement of the client's account, nothing more.

const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const monthHe = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const d = (s: string) => s.split('-').reverse().join('.');
const fmt = (n: number, c: string) => `${new Intl.NumberFormat('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ${CURRENCY_SIGN[c as Currency] ?? c}`;
// Numbers keep their sign on the left inside Hebrew text.
const N = ({ v, c }: { v: number; c: string }) => <span dir="ltr" style={{ unicodeBidi: 'isolate', color: v < 0 ? '#c92a2a' : undefined }}>{fmt(v, c)}</span>;

export function ClientReport({ partyId, name, conversationId, canSend, onClose, onSent }: {
  partyId: string; name: string; conversationId: string; canSend: boolean; onClose: () => void; onSent: () => void;
}) {
  const [from, setFrom] = useState(dayjs().subtract(3, 'month').startOf('month').format('YYYY-MM-DD'));
  const [to, setTo] = useState(dayjs().format('YYYY-MM-DD'));
  // The report goes out as "date + balances" by default (decision 256).
  const [level, setLevel] = useState<'combined' | 'summary' | 'detail'>('combined');
  const [caption, setCaption] = useState(`שלום, מצורף דוח החשבון שלך לתקופה ${d(from)}–${d(to)}.`);
  const [busy, setBusy] = useState<'send' | 'download' | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  const accounts = useClientAccounts(partyId);
  const ids = (accounts.data ?? []).map((a) => a.id);
  const entries = useAccountEntries(ids);
  const statements = useMemo<AccountStatement[]>(() => buildStatement(
    [...(accounts.data ?? [])].sort(balanceOrder).map((a) => ({
      id: a.id, currency: a.currency,
      title: a.kind === 'client_bank' ? `הופקד בחשבון שלך (${a.currency})` : `${ACCOUNT_KIND_HE[a.kind] ?? a.kind}${a.holder ? ` · ${a.holder.display_name}` : ''} (${a.currency})`,
    })),
    mergeFees((entries.data ?? []).filter((e) => e.account_id).map((e) => {
      // The manager's fee and the company's are one line for the client (decision 255).
      const fee = FEES.has(e.transaction.category);
      return {
        account_id: e.account_id!, amount: Number(e.amount), on: e.transaction.occurred_on, fee,
        label: fee ? 'דמי ניהול' : [categoryLabel(e.transaction.category), e.transaction.description].filter(Boolean).join(' · '),
        place: e.property ? `${e.property.building?.name ?? ''} ${e.property.unit_no}`.trim() : null,
      };
    }), from, to), from, to), [accounts.data, entries.data, from, to]);
  const fileName = `דוח ${name} ${d(from)}-${d(to)}.pdf`;

  // The preview as an A4 PDF, page after page.
  async function pdf(): Promise<Blob> {
    const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')]);
    const canvas = await html2canvas(preview.current!, { scale: 2, backgroundColor: '#ffffff' });
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    doc.setProperties({ title: 'דוח חשבון', author: '', creator: '', subject: '', keywords: '' });   // no company name in the file either
    const w = 190, pageH = 277;
    const pxPerMm = canvas.width / w;
    const slice = Math.floor(pageH * pxPerMm);
    for (let y = 0, page = 0; y < canvas.height; y += slice, page++) {
      const part = document.createElement('canvas');
      part.width = canvas.width; part.height = Math.min(slice, canvas.height - y);
      part.getContext('2d')!.drawImage(canvas, 0, y, canvas.width, part.height, 0, 0, canvas.width, part.height);
      if (page) doc.addPage();
      doc.addImage(part.toDataURL('image/jpeg', 0.92), 'JPEG', 10, 10, w, part.height / pxPerMm);
    }
    return doc.output('blob');
  }
  // The PDF itself before sending: opened in a new tab to look at, or saved.
  async function download(open: boolean) {
    // The tab opens on the click itself, or the browser blocks it.
    const tab = open ? window.open('', '_blank') : null;
    setBusy('download');
    try {
      const url = URL.createObjectURL(await pdf());
      if (tab) tab.location.href = url;
      else { const a = document.createElement('a'); a.href = url; a.download = fileName; a.click(); }
    } catch (e) {
      tab?.close();
      notifications.show({ color: 'red', title: 'הפקת ה-PDF נכשלה', message: (e as Error).message });
    } finally { setBusy(null); }
  }
  async function send() {
    setBusy('send');
    try {
      const bytes = new Uint8Array(await (await pdf()).arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const { error } = await supabase.functions.invoke('whatsapp-send', { body: { conversation_id: conversationId, document: { base64: btoa(bin), file_name: fileName, caption: caption.trim() || undefined } } });
      if (error) {
        let msg = error.message;
        try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* keep */ }
        throw new Error(msg);
      }
      notifications.show({ color: 'teal', message: 'הדוח נשלח' });
      onSent(); onClose();
    } catch (e) { notifications.show({ color: 'red', title: 'השליחה נכשלה', message: (e as Error).message }); } finally { setBusy(null); }
  }

  const loading = accounts.isLoading || entries.isLoading;
  return (
    <Modal opened onClose={onClose} title={`דוח ל${name}`} size={860}>
      <Stack>
        <Group align="flex-end" gap="sm">
          <DateInput label="מתאריך" valueFormat="DD.MM.YYYY" value={from} onChange={(x) => x && setFrom(dayjs(x).format('YYYY-MM-DD'))} w={140} />
          <DateInput label="עד תאריך" valueFormat="DD.MM.YYYY" value={to} onChange={(x) => x && setTo(dayjs(x).format('YYYY-MM-DD'))} w={140} />
          <SegmentedControl value={level} onChange={(x) => setLevel(x as typeof level)} data={[{ value: 'combined', label: 'תאריך + יתרות' }, { value: 'summary', label: 'סיכום לפי חודש' }, { value: 'detail', label: 'כל השורות לפי חשבון' }]} />
        </Group>
        <Group justify="space-between"><Text size="sm" fw={600}>תצוגה מקדימה</Text>
          <Group gap="xs">
            <Button size="xs" variant="default" leftSection={<IconFileTypePdf size={14} />} loading={busy === 'download'} disabled={loading || !!busy || !statements.length} onClick={() => download(true)}>צפייה ב-PDF</Button>
            <Button size="xs" variant="light" leftSection={<IconDownload size={14} />} loading={busy === 'download'} disabled={loading || !!busy || !statements.length} onClick={() => download(false)}>הורדת PDF</Button>
          </Group></Group>
        <Box style={{ border: '1px solid #dee2e6', maxHeight: '55vh', overflow: 'auto', background: '#f1f3f5', padding: 8 }}>
          {loading ? <Group justify="center" p="xl"><Loader size="sm" /></Group> : (
            <div ref={preview} dir="rtl" style={{ width: 760, margin: '0 auto', background: '#fff', padding: 28, fontFamily: 'Heebo, Arial, sans-serif', color: '#212529' }}>
              <Group justify="space-between" align="flex-start">
                <div><Title order={3}>דוח חשבון</Title><Text size="sm">{name}</Text></div>
              </Group>
              <Text size="sm" mt={6} mb="md">תקופה: {d(from)} – {d(to)} · הופק {dayjs().format('DD.MM.YYYY')}</Text>
              {!statements.length && <Text c="dimmed">אין תנועות בתקופה.</Text>}
              {level === 'combined' && statements.length > 0 && (() => {
                const all = combine(statements);
                const cur = (i: number) => statements[i].account.currency;
                const head: React.CSSProperties = { whiteSpace: 'normal', lineHeight: 1.2, fontSize: 10, borderInlineStart: '1px solid #dee2e6' };
                const cell: React.CSSProperties = { whiteSpace: 'nowrap', borderInlineStart: '1px solid #dee2e6' };
                return (
                  <Table fz="xs" verticalSpacing={3} withRowBorders>
                    <Table.Thead>
                      <Table.Tr><Table.Th>תאריך</Table.Th><Table.Th>פירוט</Table.Th><Table.Th>דירה</Table.Th><Table.Th>סכום</Table.Th>
                        {statements.map((s) => <Table.Th key={s.account.id} style={head}>יתרה: {s.account.title}</Table.Th>)}</Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      <Table.Tr bg="gray.0"><Table.Td colSpan={4} fw={600}>יתרה ב-{d(from)}</Table.Td>
                        {all.opening.map((v, i) => <Table.Td key={i} fw={600} style={cell}><N v={v} c={cur(i)} /></Table.Td>)}</Table.Tr>
                      {all.lines.map((l, j) => (
                        <Table.Tr key={j}>
                          <Table.Td style={{ whiteSpace: 'nowrap' }}>{d(l.on)}</Table.Td><Table.Td>{l.label}</Table.Td><Table.Td>{l.place ?? ''}</Table.Td>
                          <Table.Td style={{ whiteSpace: 'nowrap' }}><N v={l.amount} c={cur(l.account)} /></Table.Td>
                          {l.balances.map((v, i) => <Table.Td key={i} style={{ ...cell, fontWeight: i === l.account ? 700 : undefined, color: i === l.account ? undefined : '#868e96' }}><N v={v} c={cur(i)} /></Table.Td>)}
                        </Table.Tr>
                      ))}
                      <Table.Tr bg="gray.0"><Table.Td colSpan={4} fw={700}>יתרה ב-{d(to)}</Table.Td>
                        {all.closing.map((v, i) => <Table.Td key={i} fw={700} style={cell}><N v={v} c={cur(i)} /></Table.Td>)}</Table.Tr>
                    </Table.Tbody>
                  </Table>
                );
              })()}
              {level !== 'combined' && statements.map((s) => {
                const c = s.account.currency;
                return (
                  <div key={s.account.id} style={{ marginBottom: 22 }}>
                    <Text fw={700} size="sm" mb={4} style={{ borderBottom: '2px solid #1c7ed6', paddingBottom: 2 }}>{s.account.title}</Text>
                    <Table fz="xs" verticalSpacing={3} withRowBorders>
                      <Table.Tbody>
                        <Table.Tr bg="gray.0"><Table.Td colSpan={level === 'summary' ? 4 : 3} fw={600}>יתרה ב-{d(from)}</Table.Td><Table.Td fw={600}><N v={s.opening} c={c} /></Table.Td></Table.Tr>
                        {level === 'summary' ? <>
                          <Table.Tr><Table.Th>חודש</Table.Th><Table.Th>הכנסות</Table.Th><Table.Th>הוצאות</Table.Th><Table.Th>נטו</Table.Th><Table.Th>יתרה</Table.Th></Table.Tr>
                          {s.months.map((m) => <Table.Tr key={m.month}><Table.Td>{monthHe(m.month)}</Table.Td><Table.Td><N v={m.income} c={c} /></Table.Td><Table.Td><N v={m.expenses} c={c} /></Table.Td><Table.Td><N v={m.net} c={c} /></Table.Td><Table.Td><N v={m.balance} c={c} /></Table.Td></Table.Tr>)}
                        </> : <>
                          <Table.Tr><Table.Th>תאריך</Table.Th><Table.Th>פירוט</Table.Th><Table.Th>דירה</Table.Th><Table.Th>סכום</Table.Th><Table.Th>יתרה</Table.Th></Table.Tr>
                          {s.lines.map((l, i) => <Table.Tr key={i}><Table.Td style={{ whiteSpace: 'nowrap' }}>{d(l.on)}</Table.Td><Table.Td>{l.label}</Table.Td><Table.Td>{l.place ?? ''}</Table.Td><Table.Td><N v={l.amount} c={c} /></Table.Td><Table.Td><N v={l.balance} c={c} /></Table.Td></Table.Tr>)}
                        </>}
                        <Table.Tr bg="gray.0"><Table.Td colSpan={level === 'summary' ? 4 : 3} fw={700}>יתרה ב-{d(to)} (הכנסות <N v={s.income} c={c} />, הוצאות <N v={s.expenses} c={c} />)</Table.Td><Table.Td fw={700}><N v={s.closing} c={c} /></Table.Td></Table.Tr>
                      </Table.Tbody>
                    </Table>
                  </div>
                );
              })}
            </div>
          )}
        </Box>
        <TextInput label="הודעה שתישלח עם הקובץ" value={caption} onChange={(e) => setCaption(e.currentTarget.value)} />
        {!canSend && <Alert color="orange">הלקוח לא כתב ב-24 השעות האחרונות: וואטסאפ מאפשר לשלוח קובץ רק אחרי שהוא כותב (אפשר לשלוח לו תבנית קודם). אפשר להוריד את הקובץ.</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>ביטול</Button>
          <Button variant="default" leftSection={<IconFileTypePdf size={16} />} loading={busy === 'download'} disabled={loading || !!busy || !statements.length} onClick={() => download(true)}>צפייה ב-PDF</Button>
          <Button variant="light" leftSection={<IconDownload size={16} />} loading={busy === 'download'} disabled={loading || !!busy || !statements.length} onClick={() => download(false)}>הורדת PDF</Button>
          <Button color="green" leftSection={<IconBrandWhatsapp size={16} />} loading={busy === 'send'} disabled={loading || !!busy || !canSend || !statements.length} onClick={send}>שליחה ללקוח בוואטסאפ</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
