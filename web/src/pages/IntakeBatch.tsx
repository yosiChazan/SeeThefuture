import { ActionIcon, Alert, Anchor, Badge, Breadcrumbs, Button, Group, List, Menu, Modal, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput, Textarea, Title, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconArrowBackUp, IconCheck, IconDownload, IconEyeOff } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CountryBadge, QueryState } from '../components/common';
import { useAccess } from '../lib/access';
import { CATEGORY_HE, date, money, owners, propertyTitle } from '../lib/format';
import { batchFiles, batchNotes, useBatch, type ImportRow, type RowStatus } from '../lib/intake';
import { inList } from '../lib/pgfilter';
import { useProperties } from '../lib/queries';
import { supabase } from '../lib/supabase';
import type { Currency } from '../lib/types';
import dayjs from 'dayjs';
import { DateInput } from '@mantine/dates';
import { batchStatus, monthLabel } from './Intake';
import { PropertyAnchor } from '../components/PropertyAnchor';
import { RepeatWarnings, useRepeatItems } from '../components/RepeatItems';

const ROW_STATUS: Record<RowStatus, { label: string; color: string }> = {
  matched: { label: 'יירשם', color: 'teal' },
  unmatched: { label: 'נכס לא זוהה', color: 'red' },
  duplicate: { label: 'כבר נרשם', color: 'gray' },
  ignored: { label: 'לא יירשם', color: 'gray' },
};


// Sorting the rows inside each property (SPEC decision 61). "file" keeps the report's order.
type SortKey = 'file' | 'date' | 'kind' | 'amount';
const SORT_KEY = 'intake-sort';
const DIRECTIONS: Record<Exclude<SortKey, 'file'>, [string, string]> = {
  date: ['מהישן לחדש', 'מהחדש לישן'],
  kind: ['א–ת', 'ת–א'],
  amount: ['מחובה לזכות', 'מזכות לחובה'],
};
const rowKind = (r: ImportRow) => `${r.raw.kind ?? ''} ${r.proposed ? CATEGORY_HE[r.proposed.category] ?? r.proposed.category : ''}`;
// The money in the client's accounts (as shown in the amount column); minus is a debit.
const rowAmount = (r: ImportRow) => (r.proposed?.entries ?? []).filter((e) => e.account).reduce((s, e) => s + e.amount, 0);

// `then`: the sort before this one, kept for rows equal by this one (decision 157). Array.sort
// keeps the order of equal rows, so sorting by the earlier one first does it.
function sortRows(rows: ImportRow[], key: SortKey, desc: boolean, then?: { key: SortKey; desc: boolean }): ImportRow[] {
  // As in the file: the order the rows were read in, whatever the sort before it was.
  if (key === 'file') return rows;
  if (then && then.key !== key && then.key !== 'file') rows = sortRows(rows, then.key, then.desc);
  const by = (a: ImportRow, b: ImportRow): number => {
    if (key === 'date') {
      const x = a.proposed?.occurred_on, y = b.proposed?.occurred_on;
      if (!x || !y) return x ? -1 : y ? 1 : 0;  // rows without a date stay last
      return x.localeCompare(y);
    }
    if (key === 'kind') return rowKind(a).localeCompare(rowKind(b), 'he');
    return rowAmount(a) - rowAmount(b);
  };
  return [...rows].sort((a, b) => {
    const c = by(a, b);
    // Undated rows stay last in both directions.
    if (key === 'date' && (!a.proposed?.occurred_on || !b.proposed?.occurred_on)) return c;
    return desc ? -c : c;
  });
}

function loadSort(): { key: SortKey; desc: boolean; then?: { key: SortKey; desc: boolean } } {
  try { return { key: 'file', desc: false, ...JSON.parse(localStorage.getItem(SORT_KEY) ?? '{}') }; } catch { return { key: 'file', desc: false }; }
}

function Amounts({ row }: { row: ImportRow }) {
  // The money that moves in the client's accounts; the manager's side is implied.
  const lines = (row.proposed?.entries ?? []).filter((e) => e.account);
  if (!lines.length) return <Text size="sm" c="dimmed">—</Text>;
  return (
    <Stack gap={0}>
      {lines.map((e, i) => (
        <Text key={i} size="sm" c={e.amount < 0 ? 'red.7' : 'teal.8'} style={{ whiteSpace: 'nowrap' }}>
          {e.amount > 0 ? '+' : ''}{money(e.amount, e.currency as Currency)}
        </Text>
      ))}
    </Stack>
  );
}

export function IntakeBatch() {
  const { id } = useParams();
  const q = useBatch(id!);
  const properties = useProperties();
  const access = useAccess();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [showPosted, setShowPosted] = useState(false);
  const [reason, setReason] = useState('');
  const [sort, setSortState] = useState(loadSort);
  const setSort = (v: { key: SortKey; desc: boolean; then?: { key: SortKey; desc: boolean } }) => {
    setSortState(v);
    try { localStorage.setItem(SORT_KEY, JSON.stringify(v)); } catch { /* not saved */ }
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ['import-batch', id] });

  // Rows left out when an earlier intake of the same report was approved (decision 231): the same
  // line (fingerprint) marked "לא יירשם" in an approved batch. Shown on the row, and offered to skip again.
  const prints = useMemo(() => [...new Set((q.data?.rows ?? []).map((r) => r.fingerprint).filter((f): f is string => !!f))], [q.data]);
  const before = useQuery({
    queryKey: ['intake-prev-ignored', id, prints.length], enabled: prints.length > 0,
    queryFn: async () => {
      const m = new Map<string, string>();   // fingerprint → when that intake was approved
      for (let i = 0; i < prints.length; i += 150) {
        const { data, error } = await supabase.from('import_rows').select('fingerprint, batch:import_batches!inner(status, reviewed_at, received_at)')
          .filter('fingerprint', 'in', inList(prints.slice(i, i + 150))).eq('match_status', 'ignored').neq('batch_id', id!).eq('batch.status', 'committed');
        if (error) throw error;
        for (const r of (data ?? []) as unknown as { fingerprint: string; batch: { reviewed_at: string | null; received_at: string } }[]) {
          const at = (r.batch.reviewed_at ?? r.batch.received_at).slice(0, 10);
          if (!m.has(r.fingerprint) || at > m.get(r.fingerprint)!) m.set(r.fingerprint, at);
        }
      }
      return m;
    },
  });
  // Items asked for again for the same apartment (decision 328): checked by itself once per open report.
  const qb = q.data?.batch;
  const repeats = useRepeatItems(id!, !!qb && (qb.status === 'in_review' || qb.status === 'parsed') && access.canEdit(qb.country_code));
  const wasIgnored = (r: ImportRow) => (r.fingerprint ? before.data?.get(r.fingerprint) ?? null : null);

  const groups = useMemo(() => {
    const m = new Map<string, ImportRow[]>();
    for (const r of q.data?.rows ?? []) m.set(r.raw.property_ref, [...(m.get(r.raw.property_ref) ?? []), r]);
    return [...m.entries()];
  }, [q.data]);

  return (
    <QueryState q={q}>{({ batch, rows }) => {
      const notes = batchNotes(batch);
      const files = batchFiles(batch);
      const open = batch.status === 'in_review' || batch.status === 'parsed';
      const editable = open && access.canEdit(batch.country_code);
      const count = (s: RowStatus) => rows.filter((r) => r.match_status === s).length;
      // "Will be posted" while in review; "posted" once approved; "cancelled" once voided.
      const status = (s: RowStatus) => (s === 'matched' && batch.voided_at ? { label: 'בוטל', color: 'red' }
        : s === 'matched' && batch.status === 'committed' ? { label: 'נרשם', color: 'teal' } : ROW_STATUS[s]);
      // Rows of an updated report: one that replaces a posted transaction, one that voids it.
      const rowStatus = (r: ImportRow) => {
        if (r.match_status !== 'matched' || batch.voided_at) return status(r.match_status);
        if (r.raw.voids) return batch.status === 'committed' ? { label: 'בוטל', color: 'red' } : { label: 'יבוטל', color: 'red' };
        if (r.raw.replaces) return batch.status === 'committed' ? { label: 'הוחלף', color: 'teal' } : { label: 'מחליף', color: 'orange' };
        if (r.raw.lease) {
          const update = !!r.raw.lease.lease_id;
          return batch.status === 'committed' ? { label: update ? 'החוזה עודכן' : 'החוזה נוסף', color: 'teal' }
            : { label: update ? 'יעדכן חוזה' : 'חוזה חדש', color: 'blue' };
        }
        return status(r.match_status);
      };
      const unmatched = count('unmatched');
      // Rows that will be posted but carry an error nobody has marked as checked.
      const unchecked = rows.filter((r) => r.match_status === 'matched' && r.raw.errors?.length && !r.raw.checked).length;
      const byProperty = new Map((properties.data ?? []).map((p) => [p.id, p]));

      // Totals of what will be posted, per category and currency, never converted.
      const totals = new Map<string, number>();
      for (const r of rows) if (r.match_status === 'matched' && r.proposed) for (const e of r.proposed.entries) {
        if (!e.account) continue;
        const k = `${r.proposed.category}|${e.currency}`;
        totals.set(k, (totals.get(k) ?? 0) + e.amount);
      }

      async function setProperty(ref: string, propertyId: string | null) {
        const { error } = await supabase.from('import_rows')
          .update({ property_id: propertyId, match_status: propertyId ? 'matched' : 'unmatched' })
          .eq('batch_id', batch.id).eq('raw->>property_ref', ref).in('match_status', ['matched', 'unmatched']).is('raw->own_property', null);
        if (error) notifications.show({ color: 'red', message: error.message });
        await refresh();
      }

      // One row, or several, to another apartment than the rest of the block (decision 237): an
      // apartment split in two keeps one report ("Beldiman 31": the rent of CHITANTA stays in 31,
      // Adelina's lines go to 31-SMALL). Such a row keeps its apartment when the block's changes.
      async function setRowProperty(ids: string[], propertyId: string | null) {
        for (const r of rows.filter((x) => ids.includes(x.id))) {
          const raw = { ...r.raw }; if (propertyId) raw.own_property = true; else delete raw.own_property;
          const block = rows.find((x) => x.raw.property_ref === r.raw.property_ref && !x.raw.own_property && x.id !== r.id)?.property_id ?? null;
          const pid = propertyId ?? block;
          const { error } = await supabase.from('import_rows').update({ property_id: pid, raw, ...(r.match_status === 'ignored' || r.match_status === 'duplicate' ? {} : { match_status: pid ? 'matched' : 'unmatched' }) }).eq('id', r.id);
          if (error) { notifications.show({ color: 'red', message: error.message }); break; }
        }
        await refresh();
      }

      async function setDate(r: ImportRow, on: string) {
        const { error } = await supabase.from('import_rows').update({ proposed: { ...r.proposed!, occurred_on: on, period: `${on.slice(0, 7)}-01` } }).eq('id', r.id);
        if (error) notifications.show({ color: 'red', message: error.message });
        await refresh();
      }

      async function setChecked(r: ImportRow, checked: boolean) {
        const { error } = await supabase.from('import_rows').update({ raw: { ...r.raw, checked } }).eq('id', r.id);
        if (error) notifications.show({ color: 'red', message: error.message });
        await refresh();
      }

      async function toggle(r: ImportRow) {
        const next: RowStatus = r.match_status === 'ignored' ? (r.property_id ? 'matched' : 'unmatched') : 'ignored';
        const { error } = await supabase.from('import_rows').update({ match_status: next }).eq('id', r.id);
        if (error) notifications.show({ color: 'red', message: error.message });
        await refresh();
      }

      // Skip again, now, every row that was left out last time and is not left out yet.
      const again = rows.filter((r) => wasIgnored(r) && (r.match_status === 'matched' || r.match_status === 'unmatched'));
      async function skipAgain() {
        const { error } = await supabase.from('import_rows').update({ match_status: 'ignored' }).in('id', again.map((r) => r.id));
        if (error) notifications.show({ color: 'red', message: error.message });
        await refresh();
      }

      async function download(path: string) {
        const { data, error } = await supabase.storage.from('imports').createSignedUrl(path, 60);
        if (error) notifications.show({ color: 'red', message: error.message }); else window.open(data.signedUrl, '_blank');
      }

      const approve = () => modals.openConfirmModal({
        title: 'אישור ורישום',
        children: <Text size="sm">{count('matched')} שורות יירשמו בכרטיסי החשבון של הלקוחות. תנועה רשומה לא נמחקת, אפשר רק לבטל אותה. להמשיך?</Text>,
        labels: { confirm: 'אישור ורישום', cancel: 'ביטול' },
        onConfirm: async () => {
          setBusy(true);
          // Yarach's division is posted on the day it is approved (decision 161).
          if (batch.source.adapter === 'yarach_accrual') {
            const today = dayjs().format('YYYY-MM-DD');
            for (const r of rows.filter((x) => x.proposed && x.proposed.occurred_on !== today)) {
              const up = await supabase.from('import_rows').update({ proposed: { ...r.proposed!, occurred_on: today } }).eq('id', r.id);
              if (up.error) { setBusy(false); notifications.show({ color: 'red', message: up.error.message }); return; }
            }
          }
          const { data, error } = await supabase.rpc('commit_import_batch', { p_batch: batch.id });
          setBusy(false);
          if (error) { notifications.show({ color: 'red', title: 'הרישום נכשל, שום דבר לא נרשם', message: error.message }); return; }
          notifications.show({ color: 'teal', message: `נרשמו ${data} תנועות` });
          await qc.invalidateQueries();
        },
      });

      async function voidBatch() {
        setBusy(true);
        const { data, error } = await supabase.rpc('void_import_batch', { p_batch: batch.id, p_reason: reason.trim() });
        setBusy(false);
        if (error) { notifications.show({ color: 'red', title: 'הביטול נכשל, שום דבר לא השתנה', message: error.message }); return; }
        notifications.show({ color: 'teal', message: `בוטלו ${data} תנועות. אפשר לקלוט את הדוח מחדש` });
        setVoiding(false); setReason('');
        await qc.invalidateQueries();
      }

      const reject = () => modals.openConfirmModal({
        title: 'דחיית הדוח',
        children: <Text size="sm">הדוח יסומן כנדחה ושום דבר ממנו לא יירשם. אפשר לקלוט אותו שוב אחר כך.</Text>,
        labels: { confirm: 'דחייה', cancel: 'ביטול' }, confirmProps: { color: 'red' },
        onConfirm: async () => {
          const { error } = await supabase.from('import_batches').update({ status: 'rejected' }).eq('id', batch.id);
          if (error) notifications.show({ color: 'red', message: error.message });
          await qc.invalidateQueries();
        },
      });

      const options = (candidates: string[] = []) => {
        const list = (properties.data ?? []).filter((p) => p.country_code === batch.country_code)
          .map((p) => ({ value: p.id, label: `${propertyTitle(p)} · ${owners(p) || 'ללא בעלים'}` }));
        return [...list.filter((o) => candidates.includes(o.value)), ...list.filter((o) => !candidates.includes(o.value))];
      };

      return (
        <Stack>
          <Breadcrumbs>
            <Anchor component={Link} to="/intake" size="sm">קליטת דוחות</Anchor>
            <Text size="sm">{batch.source.name}</Text>
          </Breadcrumbs>
          <Group justify="space-between">
            <Stack gap={2}>
              <Title order={2}>{batch.source.name} · {monthLabel(notes?.period)}</Title>
              <Group gap="xs">
                <CountryBadge code={batch.country_code} />
                <Badge variant="light" color={batchStatus(batch).color}>{batchStatus(batch).label}</Badge>
                {notes?.file_name && <Text size="sm" c="dimmed" dir="ltr">{notes.file_name}</Text>}
              </Group>
            </Stack>
            {files.length === 1 && !notes?.form && <Button variant="default" leftSection={<IconDownload size={16} />} onClick={() => download(files[0])}>הקובץ המקורי</Button>}
            {(files.length > 1 || (files.length === 1 && !!notes?.form)) && (
              <Menu position="bottom-end">
                <Menu.Target><Button variant="default" leftSection={<IconDownload size={16} />}>צילומי המסך ({files.length})</Button></Menu.Target>
                <Menu.Dropdown>
                  {files.map((f) => <Menu.Item key={f} onClick={() => download(f)}><Text size="sm" dir="ltr">{f.split('/').pop()}</Text></Menu.Item>)}
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>

          {!!notes?.checks?.length && (
            <Alert color="teal" title="בדיקות שעברו">
              <List size="sm">{notes.checks.map((c) => <List.Item key={c}>{c}</List.Item>)}</List>
            </Alert>
          )}

          {notes?.accrual && <AccrualRate batchStatus={batch.status} period={notes.period} rate={notes.accrual.rate} rateDate={notes.accrual.rate_date} />}

          {!!notes?.warnings.length && (
            <Alert color="orange" title="בדיקות על הקובץ כולו">
              <List size="sm">{notes.warnings.map((w) => <List.Item key={w}>{w}</List.Item>)}</List>
            </Alert>
          )}

          <SimpleGrid cols={{ base: 2, sm: 4 }}>
            {(['matched', 'unmatched', 'duplicate', 'ignored'] as RowStatus[]).map((s) => (
              <Paper key={s} withBorder p="sm">
                <Text size="xs" c="dimmed">{status(s).label}</Text>
                <Text fz={24} fw={700} c={s === 'unmatched' && count(s) ? 'red' : undefined}>{count(s)}</Text>
              </Paper>
            ))}
          </SimpleGrid>

          {totals.size > 0 && (
            <Paper withBorder p="sm">
              <Text size="sm" fw={500} mb={4}>{batch.voided_at ? 'מה בוטל' : batch.status === 'committed' ? 'מה נרשם' : 'מה יירשם'}</Text>
              <Group gap="lg">
                {[...totals.entries()].map(([k, v]) => {
                  const [cat, cur] = k.split('|');
                  return <Text key={k} size="sm">{CATEGORY_HE[cat] ?? cat}: <b>{money(v, cur as Currency)}</b></Text>;
                })}
              </Group>
            </Paper>
          )}

          {repeats.status}

          {again.length > 0 && (
            <Alert color="orange" title={`${again.length} שורות נדחו בקליטה קודמת של הדוח`}>
              <Group justify="space-between">
                <Text size="sm">הן מסומנות "נדחתה בקליטה קודמת". אפשר לדלג עליהן גם עכשיו, או לעבור עליהן אחת אחת.</Text>
                {editable && <Button size="xs" color="orange" variant="light" onClick={skipAgain}>לא לרשום אותן גם עכשיו</Button>}
              </Group>
            </Alert>
          )}

          {count('duplicate') > 0 && (
            <Switch checked={showPosted} onChange={(e) => setShowPosted(e.currentTarget.checked)}
              label={`להציג גם ${count('duplicate')} שורות שכבר נרשמו מגרסה קודמת`} />
          )}

          <Group gap="sm">
            <Text size="sm" c="dimmed">סדר השורות:</Text>
            <SegmentedControl size="xs" value={sort.key} onChange={(v) => setSort({ key: v as SortKey, desc: false, then: sort.key !== v ? { key: sort.key, desc: sort.desc } : sort.then })}
              data={[{ value: 'file', label: 'כמו בקובץ' }, { value: 'date', label: 'תאריך' }, { value: 'kind', label: 'סוג תנועה' }, { value: 'amount', label: 'סכום' }]} />
            {sort.key !== 'file' && (
              <SegmentedControl size="xs" value={sort.desc ? 'desc' : 'asc'} onChange={(v) => setSort({ ...sort, desc: v === 'desc' })}
                data={[{ value: 'asc', label: DIRECTIONS[sort.key][0] }, { value: 'desc', label: DIRECTIONS[sort.key][1] }]} />
            )}
          </Group>

          {groups.map(([ref, all]) => {
            // In an updated report most rows were posted before; they are hidden by default.
            const rs = sortRows(showPosted ? all : all.filter((r) => r.match_status !== 'duplicate'), sort.key, sort.desc, sort.then);
            if (!rs.length) return null;
            const first = rs.find((r) => !r.raw.own_property) ?? rs[0];
            const prop = first.property_id ? byProperty.get(first.property_id) : undefined;
            const postable = rs.some((r) => (r.proposed || r.raw.lease) && r.match_status !== 'duplicate');
            return (
              <Paper key={ref} withBorder p="sm">
                <Group justify="space-between" mb="xs" wrap="wrap">
                  <Stack gap={0}>
                    <Text fw={600} dir="ltr" ta="right">{ref}</Text>
                    {first.raw.owner && <Text size="xs" c="dimmed">בדוח: {first.raw.owner}</Text>}
                  </Stack>
                  <Group gap="xs">
                    {first.raw.match_note && <Badge color="orange" variant="light">{first.raw.match_note}</Badge>}
                    {editable && postable ? (
                      <Select w={380} maw="100%" searchable clearable placeholder="בחרו נכס" value={first.property_id}
                        data={options(first.raw.candidates)} onChange={(v) => setProperty(ref, v)} error={!first.property_id} />
                    ) : prop ? (
                      <PropertyAnchor id={prop.id} size="sm">{propertyTitle(prop)} · {owners(prop)}</PropertyAnchor>
                    ) : null}
                  </Group>
                </Group>
                {editable && postable && <SplitByWord rows={rs.filter((r) => r.match_status !== 'duplicate')} options={options()} onApply={setRowProperty} />}
                <Table.ScrollContainer minWidth={700}>
                  <Table verticalSpacing={6}>
                    <Table.Tbody>
                      {rs.map((r) => (
                        <Table.Tr key={r.id} opacity={r.match_status === 'ignored' || r.match_status === 'duplicate' ? 0.6 : 1}>
                          <Table.Td w={150}>
                            <Text size="sm">{r.raw.kind}</Text>
                            <Text size="xs" c="dimmed">{r.proposed ? CATEGORY_HE[r.proposed.category] ?? r.proposed.category : r.raw.lease ? 'חוזה' : r.raw.voids ? 'ביטול' : 'לידיעה'}</Text>
                          </Table.Td>
                          <Table.Td w={editable && r.raw.date_guess && r.proposed ? 150 : 100}>
                            {/* A line without a date of its own (Ofir, decision 207): the date is chosen here. */}
                            {editable && r.raw.date_guess && r.proposed
                              ? <DateInput size="xs" valueFormat="DD.MM.YYYY" value={r.proposed.occurred_on} aria-label="תאריך" onChange={(d) => d && setDate(r, dayjs(d).format('YYYY-MM-DD'))} />
                              : date(r.proposed?.occurred_on)}
                          </Table.Td>
                          <Table.Td>
                            <Text size="sm">{r.proposed?.description ?? String(r.raw.description ?? '')}</Text>
                            {editable && r.proposed && r.match_status !== 'duplicate' && (
                              <RowProperty row={r} label={r.raw.own_property && r.property_id ? (() => { const p = byProperty.get(r.property_id); return p ? `${propertyTitle(p)} · ${owners(p)}` : 'דירה אחרת'; })() : null}
                                options={options()} onChange={(v) => setRowProperty([r.id], v)} />
                            )}
                            {!editable && !!r.raw.own_property && r.property_id && byProperty.get(r.property_id) && <Badge size="xs" color="grape" variant="light" mt={2}>{propertyTitle(byProperty.get(r.property_id)!)}</Badge>}
                            <RepeatWarnings list={repeats.byRow.get(r.id)} propertyId={r.property_id} />
                            {wasIgnored(r) && <Badge size="xs" color="orange" variant="light" mt={2}>נדחתה בקליטה קודמת ({date(wasIgnored(r)!)})</Badge>}
                            {r.issues?.map((i) => <Text key={i} size="xs" c="dimmed">{i}</Text>)}
                            {r.raw.errors?.map((e) => (
                              <Group key={e} gap={4} wrap="nowrap" align="flex-start">
                                <IconAlertTriangle size={14} color={r.raw.checked ? 'var(--mantine-color-gray-6)' : 'var(--mantine-color-red-7)'} style={{ flexShrink: 0, marginTop: 2 }} />
                                <Text size="xs" c={r.raw.checked ? 'dimmed' : 'red.7'} td={r.raw.checked ? 'line-through' : undefined}>{e}</Text>
                              </Group>
                            ))}
                            {!!r.raw.errors?.length && r.match_status === 'matched' && (r.raw.checked ? (
                              <Group gap={4} mt={2}>
                                <Badge size="xs" color="teal" variant="light" leftSection={<IconCheck size={10} />}>נבדק</Badge>
                                {editable && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setChecked(r, false)}>ביטול</Button>}
                              </Group>
                            ) : editable && (
                              <Button size="compact-xs" variant="light" color="red" mt={4} leftSection={<IconCheck size={12} />} onClick={() => setChecked(r, true)}>בדקתי, אפשר לרשום</Button>
                            ))}
                          </Table.Td>
                          <Table.Td w={130}><Amounts row={r} /></Table.Td>
                          <Table.Td w={120}><Badge variant="light" color={rowStatus(r).color}>{rowStatus(r).label}</Badge></Table.Td>
                          <Table.Td w={40}>
                            {editable && (r.proposed || r.raw.voids || r.raw.lease) && r.match_status !== 'duplicate' && (
                              <Tooltip label={r.match_status === 'ignored' ? 'להחזיר לרישום' : 'לא לרשום את השורה'}>
                                <ActionIcon variant="subtle" color="gray" onClick={() => toggle(r)} aria-label="החלפת מצב">
                                  {r.match_status === 'ignored' ? <IconArrowBackUp size={16} /> : <IconEyeOff size={16} />}
                                </ActionIcon>
                              </Tooltip>
                            )}
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              </Paper>
            );
          })}

          {batch.voided_at && (
            <Alert color="red" title={`הדוח בוטל ב-${dayjs(batch.voided_at).format('DD.MM.YYYY HH:mm')}`}>
              <Text size="sm">סיבה: {batch.void_reason}</Text>
              <Text size="sm">התנועות שלו נשארות במערכת מסומנות כמבוטלות, ולא נכללות ביתרות.</Text>
            </Alert>
          )}

          {batch.status === 'committed' && access.canApprove(batch.country_code) && (
            <Group justify="flex-end">
              <Button variant="default" color="red" onClick={() => setVoiding(true)}>ביטול הדוח שנרשם</Button>
            </Group>
          )}
          <Modal opened={voiding} onClose={() => setVoiding(false)} title="ביטול דוח שנרשם">
            <Stack>
              <Text size="sm">כל התנועות של הדוח יסומנו כמבוטלות ויצאו מהיתרות. שום דבר לא נמחק, ואחר כך אפשר לקלוט את הדוח מחדש.</Text>
              <Textarea label="סיבת הביטול" required autosize minRows={2} value={reason} onChange={(e) => setReason(e.currentTarget.value)}
                placeholder='למשל: "חסר מע״מ על ההחזרים לאיתי"' />
              <Group justify="flex-end">
                <Button variant="default" onClick={() => setVoiding(false)}>חזרה</Button>
                <Button color="red" onClick={voidBatch} loading={busy} disabled={!reason.trim()}>ביטול הדוח</Button>
              </Group>
            </Stack>
          </Modal>

          {open && (
            <Paper withBorder p="md" pos="sticky" bottom={0} style={{ zIndex: 5 }}>
              <Group justify="space-between">
                <Text size="sm" c={unmatched || unchecked ? 'red' : 'dimmed'}>
                  {unmatched ? `יש ${unmatched} שורות בלי נכס. בחרו נכס או סמנו "לא לרשום".`
                    : unchecked ? `יש ${unchecked} שורות עם שגיאה שעוד לא נבדקה. סמנו "בדקתי" או "לא לרשום".`
                    : `${count('matched')} שורות מוכנות לרישום.`}
                  {' '}כל מטבע מוצג בנפרד, בלי המרה.
                </Text>
                <Group>
                  {editable && <Button variant="default" color="red" onClick={reject}>דחיית הדוח</Button>}
                  {access.canApprove(batch.country_code) ? (
                    <Button onClick={approve} loading={busy} disabled={!!unmatched || !!unchecked || !count('matched')}>אישור ורישום</Button>
                  ) : <Text size="sm" c="dimmed">האישור דורש הרשאת כספים</Text>}
                </Group>
              </Group>
            </Paper>
          )}
        </Stack>
      );
    }}</QueryState>
  );
}

// Yarach's monthly charge (SPEC decision 141): the dollar rate it used, and redrafting the
// month with another one. The open draft is replaced; an approved month stays as it is.
function AccrualRate({ batchStatus, period, rate, rateDate }: { batchStatus: string; period: string; rate: number | null; rateDate: string | null }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [v, setV] = useState<number | ''>(rate ?? '');
  const [busy, setBusy] = useState(false);
  const open = batchStatus === 'in_review' || batchStatus === 'parsed';
  async function redraft() {
    if (!v || v <= 0) return;
    setBusy(true);
    const { data, error } = await supabase.rpc('yarach_accrual', { p_period: period, p_rate: v });
    setBusy(false);
    if (error) { notifications.show({ color: 'red', title: 'הבנייה מחדש נכשלה', message: error.message }); return; }
    await qc.invalidateQueries();
    notifications.show({ color: 'teal', message: 'החודש נבנה מחדש עם השער החדש' });
    navigate(`/intake/${data as string}`);
  }
  return (
    <Paper withBorder p="sm">
      <Group gap="sm" align="flex-end">
        <Text size="sm">
          שער הדולר: <b>{rate ?? 'אין'}</b>{rateDate ? ` ₴ (מ-${dayjs(rateDate).format('DD.MM.YYYY')})` : ''}
        </Text>
        {open && (
          <>
            <NumberInput size="xs" label="שער אחר" value={v} onChange={(x) => setV(x === '' ? '' : Number(x))} min={0} decimalScale={4} w={120} />
            <Button size="xs" variant="light" onClick={redraft} loading={busy} disabled={!v || v === rate}>בנייה מחדש עם השער</Button>
          </>
        )}
      </Group>
    </Paper>
  );
}

// A row moved to another apartment, or the link to move it (decision 237).
function RowProperty({ row, label, options, onChange }: { row: ImportRow; label: string | null; options: { value: string; label: string }[]; onChange: (v: string | null) => void }) {
  const [open, setOpen] = useState(false);
  if (label && !open) return (
    <Group gap={4} mt={2}>
      <Badge size="xs" color="grape" variant="light">לדירה: {label}</Badge>
      <Button size="compact-xs" variant="subtle" color="gray" onClick={() => onChange(null)}>החזרה לדירה של הבלוק</Button>
    </Group>
  );
  if (!open) return <Button size="compact-xs" variant="subtle" color="grape" mt={2} px={0} onClick={() => setOpen(true)}>לדירה אחרת…</Button>;
  return (
    <Group gap={4} mt={2} wrap="nowrap">
      <Select size="xs" w={340} searchable placeholder="בחרו דירה" data={options} defaultDropdownOpened value={row.raw.own_property ? row.property_id : null}
        onChange={(v) => { if (v) onChange(v); setOpen(false); }} onDropdownClose={() => setOpen(false)} comboboxProps={{ withinPortal: true }} />
    </Group>
  );
}

// Every row of the block whose text has a word ("אדלינה") to another apartment, at once (decision 237).
function SplitByWord({ rows, options, onApply }: { rows: ImportRow[]; options: { value: string; label: string }[]; onApply: (ids: string[], propertyId: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [word, setWord] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = (r: ImportRow) => `${r.proposed?.description ?? ''} ${String(r.raw.text ?? r.raw.description ?? '')}`.toLowerCase();
  const hits = word.trim().length >= 2 ? rows.filter((r) => r.proposed && text(r).includes(word.trim().toLowerCase())) : [];
  if (!open) return <Button size="compact-xs" variant="subtle" color="grape" mb={4} onClick={() => setOpen(true)}>פיצול לדירה אחרת לפי מילה…</Button>;
  return (
    <Paper withBorder p="xs" mb="xs" bg="var(--mantine-color-grape-0)">
      <Group gap="xs" align="flex-end" wrap="wrap">
        <TextInput size="xs" label="שורות שמופיעה בהן המילה" placeholder="למשל: אדלינה" value={word} onChange={(e) => setWord(e.currentTarget.value)} w={200} />
        <Select size="xs" label="לדירה" searchable data={options} value={target} onChange={setTarget} w={340} />
        <Button size="xs" color="grape" loading={busy} disabled={!hits.length || !target}
          onClick={async () => { setBusy(true); await onApply(hits.map((r) => r.id), target!); setBusy(false); setOpen(false); setWord(''); }}>
          להעביר {hits.length} שורות
        </Button>
        <Button size="xs" variant="default" onClick={() => setOpen(false)}>סגירה</Button>
      </Group>
    </Paper>
  );
}
