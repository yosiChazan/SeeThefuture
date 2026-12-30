import { ActionIcon, Anchor, Badge, Breadcrumbs, Button, Group, Modal, Paper, Select, SimpleGrid, Stack, Table, Tabs, Text, Textarea, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { CountryBadge, QueryState, StatusBadge } from '../components/common';
import { EntityDocuments, type DocType } from '../components/EntityDocuments';
import { PropertyAnchor } from '../components/PropertyAnchor';
import { useAccess } from '../lib/access';
import { COUNTRY_HE, currentLease, currentManager, money, owners } from '../lib/format';
import { isInactiveStatus } from '../lib/propertyStatuses';
import { useProperties } from '../lib/queries';
import { must, supabase } from '../lib/supabase';
import type { Country } from '../lib/types';

// A project is a record of its own, like a client (SPEC decision 284): its apartments (every
// property in its buildings), its managers (contacts assigned to the project, decision 277) and
// its documents.

export const PROJECT_DOC_TYPES: DocType[] = [
  { value: 'project_contract', label: 'חוזה / הסכם' }, { value: 'project_permit', label: 'היתר / רישוי' },
  { value: 'project_plan', label: 'תוכנית / שרטוט' }, { value: 'project_report', label: 'דוח / פרוטוקול' },
  { value: 'project_other', label: 'מסמך אחר' },
];

export interface ProjectDetail {
  id: string; name: string; notes: string | null; city_id: string;
  city: { name_he: string; country_code: Country };
  buildings: { id: string; name: string; address: string | null }[];
}
interface ProjectManager { id: string; role: string | null; party: { id: string; display_name: string; phone: string | null; email: string | null } | null }

function useProject(id: string) {
  return useQuery({
    queryKey: ['project', id],
    queryFn: async () => must(await supabase.from('projects')
      .select('id, name, notes, city_id, city:cities(name_he, country_code), buildings(id, name, name_he, address)').eq('id', id).single()) as unknown as ProjectDetail,
  });
}

const he = (a: string, b: string) => a.localeCompare(b, 'he', { numeric: true });

export function ProjectCard() {
  const { id } = useParams();
  const q = useProject(id!);
  const access = useAccess();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'apartments';
  const setTab = (t: string) => setParams((p) => { p.set('tab', t); return p; }, { replace: true });
  const [editing, setEditing] = useState(false);
  return (
    <QueryState q={q}>{(p) => {
      const country = p.city.country_code;
      const canEdit = access.canEdit(country);
      return (
        <Stack>
          <Breadcrumbs>
            <Anchor component={Link} to="/projects" size="sm">פרויקטים</Anchor>
            <Text size="sm">{p.name}</Text>
          </Breadcrumbs>
          <Group justify="space-between">
            <Group gap="xs">
              <Title order={2} dir="auto">{p.name}</Title>
              <CountryBadge code={country} />
              <Badge variant="light" color="gray">{p.city.name_he}</Badge>
            </Group>
            {canEdit && <Button variant="subtle" leftSection={<IconPencil size={16} />} onClick={() => setEditing(true)}>עריכה</Button>}
          </Group>
          {p.notes && <Text size="sm" dir="auto" style={{ whiteSpace: 'pre-wrap' }}>{p.notes}</Text>}
          {editing && <ProjectForm project={p} onClose={() => setEditing(false)} />}
          <Tabs value={tab} onChange={(v) => setTab(v ?? 'apartments')} keepMounted={false}>
            <Tabs.List mb="md">
              <Tabs.Tab value="apartments">דירות</Tabs.Tab>
              <Tabs.Tab value="managers">מנהלים</Tabs.Tab>
              <Tabs.Tab value="documents">מסמכים</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="apartments"><ProjectApartments project={p} /></Tabs.Panel>
            <Tabs.Panel value="managers"><ProjectManagers project={p} canEdit={canEdit} /></Tabs.Panel>
            <Tabs.Panel value="documents">
              <EntityDocuments entityType="project" entityId={p.id} country={country} types={PROJECT_DOC_TYPES} title="מסמכי הפרויקט" />
            </Tabs.Panel>
          </Tabs>
        </Stack>
      );
    }}</QueryState>
  );
}

function ProjectApartments({ project }: { project: ProjectDetail }) {
  const props = useProperties();
  const rows = useMemo(() => {
    const ids = new Set(project.buildings.map((b) => b.id));
    return (props.data ?? []).filter((x) => ids.has(x.building.id))
      .sort((a, b) => he(a.building.name, b.building.name) || he(a.unit_no, b.unit_no));
  }, [props.data, project.buildings]);
  const active = rows.filter((r) => !isInactiveStatus(r.status));
  const rented = active.filter((r) => currentLease(r)).length;
  return (
    <QueryState q={props}>{() => (
      <Stack>
        <SimpleGrid cols={{ base: 2, sm: 4 }}>
          <Stat label="בניינים" value={project.buildings.length} />
          <Stat label="דירות פעילות" value={active.length} />
          <Stat label="מושכרות" value={rented} />
          <Stat label="לא פעילות (נמכרו וכו')" value={rows.length - active.length} />
        </SimpleGrid>
        <Paper withBorder p="sm">
          {rows.length === 0 ? <Text size="sm" c="dimmed">אין עדיין דירות בבניינים של הפרויקט.</Text> : (
            <Table.ScrollContainer minWidth={800}>
              <Table striped highlightOnHover verticalSpacing="xs">
                <Table.Thead><Table.Tr>
                  <Table.Th>בניין</Table.Th><Table.Th>דירה</Table.Th><Table.Th>בעלים</Table.Th><Table.Th>מנהל נכס</Table.Th><Table.Th>סטטוס</Table.Th><Table.Th>שכירות נוכחית</Table.Th>
                </Table.Tr></Table.Thead>
                <Table.Tbody>
                  {rows.map((r) => {
                    const lease = currentLease(r);
                    const manager = currentManager(r);
                    return (
                      <Table.Tr key={r.id} style={isInactiveStatus(r.status) ? { opacity: 0.55 } : undefined}>
                        <Table.Td dir="auto">{r.building.name}</Table.Td>
                        <Table.Td><PropertyAnchor id={r.id} size="sm" fw={500}>{r.unit_no}</PropertyAnchor></Table.Td>
                        <Table.Td><Text size="sm">{owners(r) || '—'}</Text></Table.Td>
                        <Table.Td>{manager ? <Anchor component={Link} to={`/contacts/${manager.id}`} size="sm">{manager.display_name}</Anchor> : '—'}</Table.Td>
                        <Table.Td><StatusBadge status={r.status} /></Table.Td>
                        <Table.Td>{lease ? money(lease.rent_amount, lease.rent_currency) : '—'}</Table.Td>
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </Paper>
      </Stack>
    )}</QueryState>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return <Paper withBorder p="sm"><Text size="xs" c="dimmed">{label}</Text><Text fw={700} size="lg">{value}</Text></Paper>;
}

// The project's managers: people assigned to the whole project (contact_assignments with
// project_id, decision 277), each with a role in words. Below them, the property managers of
// its apartments, as they are on each apartment.
function ProjectManagers({ project, canEdit }: { project: ProjectDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = ['project-managers', project.id];
  const q = useQuery({
    queryKey: key,
    queryFn: async () => must(await supabase.from('contact_assignments').select('id, role, party:parties(id, display_name, phone, email)')
      .eq('project_id', project.id)) as unknown as ProjectManager[],
  });
  const props = useProperties();
  const [adding, setAdding] = useState<ProjectManager | 'new' | null>(null);
  const propertyManagers = useMemo(() => {
    const ids = new Set(project.buildings.map((b) => b.id));
    const m = new Map<string, { name: string; count: number }>();
    for (const p of props.data ?? []) {
      if (!ids.has(p.building.id) || isInactiveStatus(p.status)) continue;
      const mg = currentManager(p);
      if (mg) m.set(mg.id, { name: mg.display_name, count: (m.get(mg.id)?.count ?? 0) + 1 });
    }
    return [...m.entries()].sort((a, b) => b[1].count - a[1].count);
  }, [props.data, project.buildings]);

  async function remove(a: ProjectManager) {
    const { error } = await supabase.from('contact_assignments').delete().eq('id', a.id);
    if (error) notifications.show({ color: 'red', message: error.message });
    await qc.invalidateQueries({ queryKey: key });
  }

  return (
    <Stack>
      <Paper withBorder p="sm">
        <Group justify="space-between" mb="xs">
          <Title order={4}>מנהלי הפרויקט</Title>
          {canEdit && <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setAdding('new')}>הוספת מנהל</Button>}
        </Group>
        <QueryState q={q}>{(rows) => rows.length === 0 ? <Text size="sm" c="dimmed">עדיין לא הוגדר מנהל לפרויקט.</Text> : (
          <Table verticalSpacing="xs">
            <Table.Thead><Table.Tr><Table.Th>שם</Table.Th><Table.Th>תפקיד</Table.Th><Table.Th>טלפון</Table.Th><Table.Th>מייל</Table.Th>{canEdit && <Table.Th />}</Table.Tr></Table.Thead>
            <Table.Tbody>
              {rows.filter((a) => a.party).map((a) => (
                <Table.Tr key={a.id}>
                  <Table.Td><Anchor component={Link} to={`/contacts/${a.party!.id}`} size="sm" fw={500}>{a.party!.display_name}</Anchor></Table.Td>
                  <Table.Td>{a.role ?? '—'}</Table.Td>
                  <Table.Td dir="ltr" style={{ textAlign: 'right' }}>{a.party!.phone ?? '—'}</Table.Td>
                  <Table.Td dir="ltr" style={{ textAlign: 'right' }}>{a.party!.email ?? '—'}</Table.Td>
                  {canEdit && (
                    <Table.Td>
                      <Group gap={4} wrap="nowrap">
                        <ActionIcon variant="subtle" size="sm" aria-label="עריכה" onClick={() => setAdding(a)}><IconPencil size={14} /></ActionIcon>
                        <ActionIcon variant="subtle" color="red" size="sm" aria-label="הסרה" onClick={() => remove(a)}><IconTrash size={14} /></ActionIcon>
                      </Group>
                    </Table.Td>
                  )}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}</QueryState>
      </Paper>
      {propertyManagers.length > 0 && (
        <Paper withBorder p="sm">
          <Title order={5} mb={4}>מנהלי הנכסים של הדירות</Title>
          <Text size="xs" c="dimmed" mb="xs">כפי שהם רשומים בכל דירה (משנים בכרטיס הנכס).</Text>
          <Group gap={6}>
            {propertyManagers.map(([pid, m]) => (
              <Badge key={pid} variant="light" color="gray" component={Link} to={`/contacts/${pid}`} style={{ cursor: 'pointer' }}>{m.name} · {m.count} דירות</Badge>
            ))}
          </Group>
        </Paper>
      )}
      {adding && <ManagerForm projectId={project.id} current={adding === 'new' ? null : adding} onClose={() => setAdding(null)} />}
    </Stack>
  );
}

function ManagerForm({ projectId, current, onClose }: { projectId: string; current: ProjectManager | null; onClose: () => void }) {
  const qc = useQueryClient();
  const parties = useQuery({
    queryKey: ['parties-pick'],
    queryFn: async () => must(await supabase.from('parties').select('id, display_name').order('display_name')) as { id: string; display_name: string }[],
  });
  const [party, setParty] = useState<string | null>(current?.party?.id ?? null);
  const [role, setRole] = useState(current ? (current.role ?? '') : 'מנהל פרויקט');
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!party) return;
    setBusy(true);
    const row = { party_id: party, role: role.trim() || null };
    const { error } = current ? await supabase.from('contact_assignments').update(row).eq('id', current.id)
      : await supabase.from('contact_assignments').insert({ ...row, project_id: projectId });
    setBusy(false);
    if (error) { notifications.show({ color: 'red', message: error.message }); return; }
    await qc.invalidateQueries({ queryKey: ['project-managers', projectId] });
    await qc.invalidateQueries({ queryKey: ['projects-list'] });
    onClose();
  }
  return (
    <Modal opened onClose={onClose} title={current ? 'עריכת מנהל' : 'הוספת מנהל לפרויקט'}>
      <Stack>
        <Select label="איש קשר" searchable required data={(parties.data ?? []).map((x) => ({ value: x.id, label: x.display_name }))}
          value={party} onChange={setParty} nothingFoundMessage="לא נמצא. מוסיפים קודם איש קשר במסך אנשי הקשר" />
        <TextInput label="תפקיד" placeholder='למשל: מנהל פרויקט, נציג היזם, עו"ד' value={role} onChange={(e) => setRole(e.currentTarget.value)} />
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button><Button onClick={save} loading={busy} disabled={!party}>שמירה</Button></Group>
      </Stack>
    </Modal>
  );
}

// A new project, or the name, city and notes of an existing one.
export function ProjectForm({ project, onClose, onAdded }: { project?: ProjectDetail; onClose: () => void; onAdded?: (id: string) => void }) {
  const qc = useQueryClient();
  const access = useAccess();
  const cities = useQuery({
    queryKey: ['cities'],
    queryFn: async () => must(await supabase.from('cities').select('id, country_code, name_he').order('name_he')) as { id: string; country_code: Country; name_he: string }[],
  });
  const [name, setName] = useState(project?.name ?? '');
  const [city, setCity] = useState<string | null>(project?.city_id ?? null);
  const [notes, setNotes] = useState(project?.notes ?? '');
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!name.trim() || !city) return;
    setBusy(true);
    const row = { name: name.trim(), city_id: city, notes: notes.trim() || null };
    const res = project ? await supabase.from('projects').update(row).eq('id', project.id).select('id').single()
      : await supabase.from('projects').insert(row).select('id').single();
    setBusy(false);
    if (res.error) {
      notifications.show({ color: 'red', message: res.error.code === '23505' ? 'כבר יש פרויקט בשם הזה בעיר הזאת' : res.error.message });
      return;
    }
    await qc.invalidateQueries();
    onClose();
    if (!project) onAdded?.(res.data.id);
  }
  return (
    <Modal opened onClose={onClose} title={project ? 'עריכת פרויקט' : 'פרויקט חדש'}>
      <Stack>
        <TextInput label="שם הפרויקט" required value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <Select label="עיר" required searchable value={city} onChange={setCity}
          data={(cities.data ?? []).filter((c) => access.canEdit(c.country_code)).map((c) => ({ value: c.id, label: `${c.name_he} · ${COUNTRY_HE[c.country_code]}` }))} />
        <Textarea label="הערות" autosize minRows={2} value={notes} onChange={(e) => setNotes(e.currentTarget.value)} />
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button><Button onClick={save} loading={busy} disabled={!name.trim() || !city}>שמירה</Button></Group>
      </Stack>
    </Modal>
  );
}
