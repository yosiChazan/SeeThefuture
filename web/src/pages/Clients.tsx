import { Anchor, Badge, Button, Group, Paper, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { IconPlus, IconSearch } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { ClientForm } from '../components/ClientForm';
import { useAccess } from '../lib/access';
import { Link, useSearchParams } from 'react-router-dom';
import { CountryBadge, CountryFilter, QueryState, SortHeader } from '../components/common';
import { idNumberOf, isFormerClient, relationText, useClients, usePartyLinks, type ClientRow } from '../lib/queries';
import { COUNTRY_HE } from '../lib/format';
import type { Country } from '../lib/types';
import { Phones } from '../components/Phone';
import { ExportButtons } from '../components/ExportButtons';
import { PartyLink } from '../components/EntityLinks';

// Countries come from the client's properties; parties themselves span countries.
const countriesOf = (c: ClientRow) => [...new Set(c.ownerships.map((o) => o.property?.country_code).filter((x): x is Country => !!x))];
const propertyCount = (c: ClientRow) => new Set(c.ownerships.filter((o) => !o.valid_to && o.property).map((o) => o.property!.id)).size;

// Sorting by a column (SPEC decision 73): a click sorts by it, a second click reverses.
// Empty values stay at the bottom either way. Kept in the address, like the filters.
type SortKey = 'first' | 'last' | 'id' | 'countries' | 'properties' | 'address';
const he = (a: string, b: string) => a.localeCompare(b, 'he', { numeric: true });
const byName = (a: ClientRow, b: ClientRow) => he(a.last_name ?? a.display_name, b.last_name ?? b.display_name) || he(a.first_name ?? '', b.first_name ?? '');
const SORT_VALUE: Record<SortKey, (c: ClientRow) => string | number | null> = {
  first: (c) => c.first_name || (c.last_name ? null : c.display_name),
  last: (c) => c.last_name || c.display_name,
  id: (c) => idNumberOf(c),
  countries: (c) => countriesOf(c).map((x) => COUNTRY_HE[x]).sort(he).join(', ') || null,
  properties: (c) => propertyCount(c) || null,
  address: (c) => c.address?.trim() || null,
};
function by(key: SortKey, desc: boolean, a: ClientRow, b: ClientRow) {
  const x = SORT_VALUE[key](a), y = SORT_VALUE[key](b);
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  const d = typeof x === 'number' && typeof y === 'number' ? x - y : he(String(x), String(y));
  return desc ? -d : d;
}
// Rows equal by this sort keep the sort before it (decision 157), then the name.
function compare(key: SortKey, desc: boolean, then: SortKey | null, thenDesc: boolean) {
  return (a: ClientRow, b: ClientRow) => by(key, desc, a, b) || (then ? by(then, thenDesc, a, b) : 0) || byName(a, b);
}

export function Clients() {
  const [params, setParams] = useSearchParams();
  const country = params.get('country') ?? 'all';
  const search = params.get('q') ?? '';
  const q = useClients();
  const links = usePartyLinks();
  const access = useAccess();
  const canAdd = access.isAdmin || access.countries.some((x) => access.canEdit(x));
  const [adding, setAdding] = useState(false);
  const [hideFormer, setHideFormer] = useState(false);
  const update = (k: string, v: string) => setParams((p) => { p.set(k, v); return p; }, { replace: true });
  const sort = (['first', 'last', 'id', 'countries', 'properties', 'address'].includes(params.get('sort') ?? '') ? params.get('sort') : 'last') as SortKey;
  const desc = params.get('dir') === 'desc';
  const then = (['first', 'last', 'id', 'countries', 'properties', 'address'].includes(params.get('then') ?? '') ? params.get('then') : null) as SortKey | null;
  const thenDesc = params.get('thenDir') === 'desc';
  const onSort = (k: SortKey) => setParams((p) => {
    if (k !== sort) { p.set('then', sort); p.set('thenDir', desc ? 'desc' : 'asc'); }
    p.set('sort', k); p.set('dir', k === sort && !desc ? 'desc' : 'asc'); return p;
  }, { replace: true });

  // A partner is listed under the main client, not on its own row (SPEC decision 77).
  const membersOf = useMemo(() => {
    const m = new Map<string, { id: string; name: string; relation: string }[]>();
    for (const l of links.data ?? []) m.set(l.main_party_id, [...(m.get(l.main_party_id) ?? []), { id: l.member_party_id, name: l.member.display_name, relation: relationText(l) }]);
    return m;
  }, [links.data]);
  const isMember = useMemo(() => new Set((links.data ?? []).map((l) => l.member_party_id)), [links.data]);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? [])
      .filter((c) => !isMember.has(c.id))
      .filter((c) => !hideFormer || !isFormerClient(c))
      .filter((c) => country === 'all' || countriesOf(c).includes(country as Country))
      .filter((c) => !s || [c.display_name, c.first_name, c.last_name, c.email, c.phone, c.address, idNumberOf(c), ...(membersOf.get(c.id) ?? []).map((m) => m.name)].some((x) => x?.toLowerCase().includes(s))
        || (/^\d{3,}$/.test(s) && (idNumberOf(c) ?? '').replace(/^0+/, '').includes(s.replace(/^0+/, ''))))
      // Default: by family name; a name not split yet sorts by its full name (SPEC decision 72).
      .sort(compare(sort, desc, then, thenDesc));
  }, [q.data, country, search, sort, desc, then, thenDesc, isMember, membersOf, hideFormer]);
  const formerCount = (q.data ?? []).filter((c) => !isMember.has(c.id) && isFormerClient(c)).length;

  return (
    <Stack>
      {adding && <ClientForm opened onClose={() => setAdding(false)} />}
      <Group justify="space-between">
        <Group>
          <CountryFilter value={country} onChange={(v) => update('country', v)} />
          <TextInput placeholder="חיפוש שם, ת.ז., מייל או טלפון" leftSection={<IconSearch size={16} />} value={search} onChange={(e) => update('q', e.currentTarget.value)} w={260} />
          {formerCount > 0 && <Switch size="sm" label={`הסתרת לקוחות לשעבר (${formerCount})`} checked={hideFormer} onChange={(e) => setHideFormer(e.currentTarget.checked)} />}
        </Group>
        {canAdd && <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>לקוח חדש</Button>}
      </Group>
      <QueryState q={q}>{() => (
        <Paper withBorder p="sm">
          <Group justify="space-between" mb="xs">
            <Text size="sm" c="dimmed">{rows.length} לקוחות</Text>
            {/* The list as filtered and sorted (decision 215). */}
            <ExportButtons title="לקוחות" subtitle={[country !== 'all' ? COUNTRY_HE[country as Country] : 'כל המדינות', search.trim() && `חיפוש: ${search.trim()}`].filter(Boolean).join(' · ')}
              headers={['שם פרטי', 'שם משפחה', 'ת.ז.', 'מדינות', 'נכסים', 'טלפון', 'מייל', 'כתובת', 'שותפים']}
              rows={() => rows.map((c) => [c.first_name ?? (c.last_name ? '' : c.display_name), c.last_name ?? '', idNumberOf(c) ?? '', countriesOf(c).map((x) => COUNTRY_HE[x]).join(', '),
                propertyCount(c) || '', [c.phone, ...(c.extra_phones ?? []).map((x) => x.phone)].filter(Boolean).join(', '), c.email ?? '', c.address ?? '',
                (membersOf.get(c.id) ?? []).map((m) => `${m.relation}: ${m.name}`).join(', ')])} />
          </Group>
          <Table.ScrollContainer minWidth={1100}>
            <Table striped highlightOnHover verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  {([['שם פרטי', 'first'], ['שם משפחה', 'last'], ['ת.ז.', 'id'], ['מדינות', 'countries'], ['נכסים', 'properties']] as const).map(([label, k]) => (
                    <SortHeader key={k} label={label} k={k} sort={sort} desc={desc} onSort={onSort} />
                  ))}
                  <Table.Th>טלפון</Table.Th><Table.Th>מייל</Table.Th>
                  <SortHeader label="כתובת" k="address" sort={sort} desc={desc} onSort={onSort} />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.flatMap((c) => [
                  // A former client (decision 272): grey, with a mark.
                  <Table.Tr key={c.id} style={isFormerClient(c) ? { opacity: 0.55 } : undefined}>
                    {c.first_name || c.last_name ? (
                      <>
                        <Table.Td><Anchor component={Link} to={`/clients/${c.id}`} fw={500} size="sm">{c.first_name || '—'}</Anchor></Table.Td>
                        <Table.Td><Anchor component={Link} to={`/clients/${c.id}`} fw={500} size="sm">{c.last_name || '—'}</Anchor></Table.Td>
                      </>
                    ) : (
                      <Table.Td colSpan={2}><Anchor component={Link} to={`/clients/${c.id}`} fw={500} size="sm">{c.display_name}</Anchor></Table.Td>
                    )}
                    <Table.Td dir="ltr" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{idNumberOf(c) ?? '—'}</Table.Td>
                    <Table.Td><Group gap={4}>{countriesOf(c).map((x) => <CountryBadge key={x} code={x} />)}</Group></Table.Td>
                    <Table.Td>{isFormerClient(c) ? <Badge size="xs" color="gray" variant="filled">לקוח לשעבר</Badge> : propertyCount(c) || '—'}</Table.Td>
                    <Table.Td><Phones phone={c.phone} label={c.phone_label} extra={c.extra_phones} compact /></Table.Td>
                    <Table.Td dir="ltr" style={{ textAlign: 'right' }}>{c.email ?? '—'}</Table.Td>
                    <Table.Td style={{ minWidth: 180 }}><Text size="sm" dir="auto">{c.address ?? '—'}</Text></Table.Td>
                  </Table.Tr>,
                  ...(membersOf.get(c.id) ?? []).map((m) => (
                    <Table.Tr key={`${c.id}-${m.name}`}>
                      <Table.Td colSpan={8} pt={0}><Text size="xs" c="dimmed">↳ {m.relation}: <PartyLink party={{ id: m.id, display_name: m.name }} size="xs" /></Text></Table.Td>
                    </Table.Tr>
                  ))])}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Paper>
      )}</QueryState>
    </Stack>
  );
}
