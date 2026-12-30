import { Button, Group, Paper, Select, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconPlus, IconSearch } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { PropertyForm } from '../components/PropertyForm';
import { useAccess } from '../lib/access';
import { Link, useSearchParams } from 'react-router-dom';
import { CountryBadge, CountryFilter, QueryState, SortHeader, StatusBadge } from '../components/common';
import { buildingLabel, COUNTRY_HE, currentLease, currentManager, money, owners, projectOf, statusLabel, statusOptions, roomsLabel } from '../lib/format';
import type { Property } from '../lib/types';
import { useProperties } from '../lib/queries';
import { ExportButtons } from '../components/ExportButtons';
import { PropertyAnchor } from '../components/PropertyAnchor';
import { CityLink, OwnerLinks, PartyLink, ProjectLink } from '../components/EntityLinks';

// Sorting by a column (like the clients list, SPEC decision 73): a click sorts A–Z / 1–∞,
// a second click reverses. Empty values stay at the bottom either way. Rent is sorted by
// currency and then by amount: amounts in different currencies are never compared.
type SortKey = 'country' | 'city' | 'project' | 'building' | 'unit' | 'rooms' | 'owners' | 'manager' | 'status' | 'rent';
const SORT_KEYS: SortKey[] = ['country', 'city', 'project', 'building', 'unit', 'rooms', 'owners', 'manager', 'status', 'rent'];
const COLUMNS: [SortKey, string][] = [['country', 'מדינה'], ['city', 'עיר'], ['project', 'פרויקט'], ['building', 'בניין'], ['unit', 'דירה'], ['rooms', 'חדרים'], ['owners', 'בעלים'], ['manager', 'מנהל נכס'], ['status', 'סטטוס'], ['rent', 'שכירות נוכחית']];
const he = (a: string, b: string) => a.localeCompare(b, 'he', { numeric: true });
const natural = (a: Property, b: Property) => he(COUNTRY_HE[a.country_code], COUNTRY_HE[b.country_code])
  || he(buildingLabel(a.building), buildingLabel(b.building)) || he(a.unit_no, b.unit_no);
const SORT_VALUE: Record<SortKey, (p: Property) => string | [string, number] | null> = {
  country: (p) => COUNTRY_HE[p.country_code],
  city: (p) => p.building.city.name_he || null,
  project: (p) => projectOf(p),
  manager: (p) => currentManager(p)?.display_name ?? null,
  building: (p) => buildingLabel(p.building) || null,
  unit: (p) => p.unit_no || null,
  rooms: (p) => (p.rooms ? ['', p.rooms === 'studio' ? 0 : Number(p.rooms)] : null),
  owners: (p) => owners(p) || null,
  status: (p) => statusLabel(p.status),
  rent: (p) => { const l = currentLease(p); return l && l.rent_amount !== null ? [l.rent_currency ?? '', Number(l.rent_amount)] : null; },
};
function by(key: SortKey, desc: boolean, a: Property, b: Property) {
  const x = SORT_VALUE[key](a), y = SORT_VALUE[key](b);
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  const d = Array.isArray(x) && Array.isArray(y) ? he(x[0], y[0]) || x[1] - y[1] : he(String(x), String(y));
  return desc ? -d : d;
}
// Rows equal by this sort keep the sort before it (decision 157), then the natural order.
function compare(key: SortKey, desc: boolean, then: SortKey | null, thenDesc: boolean) {
  return (a: Property, b: Property) => by(key, desc, a, b) || (then ? by(then, thenDesc, a, b) : 0) || natural(a, b);
}

export function Properties() {
  const [params, setParams] = useSearchParams();
  const country = params.get('country') ?? 'all';
  // Rooms are kept in Georgia only (decision 249): the column shows when the list is Georgia's.
  const georgia = country === 'GE';
  const status = params.get('status');
  const city = params.get('city');
  const project = params.get('project');   // decision 211; '-' for none
  const manager = params.get('manager');
  const search = params.get('q') ?? '';
  const sort = (SORT_KEYS.includes(params.get('sort') as SortKey) ? params.get('sort') : 'country') as SortKey;
  const desc = params.get('dir') === 'desc';
  const then = (SORT_KEYS.includes(params.get('then') as SortKey) ? params.get('then') : null) as SortKey | null;
  const thenDesc = params.get('thenDir') === 'desc';
  const q = useProperties();
  const access = useAccess();
  const [adding, setAdding] = useState(false);
  // One call per change: two setParams calls in a row each start from the same URL,
  // so the second undid the first (choosing a country and clearing the city).
  const update = (changes: Record<string, string | null>) => setParams((prev) => {
    const p = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(changes)) if (v) p.set(k, v); else p.delete(k);
    return p;
  }, { replace: true });

  const cities = useMemo(() => [...new Set((q.data ?? []).filter((p) => country === 'all' || p.country_code === country)
    .map((p) => p.building.city.name_he))].sort(), [q.data, country]);

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? [])
      .filter((p) => country === 'all' || p.country_code === country)
      .filter((p) => !status || p.status === status)
      .filter((p) => !city || p.building.city.name_he === city)
      .filter((p) => !project || (project === '-' ? !projectOf(p) : projectOf(p) === project))
      .filter((p) => !manager || (manager === '-' ? !currentManager(p) : currentManager(p)?.id === manager))
      .filter((p) => !s || [p.building.name, p.building.name_he, p.building.address, p.unit_no, owners(p), p.building.project?.name, p.building.project?.name_he].some((x) => x?.toLowerCase().includes(s)))
      .sort(compare(sort, desc, then, thenDesc));
  }, [q.data, country, status, city, project, manager, search, sort, desc, then, thenDesc]);
  const inCountry = (q.data ?? []).filter((p) => (country === 'all' || p.country_code === country) && (!city || p.building.city.name_he === city));
  const projects = [...new Set(inCountry.map(projectOf).filter((x): x is string => !!x))].sort((a, b) => he(a, b));
  const managers = [...new Map(inCountry.map(currentManager).filter((x): x is { id: string; display_name: string } => !!x).map((m) => [m.id, m.display_name]))].sort((a, b) => he(a[1], b[1]));
  const onSort = (k: SortKey) => update(k === sort ? { sort: k, dir: desc ? 'asc' : 'desc' } : { sort: k, dir: 'asc', then: sort, thenDir: desc ? 'desc' : 'asc' });

  return (
    <Stack>
      <Group justify="flex-end">
        {access.countries.some((c) => access.canEdit(c)) && (
          <Group gap="xs">
            <Button variant="default" component={Link} to="/documents-zip">ייבוא מסמכים מ-ZIP</Button>
            <Button variant="default" component={Link} to="/doc-inbox">תיבת מסמכים</Button>
            <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>נכס חדש</Button>
          </Group>
        )}
      </Group>
      {adding && <PropertyForm onClose={() => setAdding(false)} />}
      <Group>
        <CountryFilter value={country} onChange={(v) => update({ country: v, city: null, project: null, manager: null })} />
        <Select placeholder="עיר" data={cities} value={city} onChange={(v) => update({ city: v, project: null })} clearable w={150} />
        <Select placeholder="פרויקט" data={[...projects, { value: '-', label: 'בלי פרויקט' }]} value={project} onChange={(v) => update({ project: v })} clearable searchable w={170} />
        <Select placeholder="מנהל נכס" data={[...managers.map(([value, label]) => ({ value, label })), { value: '-', label: 'בלי מנהל' }]} value={manager} onChange={(v) => update({ manager: v })} clearable searchable w={170} />
        <Select placeholder="סטטוס" data={statusOptions()} value={status} onChange={(v) => update({ status: v })} clearable w={170} />
        <TextInput placeholder="חיפוש בניין, דירה או בעלים" leftSection={<IconSearch size={16} />} value={search} onChange={(e) => update({ q: e.currentTarget.value })} w={260} />
      </Group>
      <QueryState q={q}>{() => (
        <Paper withBorder p="sm">
          <Group justify="space-between" mb="xs">
            <Text size="sm" c="dimmed">{rows.length} נכסים</Text>
            {/* The list as filtered and sorted (decision 215). */}
            <ExportButtons title="נכסים" subtitle={[country !== 'all' ? COUNTRY_HE[country as keyof typeof COUNTRY_HE] : 'כל המדינות', city, project && (project === '-' ? 'בלי פרויקט' : project),
                manager && (manager === '-' ? 'בלי מנהל' : managers.find(([id]) => id === manager)?.[1]), status && statusLabel(status), search.trim() && `חיפוש: ${search.trim()}`].filter(Boolean).join(' · ')}
              headers={['מדינה', 'עיר', 'פרויקט', 'בניין', 'דירה', ...(georgia ? ['חדרים'] : []), 'בעלים', 'מנהל נכס', 'סטטוס', 'שכירות נוכחית']}
              rows={() => rows.map((p) => { const l = currentLease(p); return [COUNTRY_HE[p.country_code], p.building.city.name_he, projectOf(p) ?? '', buildingLabel(p.building), p.unit_no, ...(georgia ? [roomsLabel(p.rooms) ?? ''] : []),
                owners(p), currentManager(p)?.display_name ?? '', statusLabel(p.status), l ? money(l.rent_amount, l.rent_currency) : '']; })} />
          </Group>
          <Table.ScrollContainer minWidth={1000}>
            <Table striped highlightOnHover verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  {COLUMNS.filter(([k]) => georgia || k !== 'rooms').map(([k, label]) => <SortHeader key={k} label={label} k={k} sort={sort} desc={desc} onSort={onSort} />)}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((p) => {
                  const l = currentLease(p);
                  return (
                    <Table.Tr key={p.id}>
                      <Table.Td><CountryBadge code={p.country_code} /></Table.Td>
                      <Table.Td><CityLink city={p.building.city.name_he} country={p.country_code} /></Table.Td>
                      <Table.Td><ProjectLink id={p.building.project?.id} project={projectOf(p)} city={p.building.city.name_he} country={p.country_code} /></Table.Td>
                      <Table.Td>{buildingLabel(p.building)}</Table.Td>
                      <Table.Td><PropertyAnchor id={p.id} fw={500}>{p.unit_no}</PropertyAnchor>{p.red_dot && <Text span c="red" ms={6} title="נקודה אדומה">●</Text>}</Table.Td>
                      {georgia && <Table.Td c={p.rooms ? undefined : 'dimmed'}>{roomsLabel(p.rooms) ?? '—'}</Table.Td>}
                      <Table.Td><Text size="sm" lineClamp={2}><OwnerLinks ownerships={p.ownerships} /></Text></Table.Td>
                      <Table.Td><PartyLink party={currentManager(p)} contact /></Table.Td>
                      <Table.Td><StatusBadge status={p.status} /></Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>{l ? money(l.rent_amount, l.rent_currency) : '—'}</Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Paper>
      )}</QueryState>
    </Stack>
  );
}
