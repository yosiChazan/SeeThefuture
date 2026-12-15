import { Alert, Anchor, Badge, Button, Group, Loader, Progress, Select, Stack, Switch, Table, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccess } from '../lib/access';
import { COUNTRY_HE, COUNTRIES } from '../lib/format';
import { useClients } from '../lib/queries';
import { documentLink } from '../lib/viewer';
import { must, supabase } from '../lib/supabase';
import { matchClient, nameFromFile, parseAnswer, QUESTION, TAX_FILE, taxIdWarning, type ClientForTax, type TaxAnswer } from '../lib/taxFromDocs';
import { TAX_ID_NAME } from '../lib/taxIds';
import type { Country } from '../lib/types';

// Tax numbers from documents already in the system (decision 288): files whose name says they are
// a tax document, in the inbox or on a client's card. The AI reads each one (function document-ai,
// a question about the document); the office checks the client, country and number, and saves.
// What the AI found is kept in this browser, so a file is not read (and paid for) twice.

interface Doc { id: string; entity_type: string; entity_id: string; country_code: Country; file_name: string | null; storage_path: string }
interface Row { client: string | null; country: Country; value: string; status: 'idle' | 'reading' | 'read' | 'failed' | 'saved'; note?: string }

const CACHE = 'tax-ai:';
const cached = (id: string): TaxAnswer | null => { try { return JSON.parse(localStorage.getItem(CACHE + id) ?? 'null'); } catch { return null; } };

export function TaxIdsFromDocs() {
  const access = useAccess();
  const qc = useQueryClient();
  const clients = useClients();
  const docs = useQuery({
    queryKey: ['tax-docs'],
    queryFn: async () => {
      const or = ['tax', 'nif', 'afm', 'αφμ', 'tin', 'cif', 'fiscal', 'ipn', 'іпн'].map((w) => `file_name.ilike.*${w}*`).join(',');
      const rows = must(await supabase.from('documents').select('id, entity_type, entity_id, country_code, file_name, storage_path')
        .in('entity_type', ['inbox', 'party']).or(or).order('file_name').limit(2000)) as Doc[];
      return rows.filter((d) => d.file_name && TAX_FILE.test(d.file_name));
    },
  });
  const forMatch: ClientForTax[] = useMemo(() => (clients.data ?? []).map((c) => ({
    id: c.id, names: [c.display_name, c.legal_name, `${c.first_name ?? ''} ${c.last_name ?? ''}`].filter((x): x is string => !!x?.trim()),
    countries: [...new Set(c.ownerships.filter((o) => o.property).map((o) => o.property!.country_code))],
  })), [clients.data]);
  const byId = useMemo(() => new Map((clients.data ?? []).map((c) => [c.id, c])), [clients.data]);

  // A row's starting point: the client from the card it is on or from the names, the AI's answer if any.
  const initial = (d: Doc): Row => {
    const a = cached(d.id);
    const country = a?.country ?? d.country_code;
    const client = d.entity_type === 'party' ? d.entity_id : matchClient([a?.holder ?? '', nameFromFile(d.file_name ?? '')], country, forMatch).id;
    return { client, country, value: a?.tax_id ?? '', status: a ? 'read' : 'idle', note: a && !a.tax_id ? 'לא נמצא מספר בקובץ' : undefined };
  };
  const [rows, setRows] = useState<Record<string, Row>>({});
  const row = (d: Doc) => rows[d.id] ?? initial(d);
  const patch = (id: string, p: Partial<Row>, d?: Doc) => setRows((r) => ({ ...r, [id]: { ...(r[id] ?? initial(d!)), ...p } }));
  const [hideDone, setHideDone] = useState(true);
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null);

  async function read(d: Doc) {
    patch(d.id, { status: 'reading' }, d);
    const { data, error } = await supabase.functions.invoke('document-ai', { body: { document_id: d.id, question: QUESTION } });
    const a = error ? null : parseAnswer(String(data?.answer ?? ''));
    if (!a) { patch(d.id, { status: 'failed', note: error?.message ?? 'תשובה לא מובנת' }, d); return; }
    localStorage.setItem(CACHE + d.id, JSON.stringify(a));
    const country = a.country ?? d.country_code;
    const cur = rows[d.id];
    const client = d.entity_type === 'party' ? d.entity_id : cur?.client ?? matchClient([a.holder ?? '', nameFromFile(d.file_name ?? '')], country, forMatch).id;
    patch(d.id, { status: 'read', value: a.tax_id ?? '', country, client, note: a.tax_id ? (a.holder ? `בקובץ: ${a.holder}` : undefined) : 'לא נמצא מספר בקובץ' }, d);
  }

  async function readAll(list: Doc[]) {
    const todo = list.filter((d) => row(d).status === 'idle' || row(d).status === 'failed');
    setRunning({ done: 0, total: todo.length });
    let next = 0;
    const worker = async () => { while (next < todo.length) { const d = todo[next++]; await read(d); setRunning((r) => r && { ...r, done: r.done + 1 }); } };
    await Promise.all([worker(), worker(), worker()]);
    setRunning(null);
  }

  async function save(d: Doc) {
    const r = row(d);
    if (!r.client || !r.value.trim()) return;
    const { error } = await supabase.from('party_tax_ids').upsert({ party_id: r.client, country_code: r.country, tax_id: r.value.replace(/\s+/g, ''), updated_at: new Date().toISOString() }, { onConflict: 'party_id,country_code' });
    if (error) { notifications.show({ color: 'red', title: 'לא נשמר', message: error.message }); return; }
    patch(d.id, { status: 'saved' }, d);
    qc.invalidateQueries({ queryKey: ['clients'] });
    qc.invalidateQueries({ queryKey: ['client', r.client] });
  }

  async function open(d: Doc) {
    await supabase.rpc('log_document_access', { doc: d.id });
    const link = await documentLink(d.storage_path, d.file_name ?? 'file');
    if (link.error) notifications.show({ color: 'red', message: link.error }); else window.open(link.url, '_blank');
  }

  if (!access.isAdmin && !access.countries.some((c) => access.canEdit(c))) return <Alert color="gray">המסך הזה למי שיכול לערוך פרטי לקוחות.</Alert>;
  if (docs.isLoading || clients.isLoading) return <Group><Loader size="sm" /><Text size="sm">מחפש קבצים…</Text></Group>;
  if (docs.error) return <Alert color="red">{(docs.error as Error).message}</Alert>;

  const all = docs.data ?? [];
  const existing = (client: string | null, country: Country) => byId.get(client ?? '')?.tax_ids?.find((t) => t.country_code === country)?.tax_id ?? null;
  const done = (d: Doc) => { const r = row(d); return r.status === 'saved' || (!!r.client && !!r.value && existing(r.client, r.country) === r.value.replace(/\s+/g, '')); };
  const shown = all.filter((d) => !hideDone || !done(d));
  const clientOptions = (clients.data ?? []).map((c) => ({ value: c.id, label: c.display_name }));

  return (
    <Stack>
      <Title order={2}>מספרי מס מהמסמכים</Title>
      <Text size="sm" c="dimmed">
        קבצים שבשמם TAX, NIF, AFM וכדומה, בתיבת המסמכים ובכרטיסי הלקוחות ({all.length}). "קריאה" שולחת את הקובץ ל-AI, שמחזיר את מספר המס ואת שם בעליו.
        בודקים את הלקוח, המדינה והמספר, ו"שמירה" רושמת אותו בכרטיס הלקוח. מה שה-AI כבר קרא נשמר בדפדפן הזה ולא נקרא שוב.
      </Text>
      <Group>
        <Button loading={!!running} onClick={() => readAll(shown)} disabled={!shown.some((d) => ['idle', 'failed'].includes(row(d).status))}>
          קריאת כל הקבצים שעוד לא נקראו ({shown.filter((d) => ['idle', 'failed'].includes(row(d).status)).length})
        </Button>
        <Switch label="להסתיר מה שכבר רשום" checked={hideDone} onChange={(e) => setHideDone(e.currentTarget.checked)} />
      </Group>
      {running && <Progress value={(running.done / Math.max(1, running.total)) * 100} animated />}
      <Table striped highlightOnHover>
        <Table.Thead>
          <Table.Tr><Table.Th>קובץ</Table.Th><Table.Th>לקוח</Table.Th><Table.Th>מדינה</Table.Th><Table.Th>מספר מס</Table.Th><Table.Th /></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {shown.map((d) => {
            const r = row(d);
            const had = existing(r.client, r.country);
            const warn = taxIdWarning(r.country, r.value);
            return (
              <Table.Tr key={d.id}>
                <Table.Td maw={260}>
                  <Anchor size="sm" onClick={() => open(d)} style={{ wordBreak: 'break-all' }}>{d.file_name}</Anchor>
                  <Text size="xs" c="dimmed">{d.entity_type === 'inbox' ? `תיבת המסמכים, ${COUNTRY_HE[d.country_code]}` : 'בכרטיס הלקוח'}</Text>
                </Table.Td>
                <Table.Td miw={200}>
                  <Select searchable size="xs" placeholder="לבחור לקוח" data={clientOptions} value={r.client} onChange={(x) => patch(d.id, { client: x, status: r.status === 'saved' ? 'read' : r.status }, d)} />
                  {r.client && <Anchor component={Link} to={`/clients/${r.client}`} size="xs" target="_blank">לכרטיס</Anchor>}
                  {r.note && <Text size="xs" c="dimmed">{r.note}</Text>}
                </Table.Td>
                <Table.Td w={150}>
                  <Select size="xs" allowDeselect={false} value={r.country} data={COUNTRIES.map((c) => ({ value: c, label: `${COUNTRY_HE[c]} (${TAX_ID_NAME[c]})` }))}
                    onChange={(x) => x && patch(d.id, { country: x as Country }, d)} />
                </Table.Td>
                <Table.Td w={190}>
                  <TextInput size="xs" dir="ltr" value={r.value} onChange={(e) => patch(d.id, { value: e.currentTarget.value }, d)} error={warn ?? undefined} />
                  {had && had !== r.value.replace(/\s+/g, '') && <Badge size="xs" color="orange" variant="light" mt={2}>רשום היום: {had}</Badge>}
                </Table.Td>
                <Table.Td>
                  <Group gap={4} wrap="nowrap">
                    <Button size="compact-xs" variant="light" loading={r.status === 'reading'} onClick={() => read(d)}>{r.status === 'idle' ? 'קריאה' : 'קריאה שוב'}</Button>
                    {r.status === 'saved' ? <Badge color="teal">נשמר</Badge>
                      : <Button size="compact-xs" disabled={!r.client || !r.value.trim()} onClick={() => save(d)}>{had ? 'החלפה' : 'שמירה'}</Button>}
                  </Group>
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
      {!shown.length && <Text c="dimmed">אין קבצים להצגה.</Text>}
    </Stack>
  );
}
