import { Alert, Anchor, Badge, Button, Checkbox, Collapse, Group, Modal, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { ActionIcon } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { division, isLoanKind, KIND_HE, loans, summarize, type AutoIn, type CashMovement, type LoanLine } from '../lib/cash';
import { ExportButtons } from '../components/ExportButtons';
import { COUNTRIES, COUNTRY_HE, date, money, propertyTitle } from '../lib/format';
import { useClientAccounts, useClientProperties, useClients, useContacts } from '../lib/queries';
import { must, supabase } from '../lib/supabase';
import type { Country, Currency } from '../lib/types';
import { useAccess } from '../lib/access';
import { useMe } from '../components/ManualTopics';
import { CityLink, PartyLink } from '../components/EntityLinks';

// Cash boxes (SPEC decisions 112–114): the office's cash and Gershon's. Gershon's receives
// Vitaly's and Yarach's money from the approved reports on its own; what he sends to us is
// entered as a sum with a date, then divided: to clients (posted to their accounts) and to
// the office's fees. What Gershon should hold = received − sent to us.

// The holder's name as the box is called ("קופת גרשון" → גרשון, "קופת אופיר" → אופיר), for the texts
// that name who holds the money.
const holderOf = (b: Box) => b.name.replace(/^קופ[תה]\s*/, '');
interface Box { id: string; name: string; country_code: Country | null; holder_party_id: string | null; linked_manager_ids: string[]; is_office: boolean; notes: string | null; position: number }
const CURRENCIES: Currency[] = ['UAH', 'USD', 'EUR', 'ILS', 'RON', 'GEL'];

function useBoxes() {
  return useQuery({ queryKey: ['cash-boxes'], queryFn: async () => must(await supabase.from('cash_boxes').select('*').order('position')) as Box[] });
}
function useMovements(boxId: string | null) {
  return useQuery({
    queryKey: ['cash-movements', boxId], enabled: !!boxId,
    queryFn: async () => must(await supabase.from('cash_movements').select('id, occurred_on, amount, currency, kind, party_id, party_name, notes, created_by, parent_id, transaction_id, mirror_of, fx_rate, fx_transaction_id')
      .eq('box_id', boxId!).order('occurred_on', { ascending: false }).order('created_at', { ascending: false })) as CashMovement[],
  });
}

// What flows into a box on its own from approved reports (SPEC decision 112): the cash of
// its linked managers (Vitaly's, into Gershon's), and the rent held by the box's holder
// (Yarach's transfers reach Gershon). Per currency.
function useAuto(box: Box | null, names: Map<string, string>) {
  return useQuery({
    queryKey: ['cash-auto', box?.id, box?.linked_manager_ids, box?.holder_party_id], enabled: !!box && (box.linked_manager_ids.length > 0 || !!box.holder_party_id),
    queryFn: async () => {
      type Row = { amount: number; currency: string; accounts: { kind: string; holder_party_id: string; beneficiary_party_id: string }; transactions: { category: string; import_batch_id: string | null } };
      // Yarach's monthly charge (decision 141) is the clients' due from Gershon, not cash he got:
      // what Yarach really sent is entered in the box as received from him.
      const accrualSources = (must(await supabase.from('import_sources').select('id').eq('adapter', 'yarach_accrual')) as { id: string }[]).map((x) => x.id);
      const accrual = new Set(accrualSources.length ? (must(await supabase.from('import_batches').select('id').in('source_id', accrualSources)) as { id: string }[]).map((x) => x.id) : []);
      const load = async (kind: string, holders: string[], transfers = false) => {
        const out: Row[] = [];
        if (!holders.length) return out;
        for (let at = 0; ; at += 1000) {
          const page = must(await supabase.from('entries').select('amount, currency, accounts!inner(kind, holder_party_id, beneficiary_party_id), transactions!inner(status, category, import_batch_id)')
            .eq('accounts.kind', kind).in('accounts.holder_party_id', holders).eq('transactions.status', 'posted')
            // A payment to a client is counted once, as "handed to clients": not again here.
            [transfers ? 'eq' : 'neq']('transactions.category', 'transfer').order('id').range(at, at + 999)) as unknown as Row[];
          out.push(...page.filter((r) => !r.transactions.import_batch_id || !accrual.has(r.transactions.import_batch_id)));
          if (page.length < 1000) return out;
        }
      };
      const holder = box!.holder_party_id ? [box!.holder_party_id] : [];
      const rows = [...await load('manager_cash', [...box!.linked_manager_ids, ...holder]), ...await load('rent_pool', holder)];
      const m = new Map<string, AutoIn>();
      for (const r of rows) {
        const fx = r.transactions.category === 'fx';
        const who = fx ? 'המרות' : r.accounts.holder_party_id === box!.holder_party_id
          ? (r.accounts.kind === 'rent_pool' ? `שכירות מירח אצל ${holderOf(box!)}` : `קופה אצל ${holderOf(box!)}: מהדוחות ומכרטיסי הנכסים`)
          : `${names.get(r.accounts.holder_party_id) ?? 'מנהל'}, מהדוחות`;
        const k = `${who}|${r.currency}`;
        const a = m.get(k) ?? m.set(k, { who, currency: r.currency, amount: 0, fx }).get(k)!;
        a.amount += Number(r.amount);
      }
      // Money handed to clients that a report recorded, with no line in the box (decision 242): Ofir's
      // transfers to the owners. A payment from the box has its own line there and is not counted again.
      {
        const inBox = new Set((must(await supabase.from('cash_movements').select('transaction_id').eq('box_id', box!.id).not('transaction_id', 'is', null)) as { transaction_id: string }[]).map((x) => x.transaction_id));
        const out: (Row & { transaction_id: string })[] = [];
        const hs = [...box!.linked_manager_ids, ...holder];
        for (let at = 0; hs.length; at += 1000) {
          const page = must(await supabase.from('entries').select('amount, currency, transaction_id, accounts!inner(kind, holder_party_id, beneficiary_party_id), transactions!inner(status, category, import_batch_id)')
            .eq('accounts.kind', 'manager_cash').in('accounts.holder_party_id', hs).eq('transactions.status', 'posted').eq('transactions.category', 'transfer').order('id').range(at, at + 999)) as unknown as (Row & { transaction_id: string })[];
          out.push(...page);
          if (page.length < 1000) break;
        }
        for (const r of out) {
          if (inBox.has(r.transaction_id) || Number(r.amount) >= 0) continue;
          const k = `to-client|${r.currency}`;
          const a = m.get(k) ?? m.set(k, { who: 'to-client', currency: r.currency, amount: 0, toClient: true }).get(k)!;
          a.amount += Number(r.amount);
        }
      }
      // What a conversion left in a client's dollars, euros or shekels after the transfer to the
      // client (decision 125): the client's debt to Gershon or credit with him, not cash in the box.
      const transfers = (await load('manager_cash', [...box!.linked_manager_ids, ...holder], true)).filter((r) => r.currency !== 'UAH');
      const fxClients = new Set(rows.filter((r) => r.transactions.category === 'fx' && r.currency !== 'UAH').map((r) => `${r.accounts.beneficiary_party_id}|${r.currency}`));
      for (const r of [...rows.filter((x) => x.currency !== 'UAH' && x.transactions.category === 'fx'), ...transfers]) {
        if (!fxClients.has(`${r.accounts.beneficiary_party_id}|${r.currency}`)) continue;
        const k = `residual|${r.currency}`;
        const a = m.get(k) ?? m.set(k, { who: 'residual', currency: r.currency, amount: 0, residual: true }).get(k)!;
        a.amount += Number(r.amount);
      }
      return [...m.values()].map((a) => ({ ...a, amount: Math.round(a.amount * 100) / 100 }));
    },
  });
}

function NewMovement({ box, onClose }: { box: Box; onClose: () => void }) {
  const qc = useQueryClient();
  const clients = useClients();
  const contacts = useContacts();
  const [v, setV] = useState({ on: dayjs().format('YYYY-MM-DD') as string | null, dir: 'in' as 'in' | 'out', kind: 'from_manager', amount: '' as number | '',
    currency: (box.country_code === 'UA' ? 'UAH' : 'ILS') as Currency, party: null as string | null, partyName: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = useMemo(() => {
    const managers = (contacts.data ?? []).map((p) => ({ value: p.id, label: p.display_name }));
    const cl = (clients.data ?? []).map((p) => ({ value: p.id, label: p.display_name }));
    // A linked manager's money comes from the reports; entering it here would count it twice.
    const own = managers.filter((p) => !box.linked_manager_ids.includes(p.value));
    return v.kind === 'to_client' ? cl : v.kind === 'from_manager' ? own : [...managers, ...cl];
  }, [contacts.data, clients.data, v.kind, box.linked_manager_ids]);
  const kinds = (v.dir === 'in' ? ['from_manager', 'income', 'transfer', 'other'] : ['expense', 'transfer', 'other']).map((k) => ({ value: k, label: KIND_HE[k] }));
  async function save() {
    setBusy(true); setError(null);
    const r = await supabase.from('cash_movements').insert({
      box_id: box.id, occurred_on: v.on, amount: Math.abs(Number(v.amount)) * (v.dir === 'in' ? 1 : -1), currency: v.currency, kind: v.kind,
      party_id: v.party, party_name: v.party ? null : v.partyName.trim() || null, notes: v.notes.trim() || null,
    });
    setBusy(false);
    if (r.error) { setError(r.error.message); return; }
    notifications.show({ color: 'teal', message: 'נרשם' });
    await qc.invalidateQueries({ queryKey: ['cash-movements', box.id] });
    onClose();
  }
  return (
    <Modal opened onClose={onClose} title={`תנועה ב${box.name}`} size="lg">
      <Stack>
        <SegmentedControl value={v.dir} onChange={(x) => setV({ ...v, dir: x as 'in' | 'out', kind: x === 'in' ? 'from_manager' : 'expense', party: null })}
          data={[{ value: 'in', label: 'נכנס לקופה' }, { value: 'out', label: 'יצא מהקופה' }]} />
        <SimpleGrid cols={{ base: 1, sm: 3 }}>
          <DateInput label="תאריך" required value={v.on} onChange={(d) => setV({ ...v, on: d ? dayjs(d).format('YYYY-MM-DD') : null })} valueFormat="DD.MM.YYYY" />
          <Select label="סוג" data={kinds} value={v.kind} allowDeselect={false} onChange={(x) => x && setV({ ...v, kind: x, party: null })} />
          <Group gap="xs" wrap="nowrap" align="flex-end">
            <NumberInput label="סכום" required min={0} thousandSeparator="," value={v.amount} onChange={(x) => setV({ ...v, amount: x === '' ? '' : Number(x) })} style={{ flex: 1 }} />
            <Select w={90} data={CURRENCIES} value={v.currency} allowDeselect={false} onChange={(x) => x && setV({ ...v, currency: x as Currency })} />
          </Group>
        </SimpleGrid>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <Select label={v.kind === 'from_manager' ? 'ממי' : v.kind === 'to_client' ? 'לאיזה לקוח' : 'עם מי (לא חובה)'} searchable clearable data={people} value={v.party}
            onChange={(x) => setV({ ...v, party: x })} nothingFoundMessage="לא נמצא" />
          {!v.party && <TextInput label="או שם חופשי" value={v.partyName} onChange={(e) => setV({ ...v, partyName: e.currentTarget.value })} />}
        </SimpleGrid>
        {v.kind === 'from_manager' && box.linked_manager_ids.length > 0 && <Text size="xs" c="dimmed">הכסף של ויטאלי ושל ירח נכנס לקופה לבד מהדוחות שאושרו, ולכן לא מזינים אותו כאן.</Text>}
        <TextInput label="פירוט" value={v.notes} onChange={(e) => setV({ ...v, notes: e.currentTarget.value })} />
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button>
          <Button onClick={save} loading={busy} disabled={!v.on || !v.amount || (v.kind === 'from_manager' && !v.party && !v.partyName.trim())}>שמירה</Button></Group>
      </Stack>
    </Modal>
  );
}

// A sum Gershon sent to us (decision 114): date, amount, currency; in dollars or euros also
// the rate (decision 123), so that each client's part is converted from the client's hryvnia.
function SendToOffice({ box, onClose }: { box: Box; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({ on: dayjs().format('YYYY-MM-DD') as string | null, amount: '' as number | '', currency: (box.country_code === 'UA' ? 'USD' : 'ILS') as Currency, rate: '' as number | '', notes: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const withRate = box.country_code === 'UA' && v.currency !== 'UAH';
  async function save() {
    setBusy(true); setError(null);
    const r = await supabase.from('cash_movements').insert({ box_id: box.id, occurred_on: v.on, amount: -Math.abs(Number(v.amount)), currency: v.currency, kind: 'to_office', party_name: 'המשרד',
      fx_rate: withRate && Number(v.rate) > 0 ? Number(v.rate) : null, notes: v.notes.trim() || null });
    setBusy(false);
    if (r.error) { setError(r.error.message); return; }
    notifications.show({ color: 'teal', message: 'נרשם. עכשיו אפשר לחלק את הסכום' });
    await qc.invalidateQueries({ queryKey: ['cash-movements', box.id] });
    onClose();
  }
  return (
    <Modal opened onClose={onClose} title={`${holderOf(box)} העביר אלינו`} size="md">
      <Stack>
        <DateInput label="תאריך" required value={v.on} onChange={(d) => setV({ ...v, on: d ? dayjs(d).format('YYYY-MM-DD') : null })} valueFormat="DD.MM.YYYY" />
        <Group gap="xs" wrap="nowrap" align="flex-end">
          <NumberInput label="סכום" required min={0} thousandSeparator="," value={v.amount} onChange={(x) => setV({ ...v, amount: x === '' ? '' : Number(x) })} style={{ flex: 1 }} />
          <Select w={90} data={CURRENCIES} value={v.currency} allowDeselect={false} onChange={(x) => x && setV({ ...v, currency: x as Currency })} />
        </Group>
        {withRate && <NumberInput label={`שער: כמה גריבנה ל-1 ${v.currency}`} decimalScale={4} min={0} value={v.rate} onChange={(x) => setV({ ...v, rate: x === '' ? '' : Number(x) })}
          description={`עם שער: החלק של כל לקוח מומר מהגריבנה שלו אצל ${holderOf(box)} ומועבר לו. בלי שער: משלמים ממה שכבר יש ללקוח במטבע הזה`} />}
        <TextInput label="פירוט (לא חובה)" value={v.notes} onChange={(e) => setV({ ...v, notes: e.currentTarget.value })} />
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button><Button onClick={save} loading={busy} disabled={!v.on || !v.amount}>שמירה</Button></Group>
      </Stack>
    </Modal>
  );
}

const OFFICE = '__office__';
// A part that repays a client's loan to the office (decision 305): "loan:" and the client.
const LOAN = 'loan:';
const clientOf = (to: string | null) => (to && to !== OFFICE ? (to.startsWith(LOAN) ? to.slice(LOAN.length) : to) : null);

// The office's loans to clients (decision 305): per client and currency, lent, repaid and owed.
function useLoans() {
  return useQuery({
    queryKey: ['office-loans'],
    queryFn: async () => {
      const office = must(await supabase.rpc('office_party')) as string | null;
      if (!office) return [] as LoanLine[];
      const rows: { amount: number; currency: string; accounts: { holder_party_id: string } }[] = [];
      for (let at = 0; ; at += 1000) {
        const page = must(await supabase.from('entries').select('amount, currency, accounts!inner(kind, holder_party_id, beneficiary_party_id), transactions!inner(status)')
          .eq('accounts.kind', 'loan').eq('accounts.beneficiary_party_id', office).eq('transactions.status', 'posted').order('id').range(at, at + 999)) as unknown as typeof rows;
        rows.push(...page);
        if (page.length < 1000) break;
      }
      return loans(rows.map((r) => ({ client: r.accounts.holder_party_id, currency: r.currency, amount: Number(r.amount) })));
    },
  });
}

interface Part { to: string | null; amount: number | ''; account: string | null; uah: number | ''; on: string }

// The clients' money held in this box that a part of a sum can be paid from: in the sum's
// currency, or in hryvnia when the sum has a rate (decision 123); with the balance.
function useBoxAccounts(box: Box, sum: CashMovement, clientIds: string[]) {
  const rate = sum.fx_rate ? Number(sum.fx_rate) : null;
  const from = rate ? 'UAH' : sum.currency;
  return useQuery({
    queryKey: ['box-accounts', box.id, clientIds, from], enabled: clientIds.length > 0,
    queryFn: async () => {
      const rows = must(await supabase.from('accounts').select('id, kind, currency, beneficiary_party_id, holder_party_id, holder:parties!accounts_holder_party_id_fkey(display_name), entries(amount, transactions!inner(status))')
        .in('beneficiary_party_id', clientIds).in('kind', rate ? ['manager_cash'] : ['manager_cash', 'rent_pool']).eq('currency', from)) as unknown as
        { id: string; kind: string; beneficiary_party_id: string; holder_party_id: string; holder: { display_name: string }; entries: { amount: number; transactions: { status: string } }[] }[];
      return rows.filter((a) => (a.kind === 'manager_cash' && (box.linked_manager_ids.includes(a.holder_party_id) || a.holder_party_id === box.holder_party_id)) || (a.kind === 'rent_pool' && a.holder_party_id === box.holder_party_id))
        .map((a) => ({ id: a.id, client: a.beneficiary_party_id, label: a.holder_party_id === box.holder_party_id ? (a.kind === 'rent_pool' ? `שכירות מירח אצל ${holderOf(box)}` : `קופה אצל ${holderOf(box)}`) : `קופה אצל ${a.holder.display_name}`,
          balance: Math.round(a.entries.filter((e) => e.transactions.status === 'posted').reduce((x, e) => x + Number(e.amount), 0) * 100) / 100 }))
        .sort((a, b) => b.balance - a.balance);
    },
  });
}

// Writes one part of a sum: to a client (out of the client's money in the box, converted first
// when the sum has a rate) or to the office as fees. Returns nothing; throws on error.
async function payPart(box: Box, sum: CashMovement, p: { to: string; account?: string; amount: number; uah: number | null; on: string; notes: string | null }) {
  if (p.to.startsWith(LOAN)) {
    // Back to the office, out of the client's money in the box; the client's debt goes down (decision 305).
    must(await supabase.rpc('cash_loan_repay', { p_box: box.id, p_from: p.account, p_amount: p.amount, p_uah: p.uah, p_on: p.on, p_notes: p.notes, p_parent: sum.id }));
  } else if (p.to === OFFICE && box.holder_party_id) {
    // The office's money at the holder (STF fees, decision 146) moves to the office.
    must(await supabase.rpc('cash_office_fee', { p_box: box.id, p_amount: p.amount, p_uah: p.uah, p_on: p.on, p_notes: p.notes, p_parent: sum.id }));
  } else if (p.to === OFFICE) {
    must(await supabase.from('cash_movements').insert({ box_id: box.id, occurred_on: p.on, amount: -p.amount, currency: sum.currency, kind: 'office_fee', party_name: 'המשרד', parent_id: sum.id, notes: p.notes }));
  } else if (sum.fx_rate) {
    must(await supabase.rpc('cash_pay_client_fx', { p_box: box.id, p_from: p.account, p_amount: p.amount, p_uah: p.uah, p_on: p.on, p_notes: p.notes, p_parent: sum.id }));
  } else {
    must(await supabase.rpc('cash_pay_client', { p_box: box.id, p_from_account: p.account, p_amount: p.amount, p_on: p.on, p_notes: p.notes, p_parent: sum.id }));
  }
}

// Dividing a sum sent to us: each line goes to a client (out of the client's money in the
// box, posted to the client's accounts) or to the office as fees. A sum with a rate
// (decision 123): the client's part is converted from the client's hryvnia in the box at the
// rate (by default the part times the rate; it can be set, as in Gershon's Excel), then paid.
function Divide({ box, sum, left, onClose }: { box: Box; sum: CashMovement; left: number; onClose: () => void }) {
  const qc = useQueryClient();
  const clients = useClients();
  const [parts, setParts] = useState<Part[]>([{ to: null, amount: '', account: null, uah: '', on: sum.occurred_on }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rate = sum.fx_rate ? Number(sum.fx_rate) : null;
  const from = rate ? 'UAH' : sum.currency;
  const clientIds = [...new Set(parts.map((p) => clientOf(p.to)).filter((x): x is string => !!x))];
  const accounts = useBoxAccounts(box, sum, clientIds);
  const accountsOf = (to: string) => (accounts.data ?? []).filter((a) => a.client === clientOf(to));
  const accountFor = (p: Part) => (p.to && p.to !== OFFICE ? accountsOf(p.to).find((a) => a.id === p.account) ?? accountsOf(p.to)[0] : undefined);
  const debts = useLoans();
  const nameOfClient = (id: string) => (clients.data ?? []).find((c) => c.id === id)?.display_name ?? 'לקוח';
  const loanOptions = (debts.data ?? []).filter((l) => l.owed > 0 && l.currency === sum.currency)
    .map((l) => ({ value: LOAN + l.client, label: `החזר הלוואה למשרד: ${nameOfClient(l.client)} (חוב ${money(l.owed, l.currency as Currency)})` }));
  const owedBy = (to: string | null) => (debts.data ?? []).find((l) => to?.startsWith(LOAN) && l.client === clientOf(to) && l.currency === sum.currency)?.owed ?? 0;
  const total = parts.reduce((a, p) => a + (Number(p.amount) || 0), 0);
  const set = (i: number, patch: Partial<Part>) => setParts((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const options = [{ value: OFFICE, label: 'המשרד (עמלות)' }, ...loanOptions, ...(clients.data ?? []).map((c) => ({ value: c.id, label: c.display_name })).sort((a, b) => a.label.localeCompare(b.label))];
  // A repayment is never more than the debt (the database refuses it too).
  const overDebt = (p: Part) => !!p.to?.startsWith(LOAN) && Number(p.amount) > owedBy(p.to);
  const ready = parts.length > 0 && parts.every((p) => p.to && Number(p.amount) > 0 && !!p.on && (p.to === OFFICE || accountFor(p)) && !overDebt(p));

  async function save() {
    setBusy(true); setError(null);
    const done: string[] = [];
    try {
      for (const p of parts) {
        await payPart(box, sum, { to: p.to!, account: accountFor(p)?.id, amount: Number(p.amount), uah: p.uah === '' ? null : Number(p.uah), on: p.on, notes: null });
        done.push(p.to!);
      }
      notifications.show({ color: 'teal', message: `נרשמו ${done.length} חלקים` });
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      setError(`${(e as Error).message}${done.length ? ` (${done.length} חלקים ראשונים כבר נרשמו)` : ''}`);
      await qc.invalidateQueries();
    } finally { setBusy(false); }
  }

  return (
    <Modal opened onClose={onClose} title={`חלוקה של ${money(-Number(sum.amount), sum.currency as Currency)} מ-${date(sum.occurred_on)}`} size="xl">
      <Stack>
        <Text size="sm" c="dimmed">נשאר לחלק: {money(left, sum.currency as Currency)}. {rate
          ? `לקוח: הגריבנה שלו אצל ${holderOf(box)} מומרת בשער ${rate} (המרה בכרטיס שלו), והסכום ב-${sum.currency} מועבר לחשבון הבנק שלו. מה שהומר מעבר לסכום נשאר לו ב-${sum.currency} (מינוס = חייב לקופה).`
          : 'לקוח: הסכום יורד מהכסף שלו בקופה ונרשם בכרטיס שלו כהעברה לחשבון הבנק שלו.'} המשרד: עמלות שהמשרד לקח.
          {loanOptions.length > 0 && ' החזר הלוואה: הסכום יורד מהכסף של הלקוח בקופה, עובר למשרד, והחוב שלו קטן.'}</Text>
        {parts.map((p, i) => {
          const acc = accountFor(p);
          return (
            <Group key={i} gap="xs" wrap="nowrap" align="flex-end">
              <Select label={i === 0 ? 'למי' : undefined} searchable data={options} value={p.to} onChange={(x) => set(i, { to: x, account: null })} style={{ flex: 1 }} nothingFoundMessage="לא נמצא" />
              {p.to && p.to !== OFFICE && (accountsOf(p.to).length > 1
                ? <Select label={i === 0 ? 'מאיזה כסף' : undefined} w={230} allowDeselect={false} value={acc?.id ?? null} onChange={(x) => set(i, { account: x })}
                    data={accountsOf(p.to).map((a) => ({ value: a.id, label: `${a.label} · ${money(a.balance, from as Currency)}` }))} />
                : <Text size="xs" w={230} c={acc ? 'dimmed' : 'red'} mb={8}>{acc ? `${acc.label} · יתרה ${money(acc.balance, from as Currency)}` : accounts.isLoading ? 'בודק…' : `אין ללקוח כסף ב-${from} בקופה`}</Text>)}
              {/* When this part was actually done (decision 254): the sum's date unless changed. */}
              <DateInput label={i === 0 ? 'תאריך ביצוע' : undefined} w={130} valueFormat="DD.MM.YYYY" value={p.on} onChange={(d) => set(i, { on: d ? dayjs(d).format('YYYY-MM-DD') : '' })} />
              <NumberInput label={i === 0 ? `סכום (${sum.currency})` : undefined} w={140} min={0} thousandSeparator="," value={p.amount} onChange={(x) => set(i, { amount: x === '' ? '' : Number(x) })}
                error={overDebt(p) ? `החוב ${money(owedBy(p.to), sum.currency as Currency)}` : undefined} />
              {rate && (p.to !== OFFICE || !!box.holder_party_id) && <NumberInput label={i === 0 ? 'הומר (₴)' : undefined} w={140} min={0} thousandSeparator="," decimalScale={2} value={p.uah}
                placeholder={Number(p.amount) > 0 ? String(Math.round(Number(p.amount) * rate * 100) / 100) : ''} onChange={(x) => set(i, { uah: x === '' ? '' : Number(x) })} />}
              {rate && p.to !== OFFICE && p.uah !== '' && Number(p.amount) > 0 && <Text size="xs" c="dimmed" w={110} mb={8}>נשאר לו {money(Math.round((Number(p.uah) / rate - Number(p.amount)) * 100) / 100, sum.currency as Currency)}</Text>}
              <ActionIcon variant="subtle" color="red" mb={4} onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))} aria-label="הסרה"><IconTrash size={16} /></ActionIcon>
            </Group>
          );
        })}
        <Group justify="space-between">
          <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setParts((ps) => [...ps, { to: null, amount: '', account: null, uah: '', on: ps[ps.length - 1]?.on ?? sum.occurred_on }])}>שורה</Button>
          <Text size="sm" c={total > left ? 'red' : undefined}>בשורות: {money(total, sum.currency as Currency)}{total > left ? ' (יותר ממה שנשאר לחלק)' : ''}</Text>
        </Group>
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button><Button onClick={save} loading={busy} disabled={!ready}>רישום החלוקה</Button></Group>
      </Stack>
    </Modal>
  );
}

// Editing a movement entered by hand (SPEC decision 119): date, amount and notes; its author
// or an admin. A client's part is paid again with the new amount (app.cash_edit_movement).
// A sum sent to us (decision 297): its parts can take the sum's date too, so that the transfers
// in the clients' cards follow it; each part is paid again on that date.
// A part of a sum (decision 298): its recipient can be changed, client to client or between a
// client and the office; the new part is written first, then the old one is removed.
function EditMovement({ m, box, sum, parts = [], onClose }: { m: CashMovement; box: Box; sum?: CashMovement; parts?: CashMovement[]; onClose: () => void }) {
  const qc = useQueryClient();
  const clients = useClients();
  const wasTo = m.kind === 'office_fee' ? OFFICE : m.party_id;
  const [to, setTo] = useState<string | null>(wasTo);
  const [account, setAccount] = useState<string | null>(null);
  const changing = !!sum && !!to && to !== wasTo;
  const accounts = useBoxAccounts(box, sum ?? m, changing && to !== OFFICE ? [to!] : []);
  const accs = changing && to !== OFFICE ? accounts.data ?? [] : [];
  const acc = accs.find((a) => a.id === account) ?? accs[0];
  const from = sum?.fx_rate ? 'UAH' : sum?.currency ?? m.currency;
  const recipients = [{ value: OFFICE, label: 'המשרד (עמלות)' }, ...(clients.data ?? []).map((c) => ({ value: c.id, label: c.display_name })).sort((a, b) => a.label.localeCompare(b.label))];
  const [v, setV] = useState({ on: m.occurred_on as string | null, amount: Math.abs(Number(m.amount)) as number | '', notes: m.notes ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [withParts, setWithParts] = useState(true);
  const moving = m.kind === 'to_office' && withParts ? parts.filter((p) => !p.mirror_of && p.occurred_on !== v.on) : [];
  async function save() {
    setBusy(true); setError(null);
    if (changing) {
      try {
        await payPart(box, sum!, { to: to!, account: acc?.id, amount: Number(v.amount), uah: null, on: v.on!, notes: v.notes.trim() || null });
        must(await supabase.rpc('cash_remove_movement', { p_movement: m.id }));
      } catch (e) {
        setBusy(false); setError((e as Error).message); await qc.invalidateQueries(); return;
      }
      setBusy(false);
      notifications.show({ color: 'teal', message: `השורה עברה ל${recipients.find((x) => x.value === to)?.label ?? 'מקבל אחר'}; ההעברה הקודמת בוטלה` });
      await qc.invalidateQueries();
      onClose();
      return;
    }
    const r = await supabase.rpc('cash_edit_movement', { p_movement: m.id, p_on: v.on, p_amount: Number(v.amount), p_notes: v.notes.trim() || null });
    if (r.error) { setBusy(false); setError(r.error.message); return; }
    let moved = 0;
    for (const p of moving) {
      const x = await supabase.rpc('cash_edit_movement', { p_movement: p.id, p_on: v.on, p_amount: Math.abs(Number(p.amount)), p_notes: p.notes });
      if (x.error) {
        setBusy(false);
        setError(`הסכום עודכן, ו-${moved} מתוך ${moving.length} שורות החלוקה עברו לתאריך החדש. שורה נכשלה: ${x.error.message}`);
        await qc.invalidateQueries();
        return;
      }
      moved++;
    }
    setBusy(false);
    notifications.show({ color: 'teal', message: moved ? `עודכן; ${moved} שורות החלוקה נרשמו מחדש בתאריך ${date(v.on!)}, גם בכרטיסי הלקוחות`
      : m.transaction_id ? 'עודכן; ההעברה ללקוח נרשמה מחדש בסכום החדש' : 'עודכן' });
    await qc.invalidateQueries();
    onClose();
  }
  return (
    <Modal opened onClose={onClose} title={`עריכה: ${KIND_HE[m.kind] ?? m.kind}`} size="sm">
      <Stack>
        {sum && <Select label="למי" searchable allowDeselect={false} data={recipients} value={to} onChange={(x) => { setTo(x); setAccount(null); }} nothingFoundMessage="לא נמצא" />}
        {changing && to !== OFFICE && (accs.length > 1
          ? <Select label="מאיזה כסף" allowDeselect={false} value={acc?.id ?? null} onChange={setAccount} data={accs.map((a) => ({ value: a.id, label: `${a.label} · ${money(a.balance, from as Currency)}` }))} />
          : <Text size="xs" c={acc ? 'dimmed' : 'red'}>{acc ? `${acc.label} · יתרה ${money(acc.balance, from as Currency)}` : accounts.isLoading ? 'בודק…' : `אין ללקוח כסף ב-${from} בקופה`}</Text>)}
        <DateInput label="תאריך" required value={v.on} onChange={(d) => setV({ ...v, on: d ? dayjs(d).format('YYYY-MM-DD') : null })} valueFormat="DD.MM.YYYY" />
        <NumberInput label={`סכום (${m.currency})`} required min={0} thousandSeparator="," value={v.amount} onChange={(x) => setV({ ...v, amount: x === '' ? '' : Number(x) })} />
        <TextInput label="פירוט" value={v.notes} onChange={(e) => setV({ ...v, notes: e.currentTarget.value })} />
        {changing ? <Text size="xs" c="dimmed">{wasTo === OFFICE ? 'העמלה למשרד תבוטל' : 'ההעברה בכרטיס של הלקוח הקודם תבוטל'}, והשורה תירשם מחדש {to === OFFICE ? 'כעמלה למשרד' : 'בכרטיס של הלקוח שנבחר'}{sum?.fx_rate ? `, בהמרה בשער ${Number(sum.fx_rate)}` : ''}.</Text>
          : m.transaction_id && <Text size="xs" c="dimmed">ההעברה בכרטיס הלקוח תבוטל ותירשם מחדש בסכום ובתאריך החדשים.</Text>}
        {m.kind === 'to_office' && parts.some((p) => !p.mirror_of) && (
          <Checkbox checked={withParts} onChange={(e) => setWithParts(e.currentTarget.checked)} label="גם החלוקה עוברת לתאריך הזה"
            description={moving.length ? `${moving.length} שורות בתאריך אחר: ההעברות בכרטיסי הלקוחות יבוטלו וירשמו מחדש בתאריך הזה, באותו סכום ובאותו שער` : 'כל שורות החלוקה כבר בתאריך הזה'} />
        )}
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button><Button onClick={save} loading={busy} disabled={!v.on || !v.amount || (changing && to !== OFFICE && !acc)}>שמירה</Button></Group>
      </Stack>
    </Modal>
  );
}

export function CashBoxes() {
  const access = useAccess();
  const qc = useQueryClient();
  const boxes = useBoxes();
  const [params, setParams] = useSearchParams();
  const list = boxes.data ?? [];
  const box = list.find((b) => b.id === params.get('box')) ?? list[0] ?? null;
  const ms = useMovements(box?.id ?? null);
  const clients = useClients();
  const contacts = useContacts();
  const names = useMemo(() => new Map([...(clients.data ?? []), ...(contacts.data ?? [])].map((p) => [p.id, p.display_name])), [clients.data, contacts.data]);
  const nameOf = (m: CashMovement) => (m.party_id ? names.get(m.party_id) : null) ?? m.party_name ?? '—';
  const movements = ms.data ?? [];
  const auto = useAuto(box, names);
  const sums = summarize(movements, nameOf, auto.data ?? []);
  const sent = movements.filter((m) => m.kind === 'to_office' && !m.parent_id);
  const parts = movements.filter((m) => m.parent_id);
  const otherMs = movements.filter((m) => !m.parent_id && m.kind !== 'to_office');
  const [adding, setAdding] = useState(false);
  const [sending, setSending] = useState(false);
  const [dividing, setDividing] = useState<CashMovement | null>(null);
  const [editingM, setEditingM] = useState<CashMovement | null>(null);
  const me = useMe();
  const canEditM = (m: CashMovement) => canWrite && !m.mirror_of && !isLoanKind(m.kind) && (access.isAdmin || m.created_by === me);
  const canWrite = !!box && (box.country_code ? access.canApprove(box.country_code) : access.isAdmin);
  const linked = !!box && (box.linked_manager_ids.length > 0 || !!box.holder_party_id);

  const remove = (m: CashMovement) => modals.openConfirmModal({
    title: 'מחיקה', children: <Text size="sm">{date(m.occurred_on)} · {money(Number(m.amount), m.currency as Currency)} · {nameOf(m)}
      {m.kind === 'to_office' ? '. גם החלוקה שלו תימחק, וההעברות ללקוחות יבוטלו בכרטיסים שלהם.' : m.kind === 'to_client' ? '. ההעברה תבוטל גם בכרטיס הלקוח.'
        : m.kind === 'loan' ? '. ההלוואה תבוטל גם בכרטיס הלקוח (אם כבר הוחזר ממנה משהו, מוחקים קודם את ההחזרים).' : m.kind === 'loan_repay' ? '. ההחזר יבוטל, והחוב של הלקוח יחזור לגדול.' : ''}</Text>,
    labels: { confirm: 'מחיקה', cancel: 'ביטול' }, confirmProps: { color: 'red' },
    onConfirm: async () => {
      const r = await supabase.rpc('cash_remove_movement', { p_movement: m.id });
      if (r.error) notifications.show({ color: 'red', message: r.error.message });
      await qc.invalidateQueries();
    },
  });
  const cur = (c: string) => c as Currency;

  return (
    <Stack>
      <Title order={2}>קופות</Title>
      {boxes.error && <Alert color="red">{(boxes.error as Error).message}</Alert>}
      {!list.length && !boxes.isLoading && <Text c="dimmed">אין קופות שאפשר לראות.</Text>}
      {list.length > 0 && <SegmentedControl w="fit-content" value={box?.id ?? ''} onChange={(id) => setParams({ box: id }, { replace: true })} data={list.map((b) => ({ value: b.id, label: b.name }))} />}
      {box && (
        <>
          {box.notes && <Text size="sm" c="dimmed">{box.notes}</Text>}
          {sums.map((s) => (
            <Paper key={s.currency} withBorder p="md">
              <Title order={4} mb="sm">{box.name} · {s.currency}</Title>
              <SimpleGrid cols={{ base: 1, sm: s.converted ? 5 : 4 }}>
                <Paper withBorder p="sm"><Text size="sm" c="dimmed">התקבל מהמנהלים</Text><Text fw={700} fz={22}>{money(s.received, cur(s.currency))}</Text>
                  {s.fromManagers.map((f) => <Text key={f.who} size="xs" c="dimmed">{f.who}: {money(f.amount, cur(s.currency))}</Text>)}</Paper>
                {s.converted !== 0 && <Paper withBorder p="sm"><Text size="sm" c="dimmed">{convLabel(s)}</Text><Text fw={700} fz={22}>{money(s.converted, cur(s.currency))}</Text>
                  <Text size="xs" c="dimmed">{s.converted < 0 ? 'גריבנה של לקוחות שהומרה לפני העברה אליהם' : 'מהגריבנה של הלקוחות, לפני ההעברה אליהם'}</Text>
                  {s.residual !== 0 && <Text size="xs" c="dimmed">מזה נשאר ללקוחות כיתרה מול {holderOf(box)} (נספר בקופה): {money(s.residual, cur(s.currency))}</Text>}</Paper>}
                <Paper withBorder p="sm"><Text size="sm" c="dimmed">{linked ? `${holderOf(box)} העביר אלינו` : 'הועבר למשרד'}</Text><Text fw={700} fz={22}>{money(s.sentToOffice, cur(s.currency))}</Text>
                  {s.toClients > 0 && <Text size="xs" c="dimmed">ועוד ישירות ללקוחות (מהקופה ומהדוחות): {money(s.toClients, cur(s.currency))}</Text>}</Paper>
                <Paper withBorder p="sm" bg="blue.0"><Text size="sm" c="dimmed">{linked ? `אמור להיות אצל ${holderOf(box)}` : 'אמור להיות בקופה'}</Text><Text fw={700} fz={22}>{money(s.expected, cur(s.currency))}</Text>
                  <Text size="xs" c="dimmed">{s.converted ? 'התקבל, ± המרות, פחות מה שהועבר אלינו וללקוחות' : 'התקבל פחות מה שהועבר אלינו וללקוחות'}</Text></Paper>
                <Paper withBorder p="sm"><Text size="sm" c="dimmed">אחרי הוצאות ותנועות אחרות</Text><Text fw={700} fz={22}>{money(s.balance, cur(s.currency))}</Text>
                  <Text size="xs" c="dimmed">{s.others ? `כולל ${money(s.others, cur(s.currency))}` : 'אין הוצאות שנרשמו'}</Text></Paper>
              </SimpleGrid>
              {(auto.data ?? []).some((x) => x.currency === s.currency) && <Text size="xs" c="dimmed" mt="sm">"מהדוחות": מתעדכן לבד עם כל דוח שמאושר בקליטה (קופת ויטאלי: גבייה פחות דמי ניהול והוצאות).</Text>}
              {linked && <ByClient box={box} currency={s.currency} names={names} />}
            </Paper>
          ))}

          {!box.is_office && <Paper withBorder p="md">
            <Group justify="space-between" mb="sm">
              <Title order={4}>{linked ? `מה ${holderOf(box)} העביר אלינו, ולאן זה הלך` : 'העברות למשרד'} ({sent.length})</Title>
              {canWrite && <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setSending(true)}>{linked ? `${holderOf(box)} העביר אלינו` : 'העברה למשרד'}</Button>}
            </Group>
            {!sent.length ? <Text size="sm" c="dimmed">עוד לא נרשם.</Text> : (
              <Stack gap="sm">
                {sent.map((m) => {
                  const d = division(m, parts);
                  const mine = parts.filter((p) => p.parent_id === m.id);
                  return (
                    <Paper key={m.id} withBorder p="sm">
                      <Group justify="space-between" wrap="nowrap">
                        <Group gap="sm">
                          <Text fw={600}>{date(m.occurred_on)} · {money(d.total, cur(m.currency))}</Text>
                          {m.fx_rate && <Badge variant="outline" color="gray">שער {Number(m.fx_rate)}</Badge>}
                          <Badge variant="light" color="teal">ללקוחות {money(d.toClients, cur(m.currency))}</Badge>
                          <Badge variant="light" color="grape">למשרד {money(d.officeFees, cur(m.currency))}</Badge>
                          {d.loanRepaid !== 0 && <Badge variant="light" color="indigo">החזר הלוואות {money(d.loanRepaid, cur(m.currency))}</Badge>}
                          <Badge variant="light" color={d.left === 0 ? 'gray' : d.left > 0 ? 'orange' : 'red'}>{d.left === 0 ? 'חולק כולו' : d.left > 0 ? `נשאר לחלק ${money(d.left, cur(m.currency))}` : `חולק יותר ב-${money(-d.left, cur(m.currency))}`}</Badge>
                          {m.notes && <Text size="xs" c="dimmed">{m.notes}</Text>}
                        </Group>
                        {canWrite && (
                          <Group gap={4} wrap="nowrap">
                            {canEditM(m) && <Button size="compact-xs" variant="subtle" onClick={() => setEditingM(m)}>עריכה</Button>}
                            <Button size="compact-xs" variant="light" onClick={() => setDividing(m)}>חלוקה</Button>
                            <ActionIcon variant="subtle" color="red" onClick={() => remove(m)} aria-label="מחיקה"><IconTrash size={14} /></ActionIcon>
                          </Group>
                        )}
                      </Group>
                      {mine.length > 0 && (
                        <Table mt="xs" fz="sm" verticalSpacing={2}>
                          <Table.Tbody>{mine.map((p) => (
                            <Table.Tr key={p.id}>
                              <Table.Td>{p.kind === 'office_fee' ? 'המשרד (עמלות)' : p.kind === 'loan_repay' ? `החזר הלוואה למשרד: ${nameOf(p)}` : nameOf(p)}</Table.Td>
                              <Table.Td style={{ whiteSpace: 'nowrap' }}>{money(-Number(p.amount), cur(p.currency))}</Table.Td>
                              <Table.Td><Text size="xs" c="dimmed">{p.kind === 'to_client' ? (p.fx_transaction_id ? 'הומר והועבר, נרשם בכרטיס הלקוח' : 'נרשם בכרטיס הלקוח') : p.kind === 'loan_repay' ? `${p.fx_transaction_id ? 'הומר, ' : ''}החוב בכרטיס הלקוח קטן` : ''}{p.occurred_on !== m.occurred_on ? ` · בתאריך ${date(p.occurred_on)}` : ''}</Text></Table.Td>
                              <Table.Td><Group gap={2} wrap="nowrap">
                                {canEditM(p) && <Button size="compact-xs" variant="subtle" onClick={() => setEditingM(p)}>עריכה</Button>}
                                {canWrite && <ActionIcon size="sm" variant="subtle" color="red" onClick={() => remove(p)} aria-label="מחיקה"><IconTrash size={12} /></ActionIcon>}
                              </Group></Table.Td>
                            </Table.Tr>
                          ))}</Table.Tbody>
                        </Table>
                      )}
                    </Paper>
                  );
                })}
              </Stack>
            )}
          </Paper>}

          {linked && box && !box.is_office && box.country_code === 'UA' && <FinalBalance box={box} names={names} />}
          {linked && box && !box.is_office && box.country_code === 'RO' && <RonEurBalance box={box} names={names} />}
          {linked && box && !box.is_office && box.country_code === 'RO' && <HolderTransfers box={box} names={names} />}
          {box?.is_office && <OfficeLoans box={box} canWrite={canWrite} names={names} />}
          {box?.is_office && <OfficeAtManagers />}
          {box?.is_office && <OfficeAutoRules names={names} />}
          {box?.is_office && <OfficeByCity />}

          <Paper withBorder p="md">
            <Group justify="space-between" mb="sm">
              <Title order={4}>תנועות אחרות ({otherMs.length})</Title>
              {canWrite && <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>תנועה אחרת</Button>}
            </Group>
            {!otherMs.length ? <Text size="sm" c="dimmed">אין</Text> : (
              <Table.ScrollContainer minWidth={640}>
                <Table striped verticalSpacing={4}>
                  <Table.Thead><Table.Tr><Table.Th>תאריך</Table.Th><Table.Th>סוג</Table.Th><Table.Th>עם מי</Table.Th><Table.Th>סכום</Table.Th><Table.Th>פירוט</Table.Th><Table.Th /></Table.Tr></Table.Thead>
                  <Table.Tbody>{otherMs.map((m) => (
                    <Table.Tr key={m.id}>
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>{date(m.occurred_on)}</Table.Td>
                      <Table.Td><Badge variant="light" color={Number(m.amount) > 0 ? 'teal' : 'orange'}>{KIND_HE[m.kind] ?? m.kind}</Badge></Table.Td>
                      <Table.Td>{m.party_id && names.has(m.party_id) ? <PartyLink party={{ id: m.party_id, display_name: nameOf(m) }} /> : nameOf(m)}</Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap' }} c={Number(m.amount) < 0 ? 'red' : undefined}>{money(Number(m.amount), cur(m.currency))}</Table.Td>
                      <Table.Td><Text size="xs">{m.notes}</Text>{m.mirror_of && <Text size="xs" c="dimmed">מהחלוקה בקופה של המנהל; משתנה ונמחק שם</Text>}</Table.Td>
                      <Table.Td><Group gap={2} wrap="nowrap">
                        {canEditM(m) && <Button size="compact-xs" variant="subtle" onClick={() => setEditingM(m)}>עריכה</Button>}
                        {canWrite && !m.mirror_of && <ActionIcon variant="subtle" color="red" onClick={() => remove(m)} aria-label="מחיקה"><IconTrash size={12} /></ActionIcon>}
                      </Group></Table.Td>
                    </Table.Tr>
                  ))}</Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
          </Paper>
          {adding && <NewMovement box={box} onClose={() => setAdding(false)} />}
          {sending && <SendToOffice box={box} onClose={() => setSending(false)} />}
          {editingM && box && <EditMovement m={editingM} box={box} sum={editingM.parent_id ? movements.find((x) => x.id === editingM.parent_id) : undefined} parts={parts.filter((p) => p.parent_id === editingM.id)} onClose={() => setEditingM(null)} />}
          {dividing && <Divide box={box} sum={dividing} left={division(dividing, parts).left} onClose={() => setDividing(null)} />}
        </>
      )}
    </Stack>
  );
}

// A conversion line (decision 124): hryvnia that left for another currency, or the dollars,
// euros or shekels it became.
const convLabel = (s: { converted: number; currency: string }) => (s.converted < 0 ? 'הומר למטבע אחר' : 'התקבל מהמרה מגריבנה');

// The boxes at a glance, for the statistics page (SPEC decision 116): per box and currency,
// what came in, what was sent to us, what the box should hold and its balance.
function BoxGlance({ box, names }: { box: Box; names: Map<string, string> }) {
  const ms = useMovements(box.id);
  const auto = useAuto(box, names);
  const nameOf = (m: CashMovement) => (m.party_id ? names.get(m.party_id) : null) ?? m.party_name ?? '—';
  const sums = summarize(ms.data ?? [], nameOf, auto.data ?? []);
  const linked = box.linked_manager_ids.length > 0 || !!box.holder_party_id;
  const parts = (ms.data ?? []).filter((m) => m.parent_id);
  const sent = (ms.data ?? []).filter((m) => m.kind === 'to_office' && !m.parent_id);
  return (
    <Paper withBorder p="sm">
      <Group justify="space-between" mb={6}><Text fw={600}>{box.name}</Text><Anchor component={Link} to={`/cash?box=${box.id}`} size="xs">לקופה</Anchor></Group>
      {ms.isLoading || auto.isLoading ? <Text size="sm" c="dimmed">טוען…</Text> : !sums.length ? <Text size="sm" c="dimmed">אין תנועות</Text> : sums.map((s) => {
        const c = s.currency as Currency;
        const fees = parts.filter((p) => p.kind === 'office_fee' && p.currency === s.currency).reduce((a, p) => a - Number(p.amount), 0);
        const toClients = parts.filter((p) => p.kind === 'to_client' && p.currency === s.currency).reduce((a, p) => a - Number(p.amount), 0);
        const left = sent.filter((m) => m.currency === s.currency).reduce((a, m) => a + division(m, parts).left, 0);
        return (
          <Table key={s.currency} fz="sm" verticalSpacing={2} mb={4}>
            <Table.Tbody>
              {linked ? <>
                <Table.Tr><Table.Td>התקבל מהמנהלים</Table.Td><Table.Td ta="left">{money(s.received, c)}</Table.Td></Table.Tr>
                {s.converted !== 0 && <Table.Tr><Table.Td>{convLabel(s)}</Table.Td><Table.Td ta="left">{money(s.converted, c)}</Table.Td></Table.Tr>}
                {s.toClients !== 0 && <Table.Tr><Table.Td>הועבר ישירות ללקוחות</Table.Td><Table.Td ta="left">{money(-s.toClients, c)}</Table.Td></Table.Tr>}
                {s.residual !== 0 && <Table.Tr><Table.Td c="dimmed">· מזה יתרות לקוחות מול {holderOf(box)} מההמרות (נספרות)</Table.Td><Table.Td ta="left" c="dimmed">{money(s.residual, c)}</Table.Td></Table.Tr>}
                <Table.Tr><Table.Td>הועבר אלינו</Table.Td><Table.Td ta="left">{money(s.sentToOffice, c)}</Table.Td></Table.Tr>
                <Table.Tr><Table.Td c="dimmed">· מזה ללקוחות</Table.Td><Table.Td ta="left" c="dimmed">{money(toClients, c)}</Table.Td></Table.Tr>
                <Table.Tr><Table.Td c="dimmed">· מזה עמלות למשרד</Table.Td><Table.Td ta="left" c="dimmed">{money(fees, c)}</Table.Td></Table.Tr>
                {left !== 0 && <Table.Tr><Table.Td c="orange">· עוד לא חולק</Table.Td><Table.Td ta="left" c="orange">{money(left, c)}</Table.Td></Table.Tr>}
                <Table.Tr fw={700}><Table.Td>אמור להיות בקופה</Table.Td><Table.Td ta="left">{money(s.expected, c)}</Table.Td></Table.Tr>
              </> : (
                <Table.Tr fw={700}><Table.Td>יתרה</Table.Td><Table.Td ta="left">{money(s.balance, c)}</Table.Td></Table.Tr>
              )}
            </Table.Tbody>
          </Table>
        );
      })}
    </Paper>
  );
}

export function CashOverview() {
  const boxes = useBoxes();
  const clients = useClients();
  const contacts = useContacts();
  const names = useMemo(() => new Map([...(clients.data ?? []), ...(contacts.data ?? [])].map((p) => [p.id, p.display_name])), [clients.data, contacts.data]);
  if (boxes.error || !boxes.data?.length) return null;   // no box this user may see
  return (
    <Paper withBorder p="md">
      <Title order={3} mb="sm">קופות</Title>
      <SimpleGrid cols={{ base: 1, md: 2 }}>{boxes.data.map((b) => <BoxGlance key={b.id} box={b} names={names} />)}</SimpleGrid>
    </Paper>
  );
}

// What managers hold for the office (decision 146): Odessa's STF fees, credited to the office
// on every fee line and left with Gershon until he sends them to us. With the breakdown: by
// client and apartment, each opening to its months; or by month.
interface CreditRow { amount: number; currency: string; account_id: string; property: { id: string; unit_no: string; building: { name: string; project: { name: string } | null }; ownerships: { valid_to: string | null; party: { display_name: string } }[] } | null; transaction: { period: string; category: string; status: string } }
function OfficeAtManagers() {
  const [open, setOpen] = useState(false);
  const [by, setBy] = useState<'client' | 'month'>('client');
  const [unit, setUnit] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['office-at-managers'],
    queryFn: async () => {
      const office = must(await supabase.rpc('office_party')) as string | null;
      if (!office) return { accs: [], rows: [] as CreditRow[] };
      const accs = must(await supabase.from('accounts').select('id, currency, holder:parties!accounts_holder_party_id_fkey(display_name)').eq('kind', 'manager_cash').eq('beneficiary_party_id', office)) as unknown as { id: string; currency: string; holder: { display_name: string } }[];
      const rows: CreditRow[] = [];
      if (accs.length) for (let at = 0; ; at += 1000) {
        const page = must(await supabase.from('entries').select('amount, currency, account_id, property:properties(id, unit_no, building:buildings(name, name_he, project:projects(name, name_he)), ownerships(valid_to, party:parties(display_name))), transaction:transactions!inner(period, category, status)')
          .in('account_id', accs.map((x) => x.id)).eq('transaction.status', 'posted').order('id').range(at, at + 999)) as unknown as CreditRow[];
        rows.push(...page);
        if (page.length < 1000) break;
      }
      return { accs, rows };
    },
  });
  const accs = q.data?.accs ?? [];
  const rows = q.data?.rows ?? [];
  const totals = accs.map((a) => ({ who: a.holder.display_name, currency: a.currency, balance: Math.round(rows.filter((r) => r.account_id === a.id).reduce((x, r) => x + Number(r.amount), 0) * 100) / 100 }))
    .filter((a) => Math.abs(a.balance) > 0.005);
  if (!totals.length) return null;
  const fees = rows.filter((r) => r.transaction.category === 'office_fee');
  const debts = rows.filter((r) => r.transaction.category === 'debt_repay');   // decision 324: a client's income towards a debt
  const paid = rows.filter((r) => r.transaction.category !== 'office_fee' && r.transaction.category !== 'debt_repay');   // sent to the office, conversions
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const ownerOf = (p: NonNullable<CreditRow['property']>) => p.ownerships.filter((o) => !o.valid_to).map((o) => o.party.display_name).join(', ') || '—';
  const groups = [...fees.reduce((m, r) => {
    const k = r.property?.id ?? '—';
    const g = m.get(k) ?? { key: k, title: r.property ? propertyTitle(r.property) : 'בלי נכס', owner: r.property ? ownerOf(r.property) : '', total: 0, currency: r.currency, months: new Map<string, number>() };
    g.total += Number(r.amount);
    g.months.set(r.transaction.period, (g.months.get(r.transaction.period) ?? 0) + Number(r.amount));
    return m.set(k, g);
  }, new Map<string, { key: string; title: string; owner: string; total: number; currency: string; months: Map<string, number> }>()).values()]
    .sort((a, b) => a.owner.localeCompare(b.owner, 'he') || a.title.localeCompare(b.title, 'he', { numeric: true }));
  const months = [...fees.reduce((m, r) => m.set(r.transaction.period, (m.get(r.transaction.period) ?? 0) + Number(r.amount)), new Map<string, number>())].sort((a, b) => b[0].localeCompare(a[0]));
  const sentTotal = r2(paid.filter((r) => r.currency === 'UAH').reduce((x, r) => x + Number(r.amount), 0));
  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="xs">
        <Title order={4}>מגיע למשרד ממנהלים (דמי ניהול משרד)</Title>
        <Button size="xs" variant="subtle" onClick={() => setOpen((o) => !o)}>{open ? 'הסתרת הפירוט' : 'פירוט'}</Button>
      </Group>
      <Text size="xs" c="dimmed" mb="xs">כל שורת דמי ניהול משרד נרשמת גם כזכות של המשרד, והכסף נשאר אצל המנהל (גרשון, ויטאלי) עד שהוא מעביר אותו. בחלוקה של סכום מגרשון, השורה "המשרד (עמלות)" מורידה מכאן.</Text>
      <Table fz="sm"><Table.Tbody>{totals.map((a) => (
        <Table.Tr key={a.who + a.currency}><Table.Td>אצל {a.who}</Table.Td><Table.Td><Text fw={600} size="sm">{money(a.balance, a.currency as Currency)}</Text></Table.Td></Table.Tr>
      ))}</Table.Tbody></Table>
      <Collapse in={open}>
        <Stack gap="xs" mt="sm">
          <Group justify="space-between">
            <SegmentedControl size="xs" value={by} onChange={(v) => setBy(v as 'client' | 'month')} data={[{ value: 'client', label: 'לפי לקוח ודירה' }, { value: 'month', label: 'לפי חודש' }]} />
            <Text size="xs" c="dimmed">דמי ניהול: {money(r2(fees.reduce((x, r) => x + Number(r.amount), 0)), 'UAH')}{debts.length ? ` · החזרי חוב: ${money(r2(debts.filter((r) => r.currency === 'UAH').reduce((x, r) => x + Number(r.amount), 0)), 'UAH')}` : ''}{sentTotal ? ` · הועבר למשרד: ${money(-sentTotal, 'UAH')}` : ''}</Text>
          </Group>
          {by === 'client' ? (
            <Table.ScrollContainer minWidth={520}>
              <Table fz="sm" striped highlightOnHover verticalSpacing={4}>
                <Table.Thead><Table.Tr><Table.Th>לקוח</Table.Th><Table.Th>דירה</Table.Th><Table.Th>חודשים</Table.Th><Table.Th>סכום</Table.Th></Table.Tr></Table.Thead>
                <Table.Tbody>{groups.flatMap((g) => [
                  <Table.Tr key={g.key} style={{ cursor: 'pointer' }} onClick={() => setUnit(unit === g.key ? null : g.key)}>
                    <Table.Td>{g.owner}</Table.Td><Table.Td>{unit === g.key ? '▾ ' : '▸ '}{g.title}</Table.Td><Table.Td>{g.months.size}</Table.Td>
                    <Table.Td><Text size="sm" fw={600}>{money(r2(g.total), g.currency as Currency)}</Text></Table.Td>
                  </Table.Tr>,
                  ...(unit === g.key ? [...g.months].sort((a, b) => b[0].localeCompare(a[0])).map(([m, v]) => (
                    <Table.Tr key={g.key + m}><Table.Td /><Table.Td><Text size="xs" c="dimmed" ps="md">{dayjs(m).format('MM.YYYY')}</Text></Table.Td><Table.Td /><Table.Td><Text size="xs">{money(r2(v), g.currency as Currency)}</Text></Table.Td></Table.Tr>
                  )) : []),
                ])}</Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          ) : (
            <Table fz="sm" striped verticalSpacing={4}>
              <Table.Thead><Table.Tr><Table.Th>חודש</Table.Th><Table.Th>דמי ניהול</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>{months.map(([m, v]) => <Table.Tr key={m}><Table.Td>{dayjs(m).format('MM.YYYY')}</Table.Td><Table.Td>{money(r2(v), 'UAH')}</Table.Td></Table.Tr>)}</Table.Tbody>
            </Table>
          )}
        </Stack>
      </Collapse>
    </Paper>
  );
}

// What each client's money with the box's holder (and its linked managers) did in a period, in
// one currency (decision 163): only what happened inside the period, nothing carried from before.
// The small fund for building costs (expense_pool) is a box of its own and is not here.
function ByClient({ box, currency, names }: { box: Box; currency: string; names: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<string | null>(null);   // null: from the start
  const [to, setTo] = useState<string | null>(null);       // null: today
  const [sort, setSort] = useState<{ key: 'name' | 'in' | 'out' | 'net'; desc: boolean; then?: { key: 'name' | 'in' | 'out' | 'net'; desc: boolean } }>({ key: 'name', desc: false });
  const holders = [...(box.holder_party_id ? [box.holder_party_id] : []), ...box.linked_manager_ids];
  const q = useQuery({
    queryKey: ['box-by-client', box.id, currency, from, to], enabled: open && holders.length > 0,
    queryFn: async () => {
      const out: { amount: number; accounts: { beneficiary_party_id: string } }[] = [];
      for (let at = 0; ; at += 1000) {
        let qq = supabase.from('entries').select('amount, accounts!inner(kind, currency, holder_party_id, beneficiary_party_id), transactions!inner(status, occurred_on)')
          .eq('accounts.kind', 'manager_cash').eq('accounts.currency', currency).in('accounts.holder_party_id', holders).eq('transactions.status', 'posted');
        if (from) qq = qq.gte('transactions.occurred_on', from);
        if (to) qq = qq.lte('transactions.occurred_on', to);
        const page = must(await qq.order('id').range(at, at + 999)) as unknown as { amount: number; accounts: { beneficiary_party_id: string } }[];
        out.push(...page);
        if (page.length < 1000) break;
      }
      const m = new Map<string, { in: number; out: number }>();
      for (const e of out) {
        const k = e.accounts.beneficiary_party_id, v = m.get(k) ?? { in: 0, out: 0 }, a = Number(e.amount);
        if (a > 0) v.in += a; else v.out += a;
        m.set(k, v);
      }
      return [...m].map(([id, v]) => ({ id, in: Math.round(v.in * 100) / 100, out: Math.round(v.out * 100) / 100, net: Math.round((v.in + v.out) * 100) / 100 }));
    },
  });
  const nameOf = (id: string) => names.get(id) ?? (id === box.holder_party_id ? `${holderOf(box)}` : '—');
  const val = (r: { id: string; in: number; out: number; net: number }, k: typeof sort.key) => (k === 'name' ? nameOf(r.id) : r[k]);
  const cmp = (a: { id: string; in: number; out: number; net: number }, b: typeof a, k: typeof sort.key, desc: boolean) => {
    const x = val(a, k), y = val(b, k);
    const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'he');
    return desc ? -d : d;
  };
  const rows = [...(q.data ?? [])].sort((a, b) => cmp(a, b, sort.key, sort.desc) || (sort.then ? cmp(a, b, sort.then.key, sort.then.desc) : 0));
  const total = rows.reduce((t, r) => ({ in: t.in + r.in, out: t.out + r.out, net: t.net + r.net }), { in: 0, out: 0, net: 0 });
  const th = (k: typeof sort.key, label: string) => (
    <Table.Th style={{ cursor: 'pointer', whiteSpace: 'nowrap' }} onClick={() => setSort(sort.key === k ? { ...sort, desc: !sort.desc } : { key: k, desc: k !== 'name', then: { key: sort.key, desc: sort.desc } })}>
      {label} <Text span size="xs" c={sort.key === k ? undefined : 'dimmed'}>{sort.key === k ? (sort.desc ? '▼' : '▲') : '↕'}</Text>
    </Table.Th>
  );
  const c = currency as Currency;
  return (
    <Stack gap="xs" mt="sm">
      <Button size="xs" variant="subtle" w="fit-content" onClick={() => setOpen((o) => !o)}>{open ? 'הסתרת הפירוט לפי לקוח' : 'פירוט לפי לקוח'}</Button>
      {open && <>
        <Group gap="xs" align="flex-end">
          <DateInput size="xs" label="מתאריך" placeholder="מתחילת הספירה" clearable value={from} onChange={(d) => setFrom(d ? dayjs(d).format('YYYY-MM-DD') : null)} valueFormat="DD.MM.YYYY" w={150} />
          <DateInput size="xs" label="עד תאריך" placeholder="היום" clearable value={to} onChange={(d) => setTo(d ? dayjs(d).format('YYYY-MM-DD') : null)} valueFormat="DD.MM.YYYY" w={150} />
          <Text size="xs" c="dimmed" mb={6}>רק מה שקרה בתקופה, בלי יתרות מלפניה. בלי הקופה הקטנה.</Text>
        </Group>
        {q.isLoading ? <Text size="sm" c="dimmed">טוען…</Text> : !rows.length ? <Text size="sm" c="dimmed">אין תנועות בתקופה</Text> : (
          <Table.ScrollContainer minWidth={520}>
            <Table fz="sm" striped highlightOnHover verticalSpacing={4}>
              <Table.Thead><Table.Tr>{th('name', 'לקוח')}{th('in', 'נכנס')}{th('out', 'יצא')}{th('net', 'סה"כ בתקופה')}</Table.Tr></Table.Thead>
              <Table.Tbody>
                {rows.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td><Anchor component={Link} to={`/clients/${r.id}`} size="sm">{nameOf(r.id)}</Anchor></Table.Td>
                    <Table.Td>{money(r.in, c)}</Table.Td>
                    <Table.Td c={r.out < 0 ? 'red.7' : undefined}>{money(r.out, c)}</Table.Td>
                    <Table.Td fw={600}>{money(r.net, c)}</Table.Td>
                  </Table.Tr>
                ))}
                <Table.Tr fw={700}><Table.Td>סה"כ ({rows.length})</Table.Td><Table.Td>{money(Math.round(total.in * 100) / 100, c)}</Table.Td><Table.Td>{money(Math.round(total.out * 100) / 100, c)}</Table.Td><Table.Td>{money(Math.round(total.net * 100) / 100, c)}</Table.Td></Table.Tr>
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </>}
    </Stack>
  );
}

// The office's fees by city (decision 165): what was credited to the office from each city's
// apartments in a period, per currency, with each city's share. A part-to-whole of a few parts: a
// segmented bar (every segment labelled by the legend and the table), not a pie.
const CITY_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
function OfficeByCity() {
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['office-by-city', from, to],
    queryFn: async () => {
      const office = must(await supabase.rpc('office_party')) as string | null;
      if (!office) return [];
      const out: { amount: number; currency: string; property: { building: { city: { name_he: string } } | null } | null }[] = [];
      for (let at = 0; ; at += 1000) {
        let qq = supabase.from('entries').select('amount, currency, accounts!inner(beneficiary_party_id), transactions!inner(status, category, occurred_on), property:properties(building:buildings(city:cities(name_he)))')
          .eq('accounts.beneficiary_party_id', office).eq('transactions.status', 'posted').eq('transactions.category', 'office_fee');
        if (from) qq = qq.gte('transactions.occurred_on', from);
        if (to) qq = qq.lte('transactions.occurred_on', to);
        const page = must(await qq.order('id').range(at, at + 999)) as unknown as typeof out;
        out.push(...page);
        if (page.length < 1000) break;
      }
      const m = new Map<string, Map<string, number>>();
      for (const e of out) {
        const city = e.property?.building?.city?.name_he ?? 'בלי נכס';
        const byCity = m.get(e.currency) ?? m.set(e.currency, new Map()).get(e.currency)!;
        byCity.set(city, (byCity.get(city) ?? 0) + Number(e.amount));
      }
      return [...m].map(([currency, byCity]) => {
        const cities = [...byCity].map(([city, amount]) => ({ city, amount: Math.round(amount * 100) / 100 })).filter((c) => c.amount !== 0).sort((a, b) => b.amount - a.amount);
        return { currency, cities, total: cities.reduce((a, c) => a + c.amount, 0) };
      });
    },
  });
  // A city keeps its color whatever the period (color follows the entity, not its rank).
  const allCities = [...new Set((q.data ?? []).flatMap((x) => x.cities.map((c) => c.city)))].sort((a, b) => a.localeCompare(b, 'he'));
  const colorOf = (city: string) => CITY_COLORS[allCities.indexOf(city) % CITY_COLORS.length];
  return (
    <Paper withBorder p="md">
      <Title order={4} mb={4}>דמי ניהול משרד, לפי עיר</Title>
      <Group gap="xs" align="flex-end" mb="sm">
        <DateInput size="xs" label="מתאריך" placeholder="מתחילת הספירה" clearable value={from} onChange={(d) => setFrom(d ? dayjs(d).format('YYYY-MM-DD') : null)} valueFormat="DD.MM.YYYY" w={150} />
        <DateInput size="xs" label="עד תאריך" placeholder="היום" clearable value={to} onChange={(d) => setTo(d ? dayjs(d).format('YYYY-MM-DD') : null)} valueFormat="DD.MM.YYYY" w={150} />
        <Text size="xs" c="dimmed" mb={6}>הזכות של המשרד מכל שורת דמי ניהול, לפי העיר של הדירה.</Text>
      </Group>
      {q.isLoading ? <Text size="sm" c="dimmed">טוען…</Text> : !(q.data ?? []).length ? <Text size="sm" c="dimmed">אין דמי ניהול בתקופה</Text> : (q.data ?? []).map((x) => (
        <Stack key={x.currency} gap={6} mb="md">
          <Text size="sm" fw={600}>{x.currency} · סה"כ {money(x.total, x.currency as Currency)}</Text>
          <div role="img" aria-label={x.cities.map((c) => `${c.city} ${Math.round((c.amount / x.total) * 100)}%`).join(', ')}
            style={{ display: 'flex', gap: 2, height: 22, borderRadius: 4, overflow: 'hidden', direction: 'rtl' }}>
            {x.cities.map((c) => (
              <Tooltip key={c.city} label={`${c.city}: ${money(c.amount, x.currency as Currency)} (${((c.amount / x.total) * 100).toFixed(1)}%)`}>
                <div style={{ flex: `${Math.max(c.amount, 0)} 0 0`, background: colorOf(c.city), minWidth: 4 }} />
              </Tooltip>
            ))}
          </div>
          <Table fz="sm" verticalSpacing={2}>
            <Table.Tbody>{x.cities.map((c) => (
              <Table.Tr key={c.city}>
                <Table.Td w={20}><div style={{ width: 10, height: 10, borderRadius: 2, background: colorOf(c.city) }} /></Table.Td>
                <Table.Td>{c.city}</Table.Td>
                <Table.Td>{money(c.amount, x.currency as Currency)}</Table.Td>
                <Table.Td c="dimmed">{((c.amount / x.total) * 100).toFixed(1)}%</Table.Td>
              </Table.Tr>
            ))}</Table.Tbody>
          </Table>
        </Stack>
      ))}
    </Paper>
  );
}

// The final balance of every client with the box's holder (decision 170): the rates of the day
// for each currency in hryvnia are typed in, and each client's hryvnia, dollars, euros and
// shekels are added up into one sum, shown in the currency chosen. As of a date (default today).
// The hryvnia of each client in short (decision 193): what came in (rent and the like), what was
// paid to them (converted, or handed over), and what went to commissions and fees, from a date
// chosen; all before it is one opening balance. The final balance does not depend on that date.
const FB_CURRENCIES = ['USD', 'EUR', 'ILS'] as const;
interface Hryvnia { opening: number; inflow: number; paid: number; fees: number; other: number }
// What went to the company: its commissions and the office fee. All other charges (the manager's
// fee, repairs, bills, brokerage) are one column.
const TO_COMPANY = new Set(['commission', 'office_fee']);
// Where a hryvnia entry of a client goes in the breakdown.
function hryvniaPart(category: string, amount: number): keyof Hryvnia {
  if (amount >= 0) return 'inflow';
  if (category === 'fx' || category === 'transfer') return 'paid';
  return TO_COMPANY.has(category) ? 'fees' : 'other';
}
const PARTS = [
  { key: 'opening', label: 'יתרת פתיחה' }, { key: 'inflow', label: 'נכנס' }, { key: 'paid', label: 'שולם (הומר)' },
  { key: 'other', label: 'דמי ניהול והוצאות' }, { key: 'fees', label: 'עמלות לחברה' },
] as const;
const RATES_KEY = 'final-balance-rates';
function FinalBalance({ box, names }: { box: Box; names: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [since, setSince] = useState<string | null>(null);
  const [rates, setRates] = useState<Record<string, number | ''>>({ USD: '', EUR: '', ILS: '' });
  // The rates typed last time stay, in gray, as the default (decision 172): an empty field uses
  // them; a typed one replaces them and is kept for next time. Kept in this browser only.
  const [saved, setSaved] = useState<Record<string, number>>(() => { try { return JSON.parse(localStorage.getItem(RATES_KEY) ?? '{}'); } catch { return {}; } });
  const typeRate = (c: string, v: number | '') => {
    setRates((r) => ({ ...r, [c]: v }));
    if (v !== '' && v > 0) setSaved((s) => { const n = { ...s, [c]: v }; try { localStorage.setItem(RATES_KEY, JSON.stringify(n)); } catch { /* not kept */ } return n; });
  };
  const [show, setShow] = useState<string>('USD');
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: 'name', desc: false });
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());   // clients whose city rows are open (decision 326)
  const holders = [...(box.holder_party_id ? [box.holder_party_id] : []), ...box.linked_manager_ids];
  const q = useQuery({
    queryKey: ['final-balance', box.id, asOf, since], enabled: open && holders.length > 0,
    queryFn: async () => {
      const out: { amount: number; accounts: { beneficiary_party_id: string; currency: string }; transactions: { id: string; category: string; occurred_on: string }; property: { building: { city: { name_he: string } | null } | null } | null }[] = [];
      for (let at = 0; ; at += 1000) {
        let qq = supabase.from('entries').select('amount, accounts!inner(kind, currency, holder_party_id, beneficiary_party_id), transactions!inner(id, status, occurred_on, category), property:properties(building:buildings(city:cities(name_he)))')
          .eq('accounts.kind', 'manager_cash').in('accounts.holder_party_id', holders).eq('transactions.status', 'posted');
        if (asOf) qq = qq.lte('transactions.occurred_on', asOf);
        const page = must(await qq.order('id').range(at, at + 999)) as unknown as typeof out;
        out.push(...page);
        if (page.length < 1000) break;
      }
      const m = new Map<string, Record<string, number>>();
      const h = new Map<string, Hryvnia>();
      const cities = new Map<string, Set<string>>();   // the client's city, from the apartments of its entries
      // The company's own money is shown per city, Kyiv and Odessa apart (decision 221).
      const office = must(await supabase.rpc('office_party')) as string | null;
      // The company's entries without an apartment (a commission on a client's sum): the city of
      // the client in the same transaction, when all their apartments are in one city.
      const loose = [...new Set(out.filter((e) => e.accounts.beneficiary_party_id === office && !e.property?.building?.city).map((e) => e.transactions.id))];
      const cityOfTxn = new Map<string, string>();
      if (office && loose.length) {
        const other = must(await supabase.from('entries').select('transaction_id, accounts!inner(beneficiary_party_id)').in('transaction_id', loose).neq('accounts.beneficiary_party_id', office)) as unknown as { transaction_id: string; accounts: { beneficiary_party_id: string } }[];
        const parties = [...new Set(other.map((o) => o.accounts.beneficiary_party_id))];
        const owned = parties.length ? must(await supabase.from('ownerships').select('party_id, property:properties(building:buildings(city:cities(name_he)))').in('party_id', parties).is('valid_to', null)) as unknown as { party_id: string; property: { building: { city: { name_he: string } | null } | null } | null }[] : [];
        const cityOfParty = new Map<string, Set<string>>();
        for (const o of owned) { const c = o.property?.building?.city?.name_he; if (c) (cityOfParty.get(o.party_id) ?? cityOfParty.set(o.party_id, new Set()).get(o.party_id)!).add(c); }
        for (const o of other) { const cs = cityOfParty.get(o.accounts.beneficiary_party_id); if (cs?.size === 1) cityOfTxn.set(o.transaction_id, [...cs][0]); }
        // A client with apartments in both cities (decision 250): the city named by the sheet the
        // money came from, in the commission's own text or in that client's conversion or transfer
        // of the same day ("אקסל ההעברות של קייב").
        const named = (t: string | null | undefined) => { const c = ['קייב', 'אודסה'].filter((x) => (t ?? '').includes(x)); return c.length === 1 ? c[0] : null; };
        const dateOf = new Map(out.map((e) => [e.transactions.id, e.transactions.occurred_on]));
        const open = other.filter((o) => !cityOfTxn.has(o.transaction_id) && (cityOfParty.get(o.accounts.beneficiary_party_id)?.size ?? 0) > 1);
        if (open.length) {
          const own = must(await supabase.from('transactions').select('id, description').in('id', [...new Set(open.map((o) => o.transaction_id))])) as { id: string; description: string | null }[];
          for (const t of own) if (named(t.description)) cityOfTxn.set(t.id, named(t.description)!);
          const rest = open.filter((o) => !cityOfTxn.has(o.transaction_id));
          if (rest.length) {
            const days = [...new Set(rest.map((o) => dateOf.get(o.transaction_id)).filter(Boolean))] as string[];
            const near = must(await supabase.from('entries').select('accounts!inner(beneficiary_party_id), transactions!inner(occurred_on, category, description, status)')
              .in('accounts.beneficiary_party_id', [...new Set(rest.map((o) => o.accounts.beneficiary_party_id))]).in('transactions.occurred_on', days)
              .in('transactions.category', ['fx', 'transfer']).eq('transactions.status', 'posted')) as unknown as { accounts: { beneficiary_party_id: string }; transactions: { occurred_on: string; description: string | null } }[];
            for (const o of rest) {
              const cs = new Set(near.filter((n) => n.accounts.beneficiary_party_id === o.accounts.beneficiary_party_id && n.transactions.occurred_on === dateOf.get(o.transaction_id))
                .map((n) => named(n.transactions.description)).filter(Boolean));
              if (cs.size === 1) cityOfTxn.set(o.transaction_id, [...cs][0]!);
            }
          }
        }
      }
      for (const e of out) {
        const city = e.property?.building?.city?.name_he ?? (e.accounts.beneficiary_party_id === office ? cityOfTxn.get(e.transactions.id) : undefined);
        const id = e.accounts.beneficiary_party_id === office ? `${office}|${city ?? 'בלי עיר'}` : e.accounts.beneficiary_party_id;
        if (city) (cities.get(id) ?? cities.set(id, new Set()).get(id)!).add(city);
        const r = m.get(id) ?? m.set(id, {}).get(id)!;
        r[e.accounts.currency] = (r[e.accounts.currency] ?? 0) + Number(e.amount);
        if (e.accounts.currency !== 'UAH') continue;
        const x = h.get(id) ?? h.set(id, { opening: 0, inflow: 0, paid: 0, fees: 0, other: 0 }).get(id)!;
        x[since && e.transactions.occurred_on < since ? 'opening' : hryvniaPart(e.transactions.category, Number(e.amount))] += Number(e.amount);
      }
      return [...m].map(([key, b]) => ({ key, id: key.split('|')[0], part: key.split('|')[1] ?? null, b, city: key.split('|')[1] ??  [...(cities.get(key) ?? [])].sort((x, y) => x.localeCompare(y, 'he')).join(', '), h: h.get(key) ?? { opening: 0, inflow: 0, paid: 0, fees: 0, other: 0 } }));
    },
  });
  const rateOf = (c: string) => (c === 'UAH' ? 1 : Number(rates[c]) || saved[c] || 0);
  const missing = FB_CURRENCIES.filter((c) => (q.data ?? []).some((r) => Math.abs(r.b[c] ?? 0) > 0.005) && !(rateOf(c) > 0));
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const rows = (q.data ?? []).map((r) => {
    const uah = ['UAH', ...FB_CURRENCIES].reduce((a, c) => a + (r.b[c] ?? 0) * rateOf(c), 0);
    return { key: r.key, id: r.id, part: r.part, name: `${names.get(r.id) ?? '—'}${r.part ? ` · ${r.part}` : ''}`, city: r.city, opening: r2(r.h.opening), inflow: r2(r.h.inflow), paid: r2(-r.h.paid), fees: r2(-r.h.fees), other: r2(-r.h.other), UAH: r2(r.b.UAH ?? 0), USD: r2(r.b.USD ?? 0), EUR: r2(r.b.EUR ?? 0), ILS: r2(r.b.ILS ?? 0), total: r2(uah), shown: show === 'UAH' ? r2(uah) : rateOf(show) ? r2(uah / rateOf(show)) : 0 };
  }).filter((r) => r.UAH || r.USD || r.EUR || r.ILS || r.inflow || r.paid || r.fees || r.other);
  type Row = (typeof rows)[number];
  const byRow = (a: Row, b: Row) => {
    const x = a[sort.key as keyof Row], y = b[sort.key as keyof Row];
    const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'he');
    return (sort.desc ? -d : d) || a.name.localeCompare(b.name, 'he');   // same city: by name
  };
  // A client split into rows by city (the company, decision 221) is one row, the sum of its
  // cities, which opens to them (decision 326).
  const NUMS = ['opening', 'inflow', 'paid', 'fees', 'other', 'UAH', 'USD', 'EUR', 'ILS', 'total', 'shown'] as const;
  const byClient = new Map<string, Row[]>();
  for (const r of rows) (byClient.get(r.id) ?? byClient.set(r.id, []).get(r.id)!).push(r);
  const lines = [...byClient.values()].map((rs) => {
    if (rs.length === 1) return { row: rs[0], parts: [] as Row[] };
    const row: Row = { ...rs[0], key: rs[0].id, name: names.get(rs[0].id) ?? '—', city: [...new Set(rs.map((r) => r.city).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'he')).join(', ') };
    for (const k of NUMS) row[k] = r2(rs.reduce((a, r) => a + r[k], 0));
    return { row, parts: [...rs].sort(byRow) };
  }).sort((a, b) => byRow(a.row, b.row));
  const sorted = lines.flatMap((l) => [l.row, ...(unfolded.has(l.row.id) ? l.parts : [])]);   // as on the screen
  const fold = (id: string) => setUnfolded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const sum = (k: keyof Row) => r2(rows.reduce((a, r) => a + Number(r[k]), 0));
  const th = (k: string, label: string) => (
    <Table.Th style={{ cursor: 'pointer', whiteSpace: 'nowrap' }} onClick={() => setSort(sort.key === k ? { ...sort, desc: !sort.desc } : { key: k, desc: k !== 'name' && k !== 'city' })}>
      {label} <Text span size="xs" c={sort.key === k ? undefined : 'dimmed'}>{sort.key === k ? (sort.desc ? '▼' : '▲') : '↕'}</Text>
    </Table.Th>
  );
  // The table as a file for Excel (UTF-8 with a BOM, so Hebrew opens right).
  function download() {
    const head = ['לקוח', 'עיר', ...PARTS.map((p) => `${p.label} (₴)`), 'גריבנה', 'דולר', 'יורו', 'שקל', 'סה"כ בגריבנה', `סה"כ ב-${show}`];
    const lines = [head, ...sorted.map((r) => [r.name, r.city, ...PARTS.map((p) => r[p.key]), r.UAH, r.USD, r.EUR, r.ILS, r.total, r.shown]), ['סה"כ', '', ...PARTS.map((p) => sum(p.key)), sum('UAH'), sum('USD'), sum('EUR'), sum('ILS'), sum('total'), sum('shown')],
      [], [`שערים: USD ${rateOf('USD')} · EUR ${rateOf('EUR')} · ILS ${rateOf('ILS')} גריבנה`, `נכון ל-${asOf ? dayjs(asOf).format('DD.MM.YYYY') : dayjs().format('DD.MM.YYYY')}`, since ? `פירוט הגריבנה מ-${dayjs(since).format('DD.MM.YYYY')}` : 'פירוט הגריבנה מההתחלה']];
    const csv = '\ufeff' + lines.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `יתרה סופית ${dayjs(asOf ?? undefined).format('DD.MM.YYYY')}.csv`;
    a.click();
  }
  return (
    <Paper withBorder p="md">
      <Group justify="space-between">
        <Title order={4}>חישוב יתרה סופית לכל הלקוחות</Title>
        <Button size="xs" variant="light" onClick={() => setOpen((o) => !o)}>{open ? 'סגירה' : 'פתיחה'}</Button>
      </Group>
      {open && <Stack gap="sm" mt="sm">
        <Text size="xs" c="dimmed">פירוט הגריבנה: יתרת פתיחה (הכול לפני "פירוט מתאריך", נטו), נכנס (שכירות וכדומה), שולם (הומר למטבע אחר או נמסר ללקוח), דמי ניהול והוצאות (דמי הניהול של המנהל, תיקונים, חשבונות, תיווך), ועמלות לחברה (עמלות ודמי ניהול משרד). פתיחה + נכנס − שולם − דמי ניהול והוצאות − עמלות לחברה = הגריבנה ביתרה הסופית. מקלידים כמה גריבנה שווה כל מטבע, והיתרה של כל לקוח בכל המטבעות נסכמת לסכום אחד, במטבע שבוחרים. רק חישוב: שום דבר לא נרשם.</Text>
        <Group gap="xs" align="flex-end">
          {FB_CURRENCIES.map((c) => (
            <NumberInput key={c} size="xs" label={`1 ${c} = ₴`} min={0} decimalScale={4} w={120} value={rates[c]} placeholder={saved[c] ? String(saved[c]) : undefined}
              onChange={(x) => typeRate(c, x === '' ? '' : Number(x))}
              error={missing.includes(c) ? 'חסר שער' : undefined} />
          ))}
          <Select size="xs" label="סה״כ במטבע" w={110} data={['USD', 'EUR', 'ILS', 'UAH']} value={show} allowDeselect={false} onChange={(x) => x && setShow(x)} />
          <DateInput size="xs" label="פירוט מתאריך" placeholder="מההתחלה" clearable value={since} onChange={(d) => setSince(d ? dayjs(d).format('YYYY-MM-DD') : null)} valueFormat="DD.MM.YYYY" w={140} />
          <DateInput size="xs" label="נכון לתאריך" placeholder="היום" clearable value={asOf} onChange={(d) => setAsOf(d ? dayjs(d).format('YYYY-MM-DD') : null)} valueFormat="DD.MM.YYYY" w={140} />
          <Button size="xs" variant="default" onClick={download} disabled={!rows.length}>הורדה לאקסל</Button>
        </Group>
        {q.isLoading ? <Text size="sm" c="dimmed">טוען…</Text> : (
          <Table.ScrollContainer minWidth={1280}>
            <Table fz="sm" striped highlightOnHover verticalSpacing={4}>
              <Table.Thead><Table.Tr><Table.Th colSpan={2} />
                <Table.Th colSpan={PARTS.length} ta="center" bg="gray.0" fz="xs">פירוט הגריבנה {since ? `מ-${dayjs(since).format('DD.MM.YYYY')}` : 'מההתחלה'}</Table.Th>
                <Table.Th colSpan={6} ta="center" fz="xs">יתרה סופית</Table.Th></Table.Tr>
                <Table.Tr>{th('name', 'לקוח')}{th('city', 'עיר')}{PARTS.map((p) => th(p.key, p.label))}{th('UAH', 'גריבנה')}{th('USD', 'דולר')}{th('EUR', 'יורו')}{th('ILS', 'שקל')}{th('total', 'סה"כ בגריבנה')}{th('shown', `סה"כ ב-${show}`)}</Table.Tr></Table.Thead>
              <Table.Tbody>
                {lines.flatMap(({ row, parts }) => {
                  const isOpen = unfolded.has(row.id);
                  const line = (r: Row, sub: boolean) => (
                    <Table.Tr key={r.key} bg={sub ? 'blue.0' : undefined}>
                      <Table.Td>
                        <Group gap={4} wrap="nowrap" ps={sub ? 'lg' : 0}>
                          {!sub && parts.length > 0 && (
                            <Tooltip label={isOpen ? 'איחוד לשורה אחת' : `פתיחה לפי עיר (${parts.length})`}>
                              <ActionIcon size="xs" variant="subtle" onClick={() => fold(row.id)} aria-label={isOpen ? 'איחוד' : 'פתיחה'}>{isOpen ? '▾' : '▸'}</ActionIcon>
                            </Tooltip>
                          )}
                          {sub ? <Text size="xs" c="dimmed">· {r.part}</Text> : <Anchor component={Link} to={`/clients/${r.id}`} size="sm">{r.name}</Anchor>}
                        </Group>
                      </Table.Td>
                      <Table.Td c={r.city ? undefined : 'dimmed'}>{sub ? <Text size="xs">{r.part}</Text> : <CityLink city={r.city} />}</Table.Td>
                      {PARTS.map((p) => <Table.Td key={p.key} bg={sub ? undefined : 'gray.0'} c={r[p.key] ? undefined : 'dimmed'}>{r[p.key] ? money(r[p.key], 'UAH') : '—'}</Table.Td>)}
                      {(['UAH', 'USD', 'EUR', 'ILS'] as const).map((c) => <Table.Td key={c} c={r[c] < 0 ? 'red.7' : r[c] ? undefined : 'dimmed'}>{r[c] ? money(r[c], c as Currency) : '—'}</Table.Td>)}
                      <Table.Td>{money(r.total, 'UAH')}</Table.Td>
                      <Table.Td fw={sub ? 400 : 700} c={r.shown < 0 ? 'red.7' : undefined}>{missing.length ? '—' : money(r.shown, show as Currency)}</Table.Td>
                    </Table.Tr>
                  );
                  return [line(row, false), ...(isOpen ? parts.map((p) => line(p, true)) : [])];
                })}
                <Table.Tr fw={700}><Table.Td>סה"כ ({lines.length})</Table.Td><Table.Td />
                  {PARTS.map((p) => <Table.Td key={p.key} bg="gray.0">{money(sum(p.key), 'UAH')}</Table.Td>)}
                  {(['UAH', 'USD', 'EUR', 'ILS'] as const).map((c) => <Table.Td key={c}>{money(sum(c), c as Currency)}</Table.Td>)}
                  <Table.Td>{money(sum('total'), 'UAH')}</Table.Td><Table.Td>{missing.length ? '—' : money(sum('shown'), show as Currency)}</Table.Td></Table.Tr>
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
        {missing.length > 0 && <Text size="xs" c="orange">כדי לחשב את הסה"כ צריך שער ל: {missing.join(', ')}</Text>}
      </Stack>}
    </Paper>
  );
}

// Ofir's box as one balance (decision 246): lei and euros together, at a rate typed here (1 € =
// X lei, the last one kept in this browser), per client and in all. Only a calculation: nothing
// is posted. The same money as the box's cards and its per-client breakdown.
const RON_RATE_KEY = 'ron-eur-rate';
function RonEurBalance({ box, names }: { box: Box; names: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [rate, setRate] = useState<number | ''>('');
  const [saved, setSaved] = useState<number>(() => { try { return Number(localStorage.getItem(RON_RATE_KEY)) || 0; } catch { return 0; } });
  const [show, setShow] = useState<'EUR' | 'RON'>('EUR');
  const [sort, setSort] = useState<{ key: 'name' | 'RON' | 'EUR' | 'total' | 'sentRON' | 'sentEUR' | 'sentTotal'; desc: boolean }>({ key: 'name', desc: false });
  const holders = [...(box.holder_party_id ? [box.holder_party_id] : []), ...box.linked_manager_ids];
  const q = useQuery({
    queryKey: ['ron-eur-balance', box.id, asOf], enabled: open && holders.length > 0,
    queryFn: async () => {
      const out: { amount: number; accounts: { beneficiary_party_id: string; currency: string }; transactions: { category: string } }[] = [];
      for (let at = 0; ; at += 1000) {
        let qq = supabase.from('entries').select('amount, accounts!inner(kind, currency, holder_party_id, beneficiary_party_id), transactions!inner(status, occurred_on, category)')
          .eq('accounts.kind', 'manager_cash').in('accounts.holder_party_id', holders).eq('transactions.status', 'posted');
        if (asOf) qq = qq.lte('transactions.occurred_on', asOf);
        const page = must(await qq.order('id').range(at, at + 999)) as unknown as typeof out;
        out.push(...page);
        if (page.length < 1000) break;
      }
      // b: what is still with the holder; sent: what he already handed to the client (decision 247).
      const m = new Map<string, { b: Record<string, number>; sent: Record<string, number> }>();
      for (const e of out) {
        const r = m.get(e.accounts.beneficiary_party_id) ?? m.set(e.accounts.beneficiary_party_id, { b: {}, sent: {} }).get(e.accounts.beneficiary_party_id)!;
        r.b[e.accounts.currency] = (r.b[e.accounts.currency] ?? 0) + Number(e.amount);
        if (e.transactions.category === 'transfer' && Number(e.amount) < 0) r.sent[e.accounts.currency] = (r.sent[e.accounts.currency] ?? 0) - Number(e.amount);
      }
      return [...m].map(([id, v]) => ({ id, ...v }));
    },
  });
  const k = Number(rate) || saved;   // lei per euro
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const other = [...new Set((q.data ?? []).flatMap((r) => Object.keys(r.b)).filter((c) => c !== 'RON' && c !== 'EUR'))];
  const rows = (q.data ?? []).map((r) => {
    const ron = r2(r.b.RON ?? 0), eur = r2(r.b.EUR ?? 0);
    const inRon = ron + eur * k;
    const sRon = r2(r.sent.RON ?? 0), sEur = r2(r.sent.EUR ?? 0);
    const sentInRon = sRon + sEur * k;
    return { id: r.id, name: names.get(r.id) ?? '—', RON: ron, EUR: eur, total: k ? r2(show === 'RON' ? inRon : inRon / k) : 0,
      sentRON: sRon, sentEUR: sEur, sentTotal: k ? r2(show === 'RON' ? sentInRon : sentInRon / k) : 0 };
  }).filter((r) => r.RON || r.EUR || r.sentRON || r.sentEUR);
  const sorted = [...rows].sort((a, b) => {
    const x = a[sort.key], y = b[sort.key];
    const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'he');
    return sort.desc ? -d : d;
  });
  const sum = (key: 'RON' | 'EUR' | 'total' | 'sentRON' | 'sentEUR' | 'sentTotal') => r2(rows.reduce((a, r) => a + r[key], 0));
  const th = (key: typeof sort.key, label: string) => (
    <Table.Th style={{ cursor: 'pointer', whiteSpace: 'nowrap' }} onClick={() => setSort(sort.key === key ? { ...sort, desc: !sort.desc } : { key, desc: key !== 'name' })}>
      {label} <Text span size="xs" c={sort.key === key ? undefined : 'dimmed'}>{sort.key === key ? (sort.desc ? '▼' : '▲') : '↕'}</Text>
    </Table.Th>
  );
  const typeRate = (v: number | '') => {
    setRate(v);
    if (v !== '' && v > 0) { setSaved(v); try { localStorage.setItem(RON_RATE_KEY, String(v)); } catch { /* not kept */ } }
  };
  const cur = show as Currency;
  return (
    <Paper withBorder p="md">
      <Group justify="space-between">
        <Title order={4}>מאזן כולל: רון ויורו ביחד</Title>
        <Button size="xs" variant="light" onClick={() => setOpen((o) => !o)}>{open ? 'סגירה' : 'פתיחה'}</Button>
      </Group>
      {open && <Stack gap="sm" mt="sm">
        <Text size="xs" c="dimmed">לכל לקוח: מה עדיין אצל {holderOf(box)}, ומה {holderOf(box)} כבר העביר אליו (ההעברות לבעלים), ברון וביורו, ובסכום אחד לפי השער שמקלידים. השער האחרון נשמר כברירת מחדל. רק חישוב: שום דבר לא נרשם.</Text>
        <Group gap="xs" align="flex-end">
          <NumberInput size="xs" label="1 € = רון" min={0} decimalScale={4} w={130} value={rate} placeholder={saved ? String(saved) : 'למשל 4.97'}
            onChange={(x) => typeRate(x === '' ? '' : Number(x))} error={!k ? 'חסר שער' : undefined} />
          <Select size="xs" label="סה״כ במטבע" w={110} data={[{ value: 'EUR', label: 'יורו' }, { value: 'RON', label: 'רון' }]} value={show} allowDeselect={false} onChange={(x) => x && setShow(x as 'EUR' | 'RON')} />
          <DateInput size="xs" label="נכון לתאריך" placeholder="היום" clearable value={asOf} onChange={(d) => setAsOf(d ? dayjs(d).format('YYYY-MM-DD') : null)} valueFormat="DD.MM.YYYY" w={140} />
          <ExportButtons title={`מאזן כולל ${box.name}`} subtitle={`1 € = ${k || '?'} רון · נכון ל-${dayjs(asOf ?? undefined).format('DD.MM.YYYY')}`}
            headers={['לקוח', 'אצל המנהל: רון', 'אצל המנהל: יורו', `אצל המנהל: סה"כ ב${show === 'EUR' ? 'יורו' : 'רון'}`, 'כבר אצל הלקוח: רון', 'כבר אצל הלקוח: יורו', `כבר אצל הלקוח: סה"כ ב${show === 'EUR' ? 'יורו' : 'רון'}`]}
            rows={() => [...sorted.map((r) => [r.name, r.RON, r.EUR, k ? r.total : null, r.sentRON, r.sentEUR, k ? r.sentTotal : null]),
              ['סה"כ', sum('RON'), sum('EUR'), k ? sum('total') : null, sum('sentRON'), sum('sentEUR'), k ? sum('sentTotal') : null]]} />
        </Group>
        {k > 0 && rows.length > 0 && (
          <SimpleGrid cols={{ base: 1, sm: 4 }}>
            <Paper withBorder p="sm"><Text size="sm" c="dimmed">רון</Text><Text fw={700} fz={20}>{money(sum('RON'), 'RON' as Currency)}</Text></Paper>
            <Paper withBorder p="sm"><Text size="sm" c="dimmed">יורו</Text><Text fw={700} fz={20}>{money(sum('EUR'), 'EUR')}</Text></Paper>
            <Paper withBorder p="sm" bg="blue.0"><Text size="sm" c="dimmed">מאזן כולל ב{show === 'EUR' ? 'יורו' : 'רון'}</Text><Text fw={700} fz={22}>{money(sum('total'), cur)}</Text>
              <Text size="xs" c="dimmed">לפי 1 € = {k} רון</Text></Paper>
            <Paper withBorder p="sm" bg="teal.0"><Text size="sm" c="dimmed">כבר הועבר ללקוחות</Text><Text fw={700} fz={22}>{money(sum('sentTotal'), cur)}</Text>
              <Text size="xs" c="dimmed">{money(sum('sentRON'), 'RON' as Currency)} · {money(sum('sentEUR'), 'EUR')}</Text></Paper>
          </SimpleGrid>
        )}
        {other.length > 0 && <Text size="xs" c="orange">יש גם יתרות ב-{other.join(', ')}, שלא נכללו כאן.</Text>}
        {q.isLoading ? <Text size="sm" c="dimmed">טוען…</Text> : (
          <Table.ScrollContainer minWidth={900}>
            <Table fz="sm" striped highlightOnHover verticalSpacing={4}>
              <Table.Thead>
                <Table.Tr><Table.Th /><Table.Th colSpan={3} ta="center" fz="xs" bg="blue.0">עדיין אצל {holderOf(box)}</Table.Th><Table.Th colSpan={3} ta="center" fz="xs" bg="teal.0">כבר אצל הלקוח</Table.Th></Table.Tr>
                <Table.Tr>{th('name', 'לקוח')}{th('RON', 'רון')}{th('EUR', 'יורו')}{th('total', `סה"כ ב${show === 'EUR' ? 'יורו' : 'רון'}`)}{th('sentRON', 'רון')}{th('sentEUR', 'יורו')}{th('sentTotal', `סה"כ ב${show === 'EUR' ? 'יורו' : 'רון'}`)}</Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {sorted.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td><Anchor component={Link} to={`/clients/${r.id}`} size="sm">{r.name}</Anchor></Table.Td>
                    <Table.Td c={r.RON < 0 ? 'red.7' : r.RON ? undefined : 'dimmed'}>{r.RON ? money(r.RON, 'RON' as Currency) : '—'}</Table.Td>
                    <Table.Td c={r.EUR < 0 ? 'red.7' : r.EUR ? undefined : 'dimmed'}>{r.EUR ? money(r.EUR, 'EUR') : '—'}</Table.Td>
                    <Table.Td fw={700} c={r.total < 0 ? 'red.7' : undefined}>{k ? money(r.total, cur) : '—'}</Table.Td>
                    <Table.Td c={r.sentRON ? undefined : 'dimmed'}>{r.sentRON ? money(r.sentRON, 'RON' as Currency) : '—'}</Table.Td>
                    <Table.Td c={r.sentEUR ? undefined : 'dimmed'}>{r.sentEUR ? money(r.sentEUR, 'EUR') : '—'}</Table.Td>
                    <Table.Td fw={600}>{k && (r.sentRON || r.sentEUR) ? money(r.sentTotal, cur) : '—'}</Table.Td>
                  </Table.Tr>
                ))}
                <Table.Tr fw={700}><Table.Td>סה"כ ({rows.length})</Table.Td><Table.Td>{money(sum('RON'), 'RON' as Currency)}</Table.Td><Table.Td>{money(sum('EUR'), 'EUR')}</Table.Td><Table.Td>{k ? money(sum('total'), cur) : '—'}</Table.Td>
                  <Table.Td>{money(sum('sentRON'), 'RON' as Currency)}</Table.Td><Table.Td>{money(sum('sentEUR'), 'EUR')}</Table.Td><Table.Td>{k ? money(sum('sentTotal'), cur) : '—'}</Table.Td></Table.Tr>
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Stack>}
    </Paper>
  );
}

// Every transfer the holder made to a client (decision 248): from his reports and from the box,
// who, when and how much, sorted by client, date or amount, either way.
function HolderTransfers({ box, names }: { box: Box; names: Map<string, string> }) {
  type Key = 'name' | 'on' | 'amount';
  const [sort, setSort] = useState<{ key: Key; desc: boolean }>({ key: 'on', desc: true });
  const [currency, setCurrency] = useState<string | null>(null);
  const holders = [...(box.holder_party_id ? [box.holder_party_id] : []), ...box.linked_manager_ids];
  const q = useQuery({
    queryKey: ['holder-transfers', box.id], enabled: holders.length > 0,
    queryFn: async () => {
      const out: { id: string; amount: number; currency: string; memo: string | null; accounts: { beneficiary_party_id: string }; transactions: { id: string; occurred_on: string; description: string | null; import_batch_id: string | null } }[] = [];
      for (let at = 0; ; at += 1000) {
        const page = must(await supabase.from('entries').select('id, amount, currency, memo, accounts!inner(kind, holder_party_id, beneficiary_party_id), transactions!inner(id, status, category, occurred_on, description, import_batch_id)')
          .eq('accounts.kind', 'manager_cash').in('accounts.holder_party_id', holders).eq('transactions.status', 'posted').eq('transactions.category', 'transfer')
          .lt('amount', 0).order('id').range(at, at + 999)) as unknown as typeof out;
        out.push(...page);
        if (page.length < 1000) break;
      }
      return out.map((e) => ({ id: e.id, client: e.accounts.beneficiary_party_id, on: e.transactions.occurred_on, amount: -Number(e.amount), currency: e.currency,
        what: e.memo ?? e.transactions.description ?? '', report: !!e.transactions.import_batch_id }));
    },
  });
  const nameOf = (id: string) => names.get(id) ?? '—';
  const currencies = [...new Set((q.data ?? []).map((r) => r.currency))].sort();
  const rows = (q.data ?? []).filter((r) => !currency || r.currency === currency).sort((a, b) => {
    const d = sort.key === 'name' ? nameOf(a.client).localeCompare(nameOf(b.client), 'he') : sort.key === 'on' ? a.on.localeCompare(b.on) : a.amount - b.amount;
    return (sort.desc ? -d : d) || b.on.localeCompare(a.on);
  });
  const totals = currencies.map((c) => ({ c, t: Math.round(rows.filter((r) => r.currency === c).reduce((x, r) => x + r.amount, 0) * 100) / 100 })).filter((x) => x.t);
  const th = (key: Key, label: string, w?: number) => (
    <Table.Th w={w} style={{ cursor: 'pointer', whiteSpace: 'nowrap', userSelect: 'none' }} onClick={() => setSort(sort.key === key ? { key, desc: !sort.desc } : { key, desc: key !== 'name' })}>
      {label} <Text span size="xs" c={sort.key === key ? undefined : 'dimmed'}>{sort.key === key ? (sort.desc ? '▼' : '▲') : '↕'}</Text>
    </Table.Th>
  );
  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm" wrap="wrap">
        <Title order={4}>העברות של {holderOf(box)} ללקוחות</Title>
        <Group gap="xs">
          {currencies.length > 1 && <SegmentedControl size="xs" value={currency ?? ''} onChange={(v) => setCurrency(v || null)} data={[{ value: '', label: 'הכול' }, ...currencies.map((c) => ({ value: c, label: c }))]} />}
          <ExportButtons title={`העברות ${holderOf(box)} ללקוחות`} subtitle={currency ?? 'כל המטבעות'} headers={['לקוח', 'תאריך', 'סכום', 'מטבע', 'תיאור', 'מקור']}
            rows={() => rows.map((r) => [nameOf(r.client), date(r.on), r.amount, r.currency, r.what, r.report ? 'דוח' : 'קופה'])} />
        </Group>
      </Group>
      {q.isLoading ? <Text size="sm" c="dimmed">טוען…</Text> : !rows.length ? <Text size="sm" c="dimmed">אין העברות</Text> : (
        <Table.ScrollContainer minWidth={640}>
          <Table fz="sm" striped highlightOnHover verticalSpacing={4}>
            <Table.Thead><Table.Tr>{th('name', 'לקוח')}{th('on', 'תאריך', 110)}{th('amount', 'סכום', 140)}<Table.Th>תיאור</Table.Th><Table.Th w={70}>מקור</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {rows.map((r) => (
                <Table.Tr key={r.id}>
                  <Table.Td><Anchor component={Link} to={`/clients/${r.client}`} size="sm">{nameOf(r.client)}</Anchor></Table.Td>
                  <Table.Td>{date(r.on)}</Table.Td>
                  <Table.Td fw={600} style={{ whiteSpace: 'nowrap' }}>{money(r.amount, r.currency as Currency)}</Table.Td>
                  <Table.Td><Text size="xs" c="dimmed" lineClamp={2}>{r.what}</Text></Table.Td>
                  <Table.Td><Badge size="xs" variant="light" color={r.report ? 'grape' : 'blue'}>{r.report ? 'דוח' : 'קופה'}</Badge></Table.Td>
                </Table.Tr>
              ))}
              <Table.Tr fw={700}><Table.Td>סה"כ ({rows.length})</Table.Td><Table.Td /><Table.Td colSpan={3}>{totals.map((x) => money(x.t, x.c as Currency)).join(' · ')}</Table.Td></Table.Tr>
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Paper>
  );
}

// Loans from the office to clients (decision 305), in the office's box: what each client was lent,
// what came back and what is still owed. A loan leaves the office's own account and lands in the
// client's money (the client's bank, or the client's cash at a box's holder, such as Gershon); the
// debt shows on the client's card as "הלוואה". It comes back as a part of a sum a manager sent us
// ("החזר הלוואה למשרד" in the division), or straight here.
function OfficeLoans({ box, canWrite, names }: { box: Box; canWrite: boolean; names: Map<string, string> }) {
  const ls = useLoans();
  const [giving, setGiving] = useState(false);
  const [repaying, setRepaying] = useState<LoanLine | null>(null);
  const rows = ls.data ?? [];
  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm">
        <Title order={4}>הלוואות ללקוחות</Title>
        {canWrite && <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setGiving(true)}>הלוואה ללקוח</Button>}
      </Group>
      {ls.error && <Alert color="red">{(ls.error as Error).message}</Alert>}
      {!rows.length ? <Text size="sm" c="dimmed">{ls.isLoading ? 'טוען…' : 'אין הלוואות.'}</Text> : (
        <Table fz="sm" verticalSpacing={4}>
          <Table.Thead><Table.Tr><Table.Th>לקוח</Table.Th><Table.Th>הלווינו</Table.Th><Table.Th>הוחזר</Table.Th><Table.Th>עוד חייב</Table.Th><Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>{rows.map((l) => (
            <Table.Tr key={`${l.client}|${l.currency}`}>
              <Table.Td><PartyLink party={{ id: l.client, display_name: names.get(l.client) ?? 'לקוח' }} /></Table.Td>
              <Table.Td>{money(l.lent, l.currency as Currency)}</Table.Td>
              <Table.Td>{money(l.repaid, l.currency as Currency)}</Table.Td>
              <Table.Td fw={700} c={l.owed > 0 ? 'orange' : 'teal'}>{l.owed > 0 ? money(l.owed, l.currency as Currency) : 'הוחזר כולו'}</Table.Td>
              <Table.Td>{canWrite && l.owed > 0 && <Button size="compact-xs" variant="light" onClick={() => setRepaying(l)}>החזר ישיר</Button>}</Table.Td>
            </Table.Tr>
          ))}</Table.Tbody>
        </Table>
      )}
      <Text size="xs" c="dimmed" mt="xs">החזר מכסף שמנהל מעביר (למשל גרשון): בקופה שלו, ב"חלוקה" של הסכום, בוחרים "החזר הלוואה למשרד". החזר ישיר: כשהלקוח החזיר בעצמו.</Text>
      {giving && <NewLoan onClose={() => setGiving(false)} />}
      {repaying && <RepayLoan box={box} loan={repaying} name={names.get(repaying.client) ?? 'לקוח'} onClose={() => setRepaying(null)} />}
    </Paper>
  );
}

function NewLoan({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const clients = useClients();
  const boxes = useBoxes();
  const [v, setV] = useState({ client: null as string | null, on: dayjs().format('YYYY-MM-DD') as string | null, amount: '' as number | '', currency: 'USD' as Currency,
    to: null as string | null, property: null as string | null, notes: '' });
  const props = useClientProperties(v.client ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Where the money went: the client's cash at a box's holder (Gershon), or the client's own bank.
  const targets = [
    ...(boxes.data ?? []).filter((b) => !b.is_office && b.holder_party_id && b.country_code)
      .map((b) => ({ value: `manager_cash|${b.holder_party_id}|${b.country_code}`, label: `הכסף של הלקוח אצל ${holderOf(b)}` })),
    ...COUNTRIES.map((c) => ({ value: `client_bank||${c}`, label: `חשבון הבנק של הלקוח (${COUNTRY_HE[c]})` })),
  ];
  async function save() {
    setBusy(true); setError(null);
    const [kind, holder, country] = v.to!.split('|');
    const r = await supabase.rpc('cash_loan_give', { p_client: v.client, p_amount: Number(v.amount), p_currency: v.currency, p_on: v.on, p_to_kind: kind,
      p_to_holder: holder || null, p_country: country, p_property: v.property, p_notes: v.notes.trim() || null });
    setBusy(false);
    if (r.error) { setError(r.error.message); return; }
    notifications.show({ color: 'teal', message: 'ההלוואה נרשמה, גם בכרטיס הלקוח' });
    await qc.invalidateQueries();
    onClose();
  }
  return (
    <Modal opened onClose={onClose} title="הלוואה מהמשרד ללקוח" size="lg">
      <Stack>
        <Select label="ללקוח" required searchable data={(clients.data ?? []).map((c) => ({ value: c.id, label: c.display_name }))} value={v.client}
          onChange={(x) => setV({ ...v, client: x, property: null })} nothingFoundMessage="לא נמצא" />
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <DateInput label="תאריך" required value={v.on} onChange={(d) => setV({ ...v, on: d ? dayjs(d).format('YYYY-MM-DD') : null })} valueFormat="DD.MM.YYYY" />
          <Group gap="xs" wrap="nowrap" align="flex-end">
            <NumberInput label="סכום" required min={0} thousandSeparator="," value={v.amount} onChange={(x) => setV({ ...v, amount: x === '' ? '' : Number(x) })} style={{ flex: 1 }} />
            <Select w={90} data={CURRENCIES} value={v.currency} allowDeselect={false} onChange={(x) => x && setV({ ...v, currency: x as Currency })} />
          </Group>
        </SimpleGrid>
        <Select label="לאן הכסף הלך" required data={targets} value={v.to} onChange={(x) => setV({ ...v, to: x })}
          description="הכסף נכנס לשם בכרטיס הלקוח. משם רושמים כרגיל את מה שהלקוח עשה איתו, למשל העברה לגרשון או הוצאת שיפוץ בכרטיס הנכס" />
        <Select label="דירה (לא חובה)" clearable data={(props.data ?? []).map((p) => ({ value: p.id, label: propertyTitle(p) }))} value={v.property} onChange={(x) => setV({ ...v, property: x })}
          disabled={!v.client} />
        <TextInput label="פירוט" placeholder="למשל: לסיום השיפוץ" value={v.notes} onChange={(e) => setV({ ...v, notes: e.currentTarget.value })} />
        <Text size="xs" c="dimmed">יוצא מהחשבון של המשרד, נכנס לכסף של הלקוח, ובכרטיס שלו נפתח חוב "הלוואה" באותו סכום. הלוואה לא נערכת: מוחקים אותה ורושמים מחדש.</Text>
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button>
          <Button onClick={save} loading={busy} disabled={!v.client || !v.on || !v.amount || !v.to}>רישום ההלוואה</Button></Group>
      </Stack>
    </Modal>
  );
}

// A repayment the client made on their own (not through a manager's sum): out of one of the
// client's accounts in the loan's currency, into the office.
function RepayLoan({ box, loan, name, onClose }: { box: Box; loan: LoanLine; name: string; onClose: () => void }) {
  const qc = useQueryClient();
  const accs = useClientAccounts(loan.client);
  const options = (accs.data ?? []).filter((a) => a.currency === loan.currency && a.active && a.kind !== 'loan' && a.kind !== 'company')
    .map((a) => ({ value: a.id, label: a.kind === 'client_bank' ? `חשבון הבנק של הלקוח · ${a.country_code}` : `${a.holder?.display_name ?? ''} · ${money(a.balance, a.currency as Currency)}` }));
  const [v, setV] = useState({ from: null as string | null, on: dayjs().format('YYYY-MM-DD') as string | null, amount: loan.owed as number | '', notes: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const from = v.from ?? options.find((o) => o.label.startsWith('חשבון הבנק'))?.value ?? options[0]?.value ?? null;
  const over = Number(v.amount) > loan.owed;
  async function save() {
    setBusy(true); setError(null);
    const r = await supabase.rpc('cash_loan_repay', { p_box: box.id, p_from: from, p_amount: Number(v.amount), p_uah: null, p_on: v.on, p_notes: v.notes.trim() || null, p_parent: null });
    setBusy(false);
    if (r.error) { setError(r.error.message); return; }
    notifications.show({ color: 'teal', message: 'ההחזר נרשם' });
    await qc.invalidateQueries();
    onClose();
  }
  return (
    <Modal opened onClose={onClose} title={`החזר הלוואה מ${name}`} size="md">
      <Stack>
        <Text size="sm">עוד חייב: {money(loan.owed, loan.currency as Currency)}</Text>
        <Select label="מאיזה כסף של הלקוח" required allowDeselect={false} data={options} value={from} onChange={(x) => setV({ ...v, from: x })}
          nothingFoundMessage={`אין ללקוח חשבון ב-${loan.currency}`} />
        <DateInput label="תאריך" required value={v.on} onChange={(d) => setV({ ...v, on: d ? dayjs(d).format('YYYY-MM-DD') : null })} valueFormat="DD.MM.YYYY" />
        <NumberInput label={`סכום (${loan.currency})`} required min={0} thousandSeparator="," value={v.amount} onChange={(x) => setV({ ...v, amount: x === '' ? '' : Number(x) })}
          error={over ? 'יותר מהחוב' : undefined} />
        <TextInput label="פירוט" value={v.notes} onChange={(e) => setV({ ...v, notes: e.currentTarget.value })} />
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button>
          <Button onClick={save} loading={busy} disabled={!from || !v.on || !v.amount || over}>רישום ההחזר</Button></Group>
      </Stack>
    </Modal>
  );
}

// Automatic rules for money that belongs to the office (decision 324): a payment to the company's own
// client is income in this box; a client who owes the office sends every new income on to it.
interface AutoRule { id: string; party_id: string; rule: 'payout_to_office' | 'income_to_office'; label: string | null; currency: string | null; keep: number; active: boolean }
function OfficeAutoRules({ names }: { names: Map<string, string> }) {
  const access = useAccess();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['office-auto-rules'],
    queryFn: async () => {
      const rules = must(await supabase.from('office_auto_rules').select('id, party_id, rule, label, currency, keep, active').order('created_at')) as AutoRule[];
      const sent = new Map<string, number>();
      const debtors = rules.filter((r) => r.rule === 'income_to_office').map((r) => r.party_id);
      if (debtors.length) {
        const rows = must(await supabase.from('entries').select('amount, accounts!inner(kind, beneficiary_party_id), transactions!inner(category, status)')
          .eq('transactions.category', 'debt_repay').eq('transactions.status', 'posted').eq('accounts.kind', 'manager_cash').in('accounts.beneficiary_party_id', debtors)) as unknown as { amount: number; accounts: { beneficiary_party_id: string } }[];
        for (const r of rows) sent.set(r.accounts.beneficiary_party_id, (sent.get(r.accounts.beneficiary_party_id) ?? 0) - Number(r.amount));
      }
      return { rules, sent };
    },
  });
  const rules = q.data?.rules ?? [];
  if (!rules.length) return null;
  const toggle = async (r: AutoRule) => {
    const { error } = await supabase.from('office_auto_rules').update({ active: !r.active }).eq('id', r.id);
    if (error) notifications.show({ color: 'red', message: error.message });
    qc.invalidateQueries({ queryKey: ['office-auto-rules'] });
  };
  return (
    <Paper withBorder p="md">
      <Title order={4} mb="xs">כללים אוטומטיים</Title>
      <Table fz="sm" verticalSpacing={4}>
        <Table.Thead><Table.Tr><Table.Th>לקוח</Table.Th><Table.Th>מה קורה</Table.Th><Table.Th>עד עכשיו</Table.Th><Table.Th>פעיל</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>{rules.map((r) => (
          <Table.Tr key={r.id}>
            <Table.Td><PartyLink party={{ id: r.party_id, display_name: names.get(r.party_id) ?? 'לקוח' }} /></Table.Td>
            <Table.Td>{r.rule === 'payout_to_office'
              ? 'כל העברה ללקוח מקופה נרשמת גם כהכנסה בקופת המשרד'
              : `כל הכנסה חדשה (נטו, אחרי דמי ניהול) עוברת לכסף של המשרד אצל אותו מנהל, בשם "${r.label || 'החזר חוב שיפוץ'}". נשאר ללקוח: ${money(Number(r.keep), (r.currency ?? 'UAH') as Currency)}`}</Table.Td>
            <Table.Td>{r.rule === 'income_to_office' ? money(Math.round((q.data?.sent.get(r.party_id) ?? 0) * 100) / 100, (r.currency ?? 'UAH') as Currency) : ''}</Table.Td>
            <Table.Td><Switch size="xs" checked={r.active} disabled={!access.isAdmin} onChange={() => toggle(r)} aria-label="פעיל" /></Table.Td>
          </Table.Tr>
        ))}</Table.Tbody>
      </Table>
    </Paper>
  );
}
