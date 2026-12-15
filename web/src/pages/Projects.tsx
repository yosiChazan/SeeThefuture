import { Anchor, Badge, Button, Group, Paper, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconPlus, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAccess } from '../lib/access';
import { ProjectForm } from './ProjectCard';
import { CountryBadge, CountryFilter, QueryState } from '../components/common';
import { COUNTRY_HE, currentLease, isCurrentOwnership } from '../lib/format';
import { isInactiveStatus } from '../lib/propertyStatuses';
import { useProperties } from '../lib/queries';
import { must, supabase } from '../lib/supabase';
import type { Country } from '../lib/types';
import { CityLink, ProjectLink } from '../components/EntityLinks';

interface ProjectRow {
  id: string; name: string; notes: string | null;
  city: { name_he: string; country_code: Country };
  buildings: { id: string }[];
  contact_assignments: { id: string; role: string | null; party: { id: string; display_name: string } | null }[];
}

// The projects (SPEC decision 283): a tab beside the properties. Each project with its
// city, buildings, properties (rented of active), owners, and the contacts responsible for it
// (decision 277). The property counts come from the properties list, by city and project name.
export function Projects() {
  const [params, setParams] = useSearchParams();
  const country = params.get('country') ?? 'all';
  const search = params.get('q') ?? '';
  const update = (k: string, v: string) => setParams((p) => { p.set(k, v); return p; }, { replace: true });
  const q = useQuery({
    queryKey: ['projects-list'],
    queryFn: async () => must(await supabase.from('projects')
      .select('id, name, notes, city:cities(name_he, country_code), buildings(id), contact_assignments(id, role, party:parties(id, display_name))')) as unknown as ProjectRow[],
  });
  const props = useProperties();
  const access = useAccess();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const canAdd = access.isAdmin || access.countries.some((x) => access.canEdit(x));
  const stats = useMemo(() => {
    const m = new Map<string, { active: number; rented: number; owners: Set<string> }>();
    for (const p of props.data ?? []) {
      if (!p.building.project) continue;
      const k = `${p.building.city.name_he}|${p.building.project.name}`;
      const s = m.get(k) ?? { active: 0, rented: 0, owners: new Set<string>() };
      if (!isInactiveStatus(p.status)) { s.active++; if (currentLease(p)) s.rented++; }
      for (const o of p.ownerships) if (isCurrentOwnership(o)) s.owners.add(o.party.id);
      m.set(k, s);
    }
    return m;
  }, [props.data]);
  const statOf = (r: ProjectRow) => stats.get(`${r.city.name_he}|${r.name}`);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? [])
      .filter((r) => country === 'all' || r.city.country_code === country)
      .filter((r) => !s || [r.name, r.city.name_he, r.notes, ...r.contact_assignments.map((a) => a.party?.display_name)].some((x) => x?.toLowerCase().includes(s)))
      .sort((a, b) => COUNTRY_HE[a.city.country_code].localeCompare(COUNTRY_HE[b.city.country_code], 'he')
        || a.city.name_he.localeCompare(b.city.name_he, 'he') || a.name.localeCompare(b.name, 'he', { numeric: true }));
  }, [q.data, country, search]);

  return (
    <Stack>
      {adding && <ProjectForm onClose={() => setAdding(false)} onAdded={(id) => navigate(`/projects/${id}`)} />}
      <Group justify="space-between">
        <Group>
          <CountryFilter value={country} onChange={(v) => update('country', v)} />
          <TextInput placeholder="חיפוש פרויקט, עיר או איש קשר" leftSection={<IconSearch size={16} />} value={search} onChange={(e) => update('q', e.currentTarget.value)} w={260} />
        </Group>
        {canAdd && <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>פרויקט חדש</Button>}
      </Group>
      <QueryState q={q}>{() => (
        <Paper withBorder p="sm">
          <Text size="sm" c="dimmed" mb="xs">{rows.length} פרויקטים</Text>
          <Table.ScrollContainer minWidth={900}>
            <Table striped highlightOnHover verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>פרויקט</Table.Th><Table.Th>מדינה</Table.Th><Table.Th>עיר</Table.Th><Table.Th>בניינים</Table.Th>
                  <Table.Th>נכסים</Table.Th><Table.Th>מושכרים</Table.Th><Table.Th>בעלים</Table.Th><Table.Th>מנהלים ואנשי קשר</Table.Th><Table.Th>הערות</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((r) => {
                  const s = statOf(r);
                  return (
                    <Table.Tr key={r.id}>
                      <Table.Td><ProjectLink id={r.id} project={r.name} city={r.city.name_he} country={r.city.country_code} fw={500} /></Table.Td>
                      <Table.Td><CountryBadge code={r.city.country_code} /></Table.Td>
                      <Table.Td><CityLink city={r.city.name_he} country={r.city.country_code} /></Table.Td>
                      <Table.Td>{r.buildings.length || '—'}</Table.Td>
                      <Table.Td>{s?.active ? <Anchor component={Link} to={`/properties?project=${encodeURIComponent(r.name)}`} size="sm">{s.active}</Anchor> : '—'}</Table.Td>
                      <Table.Td>{s?.active ? s.rented : '—'}</Table.Td>
                      <Table.Td>{s?.owners.size || '—'}</Table.Td>
                      <Table.Td>
                        <Group gap={4}>
                          {r.contact_assignments.filter((a) => a.party).map((a) => (
                            <Badge key={a.id} variant="light" color="gray" size="sm" component={Link} to={`/contacts/${a.party!.id}`} style={{ cursor: 'pointer' }}>
                              {a.role ? `${a.role}: ` : ''}{a.party!.display_name}
                            </Badge>
                          ))}
                          {!r.contact_assignments.some((a) => a.party) && '—'}
                        </Group>
                      </Table.Td>
                      <Table.Td style={{ minWidth: 160 }}><Text size="sm" dir="auto" lineClamp={2}>{r.notes ?? ''}</Text></Table.Td>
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
