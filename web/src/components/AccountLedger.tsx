import { Affix, Alert, Button, Checkbox, CloseButton, Group, Modal, Paper, SegmentedControl, Select, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccess } from '../lib/access';
import { must, supabase } from '../lib/supabase';
import { useState } from 'react';
import { DateInput } from '@mantine/dates';
import dayjs from 'dayjs';
import { ACCOUNT_KIND_HE, balanceOrder, categoryLabel, amountLabel, date, money, owners, propertyTitle } from '../lib/format';
import { useProperties } from '../lib/queries';
import type { EntryRow } from '../lib/queries';
import { nextSort, sortLedger, type LedgerKey, type LedgerSort } from '../lib/ledgerSort';
import { toggleRows, totalsByCurrency } from '../lib/selection';
import { SourceBadge, useTransactionSources, type TxnSource } from './SourceBadge';
import { VerifiedBadge, useVerifications, type Verification } from './TransferVerified';
import { ExportButtons } from './ExportButtons';
import type { Account, Currency } from '../lib/types';
import { PartyLink } from './EntityLinks';
import { censorEntries, isMerged } from '../lib/censor';

const FROM = '2026-01-01';

// A column title that sorts the table on a click, up and down (decision 147).
function SortTh({ k, sort, set, w, children }: { k: LedgerKey; sort: LedgerSort; set: (s: LedgerSort) => void; w?: number; children: React.ReactNode }) {
  const on = sort.key === k;
  return (
    <Table.Th w={w} onClick={() => set(nextSort(sort, k))} style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}>
      {children} <Text span size="xs" c={on ? undefined : 'dimmed'}>{on ? (sort.desc ? '▼' : '▲') : '↕'}</Text>
    </Table.Th>
  );
}
// Marking rows to add them up (decision 148): a click on a row (Shift: the whole range from the
// last click), or its box; the header's box marks or clears every row shown. The total of what
// is marked, per currency, floats at the bottom of the screen.
export interface Marks { selected: Set<string>; toggle: (order: string[], id: string, shift: boolean) => void; setMany: (ids: string[], on: boolean) => void }
function useMarks(): Marks & { clear: () => void } {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [last, setLast] = useState<string | null>(null);
  return {
    selected,
    toggle: (order, id, shift) => { setSelected((s) => toggleRows(s, order, id, last, shift)); setLast(id); },
    setMany: (ids, on) => setSelected((s) => { const n = new Set(s); for (const x of ids) { if (on) n.add(x); else n.delete(x); } return n; }),
    clear: () => { setSelected(new Set()); setLast(null); },
  };
}
const rowClick = (m: Marks, order: string[], id: string) => (ev: React.MouseEvent) => {
  if ((ev.target as HTMLElement).closest('button, a, input')) return;
  if (ev.shiftKey) window.getSelection()?.removeAllRanges();
  m.toggle(order, id, ev.shiftKey);
};
const markStyle = (on: boolean) => ({ cursor: 'pointer', backgroundColor: on ? 'var(--mantine-color-blue-light)' : undefined });
function MarkAll({ m, ids }: { m: Marks; ids: string[] }) {
  const n = ids.filter((x) => m.selected.has(x)).length;
  return <Table.Th w={32}><Checkbox size="xs" aria-label="סימון הכל" checked={n > 0 && n === ids.length} indeterminate={n > 0 && n < ids.length} onChange={() => m.setMany(ids, n < ids.length)} /></Table.Th>;
}
function MarkBox({ m, order, id }: { m: Marks; order: string[]; id: string }) {
  return <Table.Td><Checkbox size="xs" aria-label="סימון" checked={m.selected.has(id)} onChange={() => undefined}
    onClick={(ev) => { ev.stopPropagation(); m.toggle(order, id, ev.shiftKey); }} /></Table.Td>;
}

// Editing (an entry made by hand) and voiding (any posted transaction, by finance; decision 153).
type Edit = { can: (e: EntryRow) => boolean; open: (transactionId: string) => void };
function Actions({ e, edit, onVoid }: { e: EntryRow; edit?: Edit; onVoid?: (e: EntryRow) => void }) {
  const access = useAccess();
  if (isMerged(e) || !onVoid) return <Table.Td />;
  const canVoid = access.isAdmin || (!!e.transaction.country_code && access.canApprove(e.transaction.country_code as never));
  return (
    <Table.Td style={{ whiteSpace: 'nowrap' }}>
      {edit?.can(e) && <Button size="compact-xs" variant="subtle" onClick={() => edit.open(e.transaction.id)}>עריכה</Button>}
      {canVoid && <Button size="compact-xs" variant="subtle" color="red" onClick={() => onVoid(e)}>ביטול</Button>}
    </Table.Td>
  );
}

// The marked movements to another apartment (decision 238): each is voided here and posted again there.
function MoveToProperty({ entries, all, onClose }: { entries: EntryRow[]; all: EntryRow[]; onClose: (done: boolean) => void }) {
  const qc = useQueryClient();
  const properties = useProperties();
  const txns = [...new Set(entries.map((e) => e.transaction.id))];
  const country = entries[0]?.transaction.country_code;
  const from = new Set(entries.map((e) => e.property?.id).filter(Boolean));
  const [target, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = (properties.data ?? []).filter((p) => p.country_code === country && !from.has(p.id))
    .map((p) => ({ value: p.id, label: `${propertyTitle(p)} · ${owners(p) || 'ללא בעלים'}` }));
  // A movement moves whole (decision 238): when only some of its lines shown here are marked (one
  // side of a conversion, a transfer's leg), nothing moves, and the movements are named.
  const markedIds = new Set(entries.map((e) => e.id));
  const partial = [...new Set(entries.map((e) => e.transaction.id))].map((id) => {
    const lines = all.filter((e) => e.transaction.id === id);
    return { id, lines, missing: lines.filter((e) => !markedIds.has(e.id)) };
  }).filter((t) => t.missing.length > 0);
  const line = (e: EntryRow) => `${money(Number(e.amount), e.currency as Currency)}${e.property?.building ? ` · ${unitOf(e)}` : ''}`;
  if (partial.length) return (
    <Modal opened onClose={() => onClose(false)} title="שיוך לנכס אחר: לא בוצע">
      <Stack>
        <Alert color="red">סומן רק חלק מ{partial.length === 1 ? 'תנועה' : `-${partial.length} תנועות`}. תנועה עוברת לנכס אחר רק בשלמותה, כי החלקים שלה (למשל שני הצדדים של המרה) הם פעולה אחת. שום דבר לא הועבר.</Alert>
        {partial.map((t) => (
          <Paper key={t.id} withBorder p="xs">
            <Text size="sm" fw={600}>{date(t.lines[0].transaction.occurred_on)} · {typeOf(t.lines[0])} · {descOf(t.lines[0])}</Text>
            <Text size="xs">סומן: {t.lines.filter((e) => markedIds.has(e.id)).map(line).join(' · ')}</Text>
            <Text size="xs" c="red.7">לא סומן: {t.missing.map(line).join(' · ')}</Text>
          </Paper>
        ))}
        <Text size="sm">אפשר לסמן גם את החלקים החסרים ולנסות שוב, או להוריד את הסימון מהתנועות האלה.</Text>
        <Group justify="flex-end"><Button variant="default" onClick={() => onClose(false)}>סגירה</Button></Group>
      </Stack>
    </Modal>
  );
  async function go() {
    setBusy(true); setError(null);
    const { data, error: err } = await supabase.rpc('move_to_property', { p_txns: txns, p_property: target, p_reason: reason.trim() });
    setBusy(false);
    if (err) { setError(err.message.includes('has no owner') ? 'לנכס שנבחר אין בעלים בתאריך של אחת התנועות' : err.message); return; }
    notifications.show({ color: 'teal', message: `${data} תנועות הועברו. הקודמות בוטלו ונשארות בהיסטוריה` });
    await qc.invalidateQueries();
    onClose(true);
  }
  return (
    <Modal opened onClose={() => onClose(false)} title="שיוך לנכס אחר">
      <Stack>
        <Text size="sm">{txns.length} תנועות יבוטלו כאן וירשמו מחדש בנכס שנבחר, באותו תאריך, סוג, תיאור וסכום, אצל הבעלים של הנכס ההוא. תנועה מדוח נשארת מקושרת לדוח. דמי ניהול של STF עוברים יחד עם השכירות.</Text>
        <Select label="לנכס" searchable data={options} value={target} onChange={setTarget} required />
        <TextInput label="סיבה" required placeholder="למשל: הדירה התפצלה, השורות של אדלינה שייכות ל-31-SMALL" value={reason} onChange={(x) => setReason(x.currentTarget.value)} />
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => onClose(false)}>ביטול</Button>
          <Button color="grape" onClick={go} loading={busy} disabled={!target || !reason.trim()}>העברה</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const WORD = 'מחיקה';
function VoidTxn({ e, onClose }: { e: EntryRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true); setError(null);
    const { error: err } = await supabase.rpc('void_transaction', { p_txn: e.transaction.id, p_reason: reason });
    setBusy(false);
    if (err) { setError(err.message); return; }
    notifications.show({ color: 'teal', message: 'התנועה בוטלה. היא נשארת בהיסטוריה כמבוטלת' });
    await qc.invalidateQueries();
    onClose();
  }
  return (
    <Modal opened onClose={onClose} title="ביטול תנועה">
      <Stack>
        <Text size="sm">{date(e.transaction.occurred_on)} · {typeOf(e)} · {descOf(e)}</Text>
        <Text size="sm">כל השורות של התנועה (בכל החשבונות ואצל כל הבעלים) יבוטלו, וגם השורה שלה בקופה, אם יש. התנועה נשארת בהיסטוריה כמבוטלת, עם מי ביטל, מתי ולמה.</Text>
        <TextInput label="סיבה" required placeholder="למשל: נרשם פעמיים" value={reason} onChange={(x) => setReason(x.currentTarget.value)} />
        <TextInput label={`לאישור, כתבו "${WORD}"`} value={typed} onChange={(x) => setTyped(x.currentTarget.value)} />
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>חזרה</Button>
          <Button color="red" onClick={go} loading={busy} disabled={typed.trim() !== WORD || !reason.trim()}>ביטול התנועה</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

// Voided transactions of these accounts, struck through, with who, when and why.
function Voided({ accountIds }: { accountIds: string[] }) {
  const q = useQuery({
    queryKey: ['voided', accountIds],
    queryFn: async () => must(await supabase.from('entries').select('id, amount, currency, memo, property:properties(id, unit_no, building:buildings(name, name_he, project:projects(name, name_he), city:cities(name_en))), transaction:transactions!inner(id, occurred_on, category, description, status, voided_at, void_reason, voided_by)')
      .in('account_id', accountIds).eq('transaction.status', 'void').order('id').limit(1000)) as unknown as
      { id: string; amount: number; currency: string; memo: string | null; property: EntryRow['property']; transaction: { id: string; occurred_on: string; category: string; description: string | null; voided_at: string | null; void_reason: string | null } }[],
  });
  const rows = [...(q.data ?? [])].sort((a, b) => b.transaction.occurred_on.localeCompare(a.transaction.occurred_on));
  return (
    <Paper withBorder p="sm">
      <Text fw={600} size="sm" mb="xs">תנועות שבוטלו ({rows.length})</Text>
      {!rows.length ? <Text size="sm" c="dimmed">{q.isLoading ? 'טוען…' : 'אין'}</Text> : (
        <Table.ScrollContainer minWidth={600}>
          <Table fz="sm" verticalSpacing={4}>
            <Table.Thead><Table.Tr><Table.Th>תאריך</Table.Th><Table.Th>דירה</Table.Th><Table.Th>תיאור</Table.Th><Table.Th>סכום</Table.Th><Table.Th>בוטלה</Table.Th><Table.Th>סיבה</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>{rows.map((e) => (
              <Table.Tr key={e.id} c="dimmed">
                <Table.Td td="line-through">{date(e.transaction.occurred_on)}</Table.Td>
                <Table.Td td="line-through"><Text size="xs">{unitOf(e as unknown as EntryRow)}</Text></Table.Td>
                <Table.Td td="line-through"><Text size="sm" lineClamp={1}>{e.memo ?? e.transaction.description ?? ''}</Text></Table.Td>
                <Table.Td td="line-through" style={{ whiteSpace: 'nowrap' }}>{money(Number(e.amount), e.currency as Currency)}</Table.Td>
                <Table.Td>{e.transaction.voided_at ? date(e.transaction.voided_at.slice(0, 10)) : '—'}</Table.Td>
                <Table.Td>{e.transaction.void_reason ?? ''}</Table.Td>
              </Table.Tr>
            ))}</Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Paper>
  );
}

const r2 = (n: number) => Math.round(n * 100) / 100;
// The verification of the transfers to owners among the rows shown (decision 293).
type VerifiedRows = { map: Map<string, Verification>; entries: Set<string> };
function Verified({ e, v }: { e: EntryRow; v?: VerifiedRows }) {
  if (!v?.entries.has(e.id)) return null;
  return <><br /><VerifiedBadge v={v.map.get(e.transaction.id)} /></>;
}
const typeOf = (e: EntryRow) => categoryLabel(e.transaction.category, e.property?.building?.city?.name_en);
// The apartment a row belongs to (decision 155), on a client's card.
const unitOf = (e: EntryRow) => (e.property?.building ? propertyTitle({ unit_no: e.property.unit_no, building: e.property.building }) : '');
const descOf = (e: EntryRow) => e.memo ?? e.transaction.description ?? '';

// One card per account: entries with a running total. From 2026 by default, with
// everything before 1.1.2026 summed into one opening line; or the whole history.
// On a property card only that property's entries are given, so the total is the
// property's share of the account, and the account's owner is named.
// Shown by date by default (SPEC decision 122): one list, newest first, with the account and the
// currency of each entry, and no running total (it would mix accounts and currencies); or one
// card per account as above.
// `edit`: an edit button on a row the user may edit (SPEC decision 119: a movement entered by
// hand, by its author or an admin).
// `clientIds`: on a property's card, its owners; the censored view keeps only their accounts.
export function AccountLedger({ accounts, entries: all, property = false, edit: editAll, title = 'תנועות', clientIds }: {
  accounts: Account[]; entries: EntryRow[]; property?: boolean; edit?: { can: (e: EntryRow) => boolean; open: (transactionId: string) => void }; title?: string; clientIds?: string[];
}) {
  // Censored (decision 303): as the client sees it, to print or export; read only.
  const [censored, setCensored] = useState(false);
  const owners = clientIds ? new Set(clientIds) : null;
  const beneficiary = new Map(accounts.map((a) => [a.id, a.beneficiary?.id]));
  const edit = censored ? undefined : editAll;
  const onVoid = censored ? undefined : (e: EntryRow) => setVoiding(e);
  const [range, setRange] = useState<'2026' | 'all' | 'custom'>('2026');
  // A range of dates (decision 307): what is before it is one opening line, what is after it is left out.
  const [cFrom, setCFrom] = useState(dayjs().startOf('year').format('YYYY-MM-DD'));
  const [cTo, setCTo] = useState(dayjs().format('YYYY-MM-DD'));
  const from = range === '2026' ? FROM : range === 'custom' ? cFrom : null;
  const to = range === 'custom' ? cTo : null;
  const period = range === '2026' ? 'מתחילת 2026' : range === 'custom' ? `${date(cFrom)}–${date(cTo)}` : 'כל התנועות';
  const inRange = to ? all.filter((e) => e.transaction.occurred_on <= to) : all;
  const entries = censored ? censorEntries(inRange, (id) => !owners || owners.has(beneficiary.get(id) ?? ''), from ?? undefined) : inRange;
  const [view, setView] = useState<'date' | 'account' | 'both'>('date');
  const [sortA, setSortA] = useState<LedgerSort>({ key: 'date', desc: false });
  const marks = useMarks();
  const [voiding, setVoiding] = useState<EntryRow | null>(null);
  const [showVoid, setShowVoid] = useState(false);
  const [moving, setMoving] = useState(false);
  const access = useAccess();
  // Moving marked movements to another apartment (decision 238): finance of their country, or an admin.
  const canMove = (es: EntryRow[]) => !censored && es.length > 0 && es.every((e) => e.transaction.status === 'posted' && !!e.property
    && (access.isAdmin || (!!e.transaction.country_code && access.canApprove(e.transaction.country_code as never) && e.transaction.import_batch_id === null)));
  const marked = entries.filter((e) => marks.selected.has(e.id));
  const sums = totalsByCurrency(marked.map((e) => ({ amount: Number(e.amount), currency: e.currency })));
  const shown = accounts.filter((a) => entries.some((e) => e.account_id === a.id));
  // The source column shows only for the viewer who may see a source here (decision 138).
  const sources = useTransactionSources(all.map((e) => e.transaction.id));
  const showSrc = !censored && (sources.data?.size ?? 0) > 0;
  // Transfers into an owner's own account show whether they were verified (decision 293).
  const clientBank = new Set(accounts.filter((a) => a.kind === 'client_bank').map((a) => a.id));
  const transfers = all.filter((e) => e.transaction.category === 'transfer' && Number(e.amount) > 0 && clientBank.has(e.account_id ?? ''));
  const verifications = useVerifications(transfers.map((e) => e.transaction.id));
  const verified = verifications.data ? { map: verifications.data, entries: new Set(transfers.map((e) => e.id)) } : undefined;
  return (
    <Stack>
      <Group gap="sm">
        <SegmentedControl value={view} onChange={(v) => setView(v as 'date' | 'account' | 'both')} w="fit-content"
          data={[{ value: 'date', label: 'לפי תאריך' }, { value: 'account', label: 'לפי קופה' }, { value: 'both', label: 'תאריך + יתרות' }]} />
        <SegmentedControl value={range} onChange={(v) => setRange(v as '2026' | 'all' | 'custom')} w="fit-content"
          data={[{ value: '2026', label: 'מתחילת 2026' }, { value: 'all', label: 'כל התנועות' }, { value: 'custom', label: 'טווח תאריכים' }]} />
        {range === 'custom' && <>
          <DateInput size="xs" aria-label="מתאריך" placeholder="מתאריך" valueFormat="DD.MM.YYYY" value={cFrom} maxDate={cTo} onChange={(x) => x && setCFrom(dayjs(x).format('YYYY-MM-DD'))} w={115} />
          <Text size="xs">עד</Text>
          <DateInput size="xs" aria-label="עד תאריך" placeholder="עד תאריך" valueFormat="DD.MM.YYYY" value={cTo} minDate={cFrom} onChange={(x) => x && setCTo(dayjs(x).format('YYYY-MM-DD'))} w={115} />
        </>}
        <Switch size="sm" label="הצגת מבוטלות" checked={showVoid} onChange={(x) => setShowVoid(x.currentTarget.checked)} />
        <Switch size="sm" label="מצונזר (כמו בדוח ללקוח)" checked={censored} onChange={(x) => { setCensored(x.currentTarget.checked); marks.clear(); }} />
        {view === 'account' && !!shown.length && (
          // Every account as shown: its rows in the order chosen, with the running total (decision 230).
          <ExportButtons title={title} subtitle={`לפי קופה · ${period}`}
            headers={['קופה', 'תאריך', 'סוג', ...(property ? [] : ['דירה']), 'תיאור', 'מטבע', 'סכום', 'מצטבר']}
            rows={() => shown.flatMap((a) => {
              const mine = entries.filter((e) => e.account_id === a.id);
              const before = from ? mine.filter((e) => e.transaction.occurred_on < from) : [];
              const rows = from ? mine.filter((e) => e.transaction.occurred_on >= from) : mine;
              let run = before.reduce((x, e) => x + Number(e.amount), 0);
              const open = run;
              const totals = new Map(rows.map((e) => [e.id, (run += Number(e.amount))]));
              const sorted = sortLedger(rows, sortA, (e) => ({ date: e.transaction.occurred_on, type: typeOf(e), desc: descOf(e), unit: unitOf(e), amount: Number(e.amount), source: sources.data?.get(e.transaction.id)?.source ?? '' }));
              const name = `${accountName(a, property)} · ${a.currency}`;
              return [
                ...(from ? [[name, date(from), 'יתרת פתיחה', ...(property ? [] : ['']), `${before.length} תנועות קודמות`, a.currency, null, r2(open)]] : []),
                ...sorted.map((e) => [name, date(e.transaction.occurred_on), typeOf(e), ...(property ? [] : [unitOf(e)]), descOf(e), e.currency, Number(e.amount), r2(totals.get(e.id) ?? 0)]),
              ];
            })} />
        )}
      </Group>
      {voiding && <VoidTxn e={voiding} onClose={() => setVoiding(null)} />}
      {moving && <MoveToProperty entries={marked} all={entries} onClose={(done) => { setMoving(false); if (done) marks.clear(); }} />}
      {!shown.length && <Text c="dimmed" size="sm">עוד אין תנועות. הן ייכנסו עם קליטת הדוחות מהמנהלים המקומיים.</Text>}
      {view === 'date' && !!shown.length && <ByDate title={title} accounts={shown} entries={entries} from={from} period={period} property={property} edit={edit} sources={showSrc ? sources.data : undefined} verified={verified} marks={marks} onVoid={onVoid} />}
      {view === 'both' && !!shown.length && <Combined title={title} accounts={shown} entries={entries} from={from} period={period} property={property} edit={edit} marks={marks} onVoid={onVoid} />}
      {showVoid && !censored && <Voided accountIds={accounts.map((a) => a.id)} />}
      {marked.length > 0 && (
        <Affix position={{ bottom: 16, left: 16, right: 16 }}>
          <Paper withBorder shadow="md" p="xs" radius="md" maw={640} mx="auto">
            <Group justify="space-between" wrap="nowrap" gap="sm">
              <Text size="sm">נבחרו <b>{marked.length}</b> שורות · סה"כ {sums.map((x, i) => <b key={x.currency}>{i ? ' · ' : ''}<span dir="ltr">{money(x.total, x.currency as Currency)}</span></b>)}</Text>
              <Group gap={4} wrap="nowrap">
                {canMove(marked) && <Button size="compact-xs" variant="light" color="grape" onClick={() => setMoving(true)}>שיוך לנכס אחר</Button>}
                <Button size="compact-xs" variant="subtle" onClick={marks.clear}>ניקוי</Button>
              </Group>
            </Group>
          </Paper>
        </Affix>
      )}
      {view === 'account' && shown.map((a) => {
        const mine = entries.filter((e) => e.account_id === a.id);
        const before = from ? mine.filter((e) => e.transaction.occurred_on < from) : [];
        const rows = from ? mine.filter((e) => e.transaction.occurred_on >= from) : mine;
        let running = before.reduce((s, e) => s + Number(e.amount), 0);
        // The running total follows the date; another order keeps each row's total as it was then.
        const totals = new Map(rows.map((e) => [e.id, (running += Number(e.amount))]));
        running = before.reduce((s, e) => s + Number(e.amount), 0);
        const sorted = sortLedger(rows, sortA, (e) => ({ date: e.transaction.occurred_on, type: typeOf(e), desc: descOf(e), unit: unitOf(e), amount: Number(e.amount), source: sources.data?.get(e.transaction.id)?.source ?? '' }));
        const label = property ? 'מהנכס' : amountLabel(a.kind);
        const order = sorted.map((x) => x.id);
        return (
          <Paper key={a.id} withBorder p="sm">
            <Group justify="space-between" mb="xs">
              <Text fw={600} size="sm">{ACCOUNT_KIND_HE[a.kind] ?? a.kind} · <PartyLink party={a.holder} inherit /> · {a.currency}{property && <> · של <PartyLink party={a.beneficiary} inherit /></>}</Text>
              <Text size="sm">{label}: <b>{money(mine.reduce((s, e) => s + Number(e.amount), 0), a.currency)}</b></Text>
            </Group>
            <Table.ScrollContainer minWidth={600}>
              <Table verticalSpacing={4} striped>
                <Table.Thead>
                  <Table.Tr><MarkAll m={marks} ids={order} /><SortTh k="date" sort={sortA} set={setSortA} w={100}>תאריך</SortTh><SortTh k="type" sort={sortA} set={setSortA} w={110}>סוג</SortTh>{!property && <SortTh k="unit" sort={sortA} set={setSortA} w={150}>דירה</SortTh>}<SortTh k="desc" sort={sortA} set={setSortA}>תיאור</SortTh>{showSrc && <SortTh k="source" sort={sortA} set={setSortA} w={70}>מקור</SortTh>}<SortTh k="amount" sort={sortA} set={setSortA} w={120}>סכום</SortTh><Table.Th w={130}>{label} מצטבר</Table.Th><Table.Th w={110} /></Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {from && (
                    <Table.Tr fw={600}>
                      <Table.Td />
                      <Table.Td>{date(from)}</Table.Td>
                      <Table.Td colSpan={(showSrc ? 3 : 2) + (property ? 0 : 1)}>{property ? `עד ${date(from)}` : a.kind === 'client_bank' ? `הופקד עד ${date(from)}` : `יתרת פתיחה ב-${date(from)}`} ({before.length} תנועות קודמות)</Table.Td>
                      <Table.Td />
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>{money(running, a.currency)}</Table.Td>
                      <Table.Td />
                    </Table.Tr>
                  )}
                  {sorted.map((e) => {
                    return (
                      <Table.Tr key={e.id} onClick={rowClick(marks, order, e.id)} style={markStyle(marks.selected.has(e.id))}>
                        <MarkBox m={marks} order={order} id={e.id} />
                        <Table.Td>{date(e.transaction.occurred_on)}</Table.Td>
                        <Table.Td>{typeOf(e)}<Verified e={e} v={verified} /></Table.Td>
                        {!property && <Table.Td><Text size="xs">{unitOf(e)}</Text></Table.Td>}
                        <Table.Td><Text size="sm" lineClamp={2}>{descOf(e)}</Text></Table.Td>
                        {showSrc && <Table.Td>{sources.data?.get(e.transaction.id) && <SourceBadge src={sources.data.get(e.transaction.id)!} importBatchId={e.transaction.import_batch_id} country={e.transaction.country_code} />}</Table.Td>}
                        <Table.Td style={{ whiteSpace: 'nowrap' }} c={Number(e.amount) < 0 ? 'red.7' : undefined}>{money(Number(e.amount), e.currency as Currency)}</Table.Td>
                        <Table.Td style={{ whiteSpace: 'nowrap' }}>{money(totals.get(e.id) ?? 0, a.currency)}</Table.Td>
                        <Actions e={e} edit={edit} onVoid={onVoid} />
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </Paper>
        );
      })}
    </Stack>
  );
}

const accountName = (a: Account, property: boolean) =>
  `${ACCOUNT_KIND_HE[a.kind] ?? a.kind} · ${a.holder.display_name}${property ? ` · של ${a.beneficiary.display_name}` : ''}`;

function ByDate({ title, accounts, entries, from, period, property, edit, sources, verified, marks, onVoid }: {
  title: string; accounts: Account[]; entries: EntryRow[]; from: string | null; period: string; property: boolean; edit?: { can: (e: EntryRow) => boolean; open: (transactionId: string) => void };
  sources?: Map<string, TxnSource>; verified?: VerifiedRows; marks: Marks; onVoid?: (e: EntryRow) => void;
}) {
  const showSrc = !!sources;
  const [account, setAccount] = useState<string | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [sort, setSort] = useState<LedgerSort>({ key: 'date', desc: true });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const picked = entries
    .filter((e) => byId.has(e.account_id ?? '') && (!from || e.transaction.occurred_on >= from))
    .filter((e) => (!account || e.account_id === account) && (!currency || e.currency === currency));
  const rows = sortLedger(picked, sort, (e) => ({
    date: e.transaction.occurred_on, type: typeOf(e), desc: descOf(e), unit: unitOf(e), account: byId.get(e.account_id ?? '') ? accountName(byId.get(e.account_id ?? '')!, property) : '',
    currency: e.currency, amount: Number(e.amount), source: sources?.get(e.transaction.id)?.source ?? '',
  }));
  const currencies = [...new Set(accounts.map((a) => a.currency))].sort();
  const order = rows.map((e) => e.id);
  return (
    <Paper withBorder p="sm">
      <Group gap="sm" mb="xs">
        <Select size="xs" placeholder="כל הקופות" clearable value={account} onChange={setAccount} w={280}
          data={accounts.map((a) => ({ value: a.id, label: `${accountName(a, property)} · ${a.currency}` }))} />
        {currencies.length > 1 && <Select size="xs" placeholder="כל המטבעות" clearable value={currency} onChange={setCurrency} w={130} data={currencies} />}
        <Text size="xs" c="dimmed">{rows.length} תנועות</Text>
        <ExportButtons title={title}
          subtitle={['לפי תאריך', period, account ? `קופה: ${accountName(byId.get(account)!, property)}` : '', currency ? `מטבע: ${currency}` : ''].filter(Boolean).join(' · ')}
          headers={['תאריך', 'סוג', ...(property ? [] : ['דירה']), 'תיאור', 'קופה', 'מטבע', 'סכום']}
          rows={() => rows.map((e) => [date(e.transaction.occurred_on), typeOf(e), ...(property ? [] : [unitOf(e)]), descOf(e), accountName(byId.get(e.account_id ?? '')!, property), e.currency, Number(e.amount)])} />
      </Group>
      <Table.ScrollContainer minWidth={700}>
        <Table verticalSpacing={4} striped>
          <Table.Thead>
            <Table.Tr><MarkAll m={marks} ids={order} /><SortTh k="date" sort={sort} set={setSort} w={100}>תאריך</SortTh><SortTh k="type" sort={sort} set={setSort} w={110}>סוג</SortTh>{!property && <SortTh k="unit" sort={sort} set={setSort} w={150}>דירה</SortTh>}<SortTh k="desc" sort={sort} set={setSort}>תיאור</SortTh><SortTh k="account" sort={sort} set={setSort} w={200}>קופה</SortTh>{showSrc && <SortTh k="source" sort={sort} set={setSort} w={70}>מקור</SortTh>}<SortTh k="currency" sort={sort} set={setSort} w={70}>מטבע</SortTh><SortTh k="amount" sort={sort} set={setSort} w={120}>סכום</SortTh><Table.Th w={110} /></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((e) => {
              const a = byId.get(e.account_id ?? '')!;
              return (
                <Table.Tr key={e.id} onClick={rowClick(marks, order, e.id)} style={markStyle(marks.selected.has(e.id))}>
                  <MarkBox m={marks} order={order} id={e.id} />
                  <Table.Td>{date(e.transaction.occurred_on)}</Table.Td>
                  <Table.Td>{typeOf(e)}<Verified e={e} v={verified} /></Table.Td>
                  {!property && <Table.Td><Text size="xs">{unitOf(e)}</Text></Table.Td>}
                  <Table.Td><Text size="sm" lineClamp={2}>{descOf(e)}</Text></Table.Td>
                  <Table.Td><Text size="xs">{accountName(a, property)}</Text></Table.Td>
                  {showSrc && <Table.Td>{sources?.get(e.transaction.id) && <SourceBadge src={sources.get(e.transaction.id)!} importBatchId={e.transaction.import_batch_id} country={e.transaction.country_code} />}</Table.Td>}
                  <Table.Td>{e.currency}</Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }} c={Number(e.amount) < 0 ? 'red.7' : undefined}>{money(Number(e.amount), e.currency as Currency)}</Table.Td>
                  <Actions e={e} edit={edit} onVoid={onVoid} />
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {!rows.length && <Text c="dimmed" size="sm">אין תנועות בטווח הזה.</Text>}
    </Paper>
  );
}

// The account columns as chips, dragged into order (the first is the rightmost column), removed
// with ×, added back from the list (decision 228).
function ColumnOrder({ cols, all, label, onChange }: { cols: Account[]; all: Account[]; label: (a: Account) => string; onChange: (ids: string[]) => void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const ids = cols.map((a) => a.id);
  const move = (from: number, to: number) => { const n = [...ids]; const [x] = n.splice(from, 1); n.splice(to, 0, x); onChange(n); };
  const hidden = all.filter((a) => !ids.includes(a.id));
  return (
    <Stack gap={4}>
      <Text size="xs" fw={500}>קופות (גוררים כדי לסדר את העמודות)</Text>
      <Group gap={6}>
        {cols.map((a, i) => (
          <Paper key={a.id} withBorder px={8} py={2} radius="xl" draggable
            onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => { e.preventDefault(); setOver(i); }}
            onDragLeave={() => setOver((o) => (o === i ? null : o))}
            onDrop={(e) => { e.preventDefault(); if (drag !== null && drag !== i) move(drag, i); setDrag(null); setOver(null); }}
            onDragEnd={() => { setDrag(null); setOver(null); }}
            style={{ cursor: 'grab', opacity: drag === i ? 0.4 : 1, borderColor: over === i && drag !== i ? 'var(--mantine-color-blue-5)' : undefined, background: 'var(--mantine-color-gray-0)', userSelect: 'none' }}>
            <Group gap={4} wrap="nowrap">
              <Text size="xs" c="dimmed">⋮⋮</Text>
              <Text size="xs">{label(a)}</Text>
              {cols.length > 1 && <CloseButton size="xs" aria-label="הסרה" onClick={() => onChange(ids.filter((x) => x !== a.id))} />}
            </Group>
          </Paper>
        ))}
        {hidden.length > 0 && <Select size="xs" placeholder="+ הוספת קופה" value={null} w={200} data={hidden.map((a) => ({ value: a.id, label: label(a) }))}
          onChange={(v) => v && onChange([...ids, v])} />}
      </Group>
    </Stack>
  );
}

// By date, with every account's running total (SPEC decision 226): the rows of all the accounts in
// one list, as by date, and a column per account with its balance after each row; the row's own
// account in bold, the others carried over. The totals follow the date, oldest first; the list is
// shown newest first.
function Combined({ title, accounts, entries, from, period, property, edit, marks, onVoid }: {
  title: string; accounts: Account[]; entries: EntryRow[]; from: string | null; period: string; property: boolean; edit?: Edit; marks: Marks; onVoid?: (e: EntryRow) => void;
}) {
  // The columns, in the order chosen (dragged), kept in this browser for this set of accounts.
  const storeKey = `ledger-cols-v2:${accounts.map((a) => a.id).sort().join(',')}`;
  const [cols, setColsRaw] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey) ?? 'null') as string[] | null;
      const ok = saved?.filter((id) => accounts.some((a) => a.id === id));
      if (ok?.length) return ok;
    } catch { /* no storage */ }
    return [...accounts].sort(balanceOrder).map((a) => a.id);
  });
  const setCols = (v: string[]) => { setColsRaw(v); try { localStorage.setItem(storeKey, JSON.stringify(v)); } catch { /* no storage */ } };
  const [newest, setNewest] = useState(true);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const shownCols = cols.map((id) => byId.get(id)).filter((a): a is Account => !!a);
  const ids = new Set(shownCols.map((a) => a.id));
  const mine = entries.filter((e) => ids.has(e.account_id ?? ''))
    .sort((a, b) => a.transaction.occurred_on.localeCompare(b.transaction.occurred_on) || a.transaction.id.localeCompare(b.transaction.id) || a.id.localeCompare(b.id));
  const run = new Map<string, number>(shownCols.map((a) => [a.id, 0]));
  const opening = new Map<string, number>();
  const rows: { e: EntryRow; bal: Map<string, number> }[] = [];
  for (const e of mine) {
    run.set(e.account_id!, (run.get(e.account_id!) ?? 0) + Number(e.amount));
    if (from && e.transaction.occurred_on < from) continue;
    if (from && !opening.size) shownCols.forEach((a) => opening.set(a.id, run.get(a.id)! - (a.id === e.account_id ? Number(e.amount) : 0)));
    rows.push({ e, bal: new Map(run) });
  }
  if (from && !opening.size) shownCols.forEach((a) => opening.set(a.id, run.get(a.id) ?? 0));
  const list = newest ? [...rows].reverse() : rows;
  const order = list.map((r) => r.e.id);
  const head = (a: Account) => `${ACCOUNT_KIND_HE[a.kind] ?? a.kind} · ${a.holder.display_name}${property ? ` · של ${a.beneficiary.display_name}` : ''}`;
  const openRow = from && (
    <Table.Tr fw={600}>
      <Table.Td /><Table.Td>{date(from)}</Table.Td>
      <Table.Td colSpan={property ? 3 : 4}>יתרות ב-{date(from)}</Table.Td>
      {shownCols.map((a) => <Table.Td key={a.id} style={{ whiteSpace: 'nowrap' }}>{money(opening.get(a.id) ?? 0, a.currency)}</Table.Td>)}
      <Table.Td />
    </Table.Tr>
  );
  return (
    <Paper withBorder p="sm">
      <Group gap="sm" mb="xs" align="flex-end">
        <ColumnOrder cols={shownCols} all={accounts} label={(a) => `${head(a)} · ${a.currency}`} onChange={setCols} />
        <Switch size="sm" label="החדשות למעלה" checked={newest} onChange={(x) => setNewest(x.currentTarget.checked)} />
        <Text size="xs" c="dimmed">{rows.length} תנועות</Text>
        <ExportButtons title={title} subtitle={`תאריך + יתרות · ${period}`}
          headers={['תאריך', 'סוג', ...(property ? [] : ['דירה']), 'תיאור', 'קופה', 'מטבע', 'סכום', ...shownCols.map((a) => `יתרה · ${head(a)} · ${a.currency}`)]}
          rows={() => {
            const open = from ? [[date(from), 'יתרות פתיחה', ...(property ? [] : ['']), '', '', '', null, ...shownCols.map((a) => r2(opening.get(a.id) ?? 0))]] : [];
            const body = list.map(({ e, bal }) => [date(e.transaction.occurred_on), typeOf(e), ...(property ? [] : [unitOf(e)]), descOf(e), head(byId.get(e.account_id ?? '')!), e.currency, Number(e.amount), ...shownCols.map((a) => r2(bal.get(a.id) ?? 0))]);
            return newest ? [...body, ...open] : [...open, ...body];
          }} />
      </Group>
      <Table.ScrollContainer minWidth={600 + shownCols.length * 130}>
        <Table verticalSpacing={4} striped>
          <Table.Thead>
            <Table.Tr>
              <MarkAll m={marks} ids={order} />
              <Table.Th w={100}>תאריך</Table.Th><Table.Th w={110}>סוג</Table.Th>{!property && <Table.Th w={150}>דירה</Table.Th>}<Table.Th>תיאור</Table.Th><Table.Th w={120}>סכום</Table.Th>
              {shownCols.map((a) => <Table.Th key={a.id} w={130} style={{ borderInlineStart: '1px solid var(--mantine-color-gray-3)' }}><Text size="xs" fw={600} lh={1.2}>{head(a)}</Text><Text size="xs" c="dimmed">יתרה · {a.currency}</Text></Table.Th>)}
              <Table.Th w={110} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {!newest && openRow}
            {list.map(({ e, bal }) => (
              <Table.Tr key={e.id} onClick={rowClick(marks, order, e.id)} style={markStyle(marks.selected.has(e.id))}>
                <MarkBox m={marks} order={order} id={e.id} />
                <Table.Td>{date(e.transaction.occurred_on)}</Table.Td>
                <Table.Td>{typeOf(e)}</Table.Td>
                {!property && <Table.Td><Text size="xs">{unitOf(e)}</Text></Table.Td>}
                <Table.Td><Text size="sm" lineClamp={2}>{descOf(e)}</Text></Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }} c={Number(e.amount) < 0 ? 'red.7' : undefined}>{money(Number(e.amount), e.currency as Currency)}</Table.Td>
                {shownCols.map((a) => {
                  const own = a.id === e.account_id;
                  return <Table.Td key={a.id} style={{ whiteSpace: 'nowrap', borderInlineStart: '1px solid var(--mantine-color-gray-3)' }} fw={own ? 700 : undefined} c={own ? undefined : 'dimmed'}>{money(bal.get(a.id) ?? 0, a.currency)}</Table.Td>;
                })}
                <Actions e={e} edit={edit} onVoid={onVoid} />
              </Table.Tr>
            ))}
            {newest && openRow}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {!rows.length && <Text c="dimmed" size="sm">אין תנועות בטווח הזה.</Text>}
    </Paper>
  );
}
