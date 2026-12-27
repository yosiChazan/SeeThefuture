import { Alert, Badge, Button, Checkbox, FileInput, Group, Modal, SegmentedControl, Select, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconFileTypePdf } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { parseLibra, type Statement, type StatementLine } from '../intake/libra';
import { reconcile, type Match, type Reconciliation, type Transfer } from '../intake/verify';
import { useAccess } from '../lib/access';
import { date, money } from '../lib/format';
import { pdfLines } from '../lib/pdftext';
import { must, supabase } from '../lib/supabase';
import type { Currency } from '../lib/types';

// Verifying transfers to an owner against the owner's Libra statement (SPEC decision 293).
// The PDF is read in the browser and is not uploaded. Each credit of exactly the amount of a
// reported transfer verifies it: same day at once, another day only after "yes, that can be
// the date". Nothing in the ledger changes; the verification is a row of its own.

interface ClientTransfer { transaction_id: string; occurred_on: string; description: string | null; amount: number; currency: Currency; owner_id: string; owner_name: string; confirmed_at: string | null; method: string | null; bank_ref: string | null }

const norm = (iban: string | null) => (iban ?? '').replace(/\s/g, '').toUpperCase();

function BankCell({ l, c }: { l: StatementLine; c: Currency }) {
  return (
    <Stack gap={0}>
      <Text size="sm">{date(l.date)} · <b>{money(l.amount, c)}</b></Text>
      <Text size="xs" c="dimmed" lineClamp={2}>{l.payer ?? 'משלם לא ידוע'}{l.details ? ` · ${l.details}` : ''}</Text>
    </Stack>
  );
}

function SystemCell({ t, c }: { t: Transfer; c: Currency }) {
  return (
    <Stack gap={0}>
      <Text size="sm">{date(t.date)} · <b>{money(t.amount, c)}</b></Text>
      <Text size="xs" c="dimmed" lineClamp={2}>{t.description}</Text>
    </Stack>
  );
}

// The answer first: did every transfer Itai declared for the statement's period arrive?
function Verdict({ r, from, to }: { r: Reconciliation; from: string; to: string }) {
  const s = r.summary;
  const items = [
    s.verifiedBefore && `${s.verifiedBefore} אומתו כבר קודם`,
    s.arrived && `${s.arrived} הגיעו באותו תאריך`,
    s.otherDate && `${s.otherDate} הגיעו בתאריך אחר (צריך לאשר למטה)`,
    s.amountDiff && `${s.amountDiff} הגיעו בסכום אחר`,
    s.missing && `${s.missing} חסרות בבנק`,
    s.undeclared && `${s.undeclared} זיכויים מאיתי בלי הצהרה`,
  ].filter(Boolean) as string[];
  const ok = s.complete && !s.undeclared && !s.amountDiff;
  const title = !s.declared
    ? `איתי לא דיווח על העברות בין ${date(from)} ל-${date(to)}`
    : ok ? `כל ${s.declared} ההעברות שאיתי דיווח בין ${date(from)} ל-${date(to)} הגיעו`
    : `לא כל ההעברות מתאימות: ${s.declared} העברות דווחו בין ${date(from)} ל-${date(to)}`;
  return (
    <Alert color={ok && s.declared ? 'teal' : s.missing || s.amountDiff || s.undeclared ? 'red' : 'orange'} title={title}>
      {items.length > 0 && <Text size="sm">{items.join(' · ')}</Text>}
    </Alert>
  );
}

export function BankStatementVerify({ onClose }: { onClose: () => void }) {
  const access = useAccess();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [statement, setStatement] = useState<Statement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [ownerPick, setOwnerPick] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());        // exact matches the user unticked
  const [answers, setAnswers] = useState<Record<string, 'yes' | 'no'>>({});
  const [busy, setBusy] = useState(false);

  async function read(f: File | null) {
    setFile(f); setStatement(null); setError(null); setOwnerPick(null); setSkip(new Set()); setAnswers({});
    if (!f) return;
    setReading(true);
    try { setStatement(parseLibra(await pdfLines(await f.arrayBuffer()))); } catch (e) { setError((e as Error).message); }
    setReading(false);
  }

  // The owner: by the statement's IBAN on an owner's account, otherwise picked by hand.
  const accounts = useQuery({
    queryKey: ['client-bank-ibans'], enabled: !!statement,
    queryFn: async () => must(await supabase.from('accounts').select('iban, beneficiary_party_id').eq('kind', 'client_bank').not('iban', 'is', null)) as { iban: string; beneficiary_party_id: string }[],
  });
  const transfers = useQuery({
    queryKey: ['client-transfers', statement?.currency], enabled: !!statement,
    queryFn: async () => must(await supabase.from('client_transfers').select('transaction_id, occurred_on, description, amount, currency, owner_id, owner_name, confirmed_at, method, bank_ref')
      .eq('currency', statement!.currency).order('occurred_on').limit(5000)) as ClientTransfer[],
  });
  const byIban = statement ? accounts.data?.find((a) => norm(a.iban) === norm(statement.iban))?.beneficiary_party_id ?? null : null;
  const owner = ownerPick ?? byIban;
  const owners = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of transfers.data ?? []) m.set(t.owner_id, t.owner_name);
    return [...m].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'he'));
  }, [transfers.data]);

  const result = useMemo(() => {
    if (!statement || !owner || !transfers.data) return null;
    const mine: Transfer[] = transfers.data.filter((t) => t.owner_id === owner).map((t) => ({
      id: t.transaction_id, date: t.occurred_on, amount: Number(t.amount), description: t.description, bankRef: t.bank_ref, verified: !!t.confirmed_at,
    }));
    return { mine, r: reconcile(statement.lines, mine, statement) };
  }, [statement, owner, transfers.data]);

  const chosen: Match[] = result ? [...result.r.exact.filter((m) => !skip.has(m.transfer.id)), ...result.r.ask.filter((m) => answers[m.transfer.id] === 'yes')] : [];
  const unanswered = result ? result.r.ask.filter((m) => !answers[m.transfer.id]).length : 0;

  async function save() {
    if (!statement || !chosen.length) return;
    setBusy(true);
    const { data: u } = await supabase.auth.getUser();
    const note = `דף חשבון Libra ${statement.iban.slice(-4)}, ${date(statement.from)}–${date(statement.to)}${file ? ` (${file.name})` : ''}`;
    const rows = chosen.map((m) => ({
      transaction_id: m.transfer.id, confirmed_by: u.user?.id, method: 'bank_statement',
      bank_date: m.line.date, bank_amount: m.line.amount, bank_ref: m.line.ref, bank_iban: statement.iban,
      bank_details: [m.line.payer, m.line.details].filter(Boolean).join(' · ') || null,
      note: m.days ? `${note}. בדוח ${date(m.transfer.date)}, בבנק ${date(m.line.date)}` : note,
    }));
    const r = await supabase.from('transfer_confirmations').insert(rows);
    setBusy(false);
    if (r.error) { notifications.show({ color: 'red', message: r.error.message }); return; }
    notifications.show({ color: 'teal', message: `סומנו ${rows.length} העברות כמאומתות בבנק` });
    for (const k of ['owner-transfers', 'client-transfers', 'transfer-verifications']) await qc.invalidateQueries({ queryKey: [k] });
    onClose();
  }

  const r = result?.r;
  return (
    <Modal opened onClose={onClose} title="אימות העברות מול דף חשבון בנק" size="xl">
      <Stack>
        <Text size="sm">מעלים דף חשבון של הבעלים מ-Libra (PDF). כל זיכוי בדף שהסכום שלו זהה להעברה שהמנהל דיווח מסמן אותה "אומת בבנק". הקובץ נקרא במחשב הזה ולא נשמר.</Text>
        <FileInput label="דף חשבון (PDF)" placeholder="Extras de cont מ-Libra Internet Banking" accept=".pdf,application/pdf" value={file} onChange={read}
          leftSection={<IconFileTypePdf size={16} />} clearable disabled={reading} />
        {reading && <Text size="sm" c="dimmed">קורא את הדף…</Text>}
        {error && <Alert color="red" title="הדף לא נקרא">{error}</Alert>}
        {statement && (
          <Alert color="blue" title={`${statement.holder || 'בעל החשבון'} · ${statement.iban} · ${statement.currency}`}>
            <Text size="sm">{date(statement.from)}–{date(statement.to)} · {statement.lines.filter((l) => l.amount > 0).length} זיכויים · היתרות בדף מתאימות לתנועות.</Text>
          </Alert>
        )}
        {statement && (
          <Select label="הבעלים במערכת" searchable value={owner} onChange={setOwnerPick} data={owners}
            description={byIban && !ownerPick ? 'נמצא לפי מספר החשבון' : 'מספר החשבון לא רשום אצל אף בעלים. בחרו את הבעלים.'} />
        )}
        {r && result && !access.canEdit('RO') && <Alert color="orange">אפשר לראות את ההתאמה, אבל רק עובד עם הרשאת עריכה ברומניה שומר אימות.</Alert>}
        {r && result && <Verdict r={r} from={statement!.from} to={statement!.to} />}
        {r && result && (
          <>
            <Title order={5}>אומת: סכום ותאריך זהים ({r.exact.length})</Title>
            {r.exact.length ? (
              <Table fz="sm" verticalSpacing={4}>
                <Table.Thead><Table.Tr><Table.Th w={40} /><Table.Th>בבנק</Table.Th><Table.Th>בדוח של המנהל</Table.Th></Table.Tr></Table.Thead>
                <Table.Tbody>{r.exact.map((m) => (
                  <Table.Tr key={m.transfer.id}>
                    <Table.Td><Checkbox checked={!skip.has(m.transfer.id)} onChange={(e) => { const n = new Set(skip); if (e.currentTarget.checked) n.delete(m.transfer.id); else n.add(m.transfer.id); setSkip(n); }} /></Table.Td>
                    <Table.Td><BankCell l={m.line} c={statement!.currency} /></Table.Td>
                    <Table.Td><SystemCell t={m.transfer} c={statement!.currency} /></Table.Td>
                  </Table.Tr>
                ))}</Table.Tbody>
              </Table>
            ) : <Text size="sm" c="dimmed">אין</Text>}

            <Title order={5}>סכום זהה, תאריך אחר: האם ייתכן שזה התאריך? ({r.ask.length})</Title>
            {r.ask.length ? (
              <Table fz="sm" verticalSpacing={4}>
                <Table.Thead><Table.Tr><Table.Th>בבנק</Table.Th><Table.Th>בדוח של המנהל (התאריך הקרוב ביותר)</Table.Th><Table.Th>הפרש</Table.Th><Table.Th>זו אותה העברה?</Table.Th></Table.Tr></Table.Thead>
                <Table.Tbody>{r.ask.map((m) => (
                  <Table.Tr key={m.transfer.id}>
                    <Table.Td><BankCell l={m.line} c={statement!.currency} /></Table.Td>
                    <Table.Td><SystemCell t={m.transfer} c={statement!.currency} /></Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}><Badge variant="light" color={m.days > 31 ? 'red' : 'orange'}>{m.days} ימים</Badge></Table.Td>
                    <Table.Td><SegmentedControl size="xs" value={answers[m.transfer.id] ?? ''} onChange={(v) => setAnswers({ ...answers, [m.transfer.id]: v as 'yes' | 'no' })}
                      data={[{ value: 'yes', label: 'כן, לאמת' }, { value: 'no', label: 'לא' }]} /></Table.Td>
                  </Table.Tr>
                ))}</Table.Tbody>
              </Table>
            ) : <Text size="sm" c="dimmed">אין</Text>}

            {r.amountDiff.length > 0 && (
              <>
                <Title order={5}>סכום שונה ({r.amountDiff.length})</Title>
                <Text size="xs" c="dimmed">זיכוי מהחברה של איתי קרוב בתאריך להעברה שהוצהרה, אבל בסכום אחר. לא מסומן כמאומת: צריך לברר עם איתי.</Text>
                <Table fz="sm" verticalSpacing={4}>
                  <Table.Thead><Table.Tr><Table.Th>בבנק</Table.Th><Table.Th>בדוח של המנהל</Table.Th><Table.Th>הפרש בסכום</Table.Th></Table.Tr></Table.Thead>
                  <Table.Tbody>{r.amountDiff.map((m) => (
                    <Table.Tr key={m.transfer.id}>
                      <Table.Td><BankCell l={m.line} c={statement!.currency} /></Table.Td>
                      <Table.Td><SystemCell t={m.transfer} c={statement!.currency} /></Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap' }}><Badge variant="light" color="red">{money(Math.round((m.line.amount - m.transfer.amount) * 100) / 100, statement!.currency)}</Badge></Table.Td>
                    </Table.Tr>
                  ))}</Table.Tbody>
                </Table>
              </>
            )}
            {r.systemOnly.length > 0 && (
              <>
                <Title order={5}>חסרות: הוצהרו ולא נמצאו בבנק ({r.systemOnly.length})</Title>
                <Text size="xs" c="dimmed">העברות שאיתי דיווח בתקופת הדף, ואין להן זיכוי בחשבון הזה.</Text>
                <Table fz="sm" verticalSpacing={4}><Table.Tbody>{r.systemOnly.map((t) => <Table.Tr key={t.id}><Table.Td><SystemCell t={t} c={statement!.currency} /></Table.Td></Table.Tr>)}</Table.Tbody></Table>
              </>
            )}
            {r.bankOnly.length > 0 && (
              <>
                <Title order={5}>הגיעו בלי הצהרה ({r.bankOnly.length})</Title>
                <Text size="xs" c="dimmed">זיכויים מהחברה של איתי שאין להם העברה בדוחות שלו (אולי הדוח עוד לא נקלט, או שההעברה רשומה אצל בעלים אחר).</Text>
                <Table fz="sm" verticalSpacing={4}><Table.Tbody>{r.bankOnly.map((l, i) => <Table.Tr key={`${l.ref}-${i}`}><Table.Td><BankCell l={l} c={statement!.currency} /></Table.Td></Table.Tr>)}</Table.Tbody></Table>
              </>
            )}
            {r.others.length > 0 && (
              <>
                <Title order={6} c="dimmed">זיכויים ממשלמים אחרים, לא מאיתי ({r.others.length})</Title>
                <Table fz="sm" verticalSpacing={4}><Table.Tbody>{r.others.map((l, i) => <Table.Tr key={`${l.ref}-${i}`}><Table.Td><BankCell l={l} c={statement!.currency} /></Table.Td></Table.Tr>)}</Table.Tbody></Table>
              </>
            )}
            {r.already.length > 0 && <Text size="sm" c="dimmed">{r.already.length} זיכויים מהדף כבר אימתו העברה בעבר.</Text>}
            <Text size="sm" c="dimmed">לבעלים יש {result.mine.length} העברות ב-{statement!.currency}, מהן {result.mine.filter((t) => t.verified).length} כבר מאומתות.</Text>
          </>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>סגירה</Button>
          <Button color="teal" onClick={save} loading={busy} disabled={!chosen.length || !access.canEdit('RO')}>
            {chosen.length ? `לסמן ${chosen.length} העברות כמאומתות` : 'אין מה לסמן'}{unanswered ? ` (${unanswered} עוד בלי תשובה)` : ''}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
