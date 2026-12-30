import { Anchor, Badge, Breadcrumbs, Button, Group, Switch, Paper, SimpleGrid, Stack, Table, Tabs, Text, Title } from '@mantine/core';
import { Notes } from '../components/Notes';
import { AllianceAccessForm } from '../components/AllianceAccessForm';
import { IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { notifications } from '@mantine/notifications';
import { must, supabase } from '../lib/supabase';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { DeleteRecord } from '../components/DeleteRecord';
import { PropertyChat } from '../components/PropertyChat';
import { OwnershipChange, PropertyEdit } from '../components/PropertyEdit';
import { renovatedLabel } from '../components/PropertyAge';
import { RedDotBadge, redDotLabel } from '../components/RedDot';
import { PropertyFiles } from '../components/PropertyFiles';
import { PropertyCategories } from '../components/PropertyCategories';
import { PropertyDeals } from '../components/PropertyDeals';
import { PropertyContacts } from '../components/CardExtras';
import { PropertyCharges, PropertyServices } from '../components/PropertyServices';
import { useAccess } from '../lib/access';
import { CountryBadge, QueryState, StatusBadge } from '../components/common';
import { LeaseForm } from '../components/LeaseForm';
import { LeaseTable } from '../components/LeaseTable';
import { COUNTRY_HE, date, isCurrentOwnership, propertyTitle, roomsLabel } from '../lib/format';
import { usePropertyEntries, useProperty } from '../lib/queries';
import { EditableLedger, PropertyEntries } from '../components/PropertyEntries';
import { PropertyItemSearch } from '../components/PropertyItemSearch';
import { CityLink } from '../components/EntityLinks';


// "Alliance special" (SPEC decision 197): shown to everyone; marked or unmarked by the admin only.
// Only on the apartments of the Alliance project (decision 241).
const isAlliance = (project: string | null | undefined) => /allian/i.test(project ?? '');
function SpecialAlliance({ id }: { id: string }) {
  const access = useAccess();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['special-alliance', id], queryFn: async () => (must(await supabase.from('properties').select('special_alliance').eq('id', id).single()) as { special_alliance: boolean }).special_alliance });
  async function toggle(on: boolean) {
    const r = await supabase.from('properties').update({ special_alliance: on }).eq('id', id);
    if (r.error) notifications.show({ color: 'red', message: r.error.message });
    await qc.invalidateQueries({ queryKey: ['special-alliance'] });
  }
  if (access.isAdmin) return <Switch size="xs" color="red" label="אליאנס מיוחד" checked={!!q.data} onChange={(e) => toggle(e.currentTarget.checked)} />;
  return q.data ? <Badge color="red" variant="filled">אליאנס מיוחד</Badge> : null;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <Text size="xs" c="dimmed">{label}</Text>
      <Text size="sm">{children || '—'}</Text>
    </div>
  );
}

export function PropertyCard() {
  const { id } = useParams();
  const q = useProperty(id!);
  const ledger = usePropertyEntries(id!);
  const access = useAccess();
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [accessForm, setAccessForm] = useState(false);   // decision 273
  // The open tab, in the address (?tab=entries), so a link or a refresh keeps it.
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'general';
  const setTab = (v: string) => setParams((ps) => { const n = new URLSearchParams(ps); if (v === 'general') n.delete('tab'); else n.set('tab', v); return n; }, { replace: true });
  const [owning, setOwning] = useState(false);
  const [addingLease, setAddingLease] = useState(false);
  return (
    <QueryState q={q}>{(p) => {
      const leases = [...p.leases].sort((a, b) => (b.start_date ?? '9999').localeCompare(a.start_date ?? '9999'));
      const ownerships = [...p.ownerships].sort((a, b) => Number(isCurrentOwnership(b)) - Number(isCurrentOwnership(a)) || b.valid_from.localeCompare(a.valid_from));
      return (
        <Stack>
          <Breadcrumbs>
            <Anchor component={Link} to="/properties" size="sm">נכסים</Anchor>
            <Text size="sm">{propertyTitle(p)}</Text>
          </Breadcrumbs>
          <Group justify="space-between">
            <Title order={2}>{propertyTitle(p)}</Title>
            <Group gap="xs">
              {isAlliance(p.building.project?.name) && <SpecialAlliance id={p.id} />}
              {isAlliance(p.building.project?.name) && <Button size="xs" variant="light" color="indigo" onClick={() => setAccessForm(true)}>טופס כניסה לאליאנס</Button>}
              <CountryBadge code={p.country_code} /><StatusBadge status={p.status} size="md" /><RedDotBadge red={p.red_dot} />
              {access.isAdmin && <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={() => setDeleting(true)}>מחיקת נכס</Button>}
            </Group>
          </Group>
          {editing && <PropertyEdit p={p} onClose={() => setEditing(false)} />}
          {accessForm && <AllianceAccessForm propertyId={p.id} onClose={() => setAccessForm(false)} />}
          {owning && <OwnershipChange propertyId={p.id} current={ownerships.filter((o) => !o.valid_to)} onClose={() => setOwning(false)} />}
          {deleting && (
            <DeleteRecord kind="property" id={p.id} name={propertyTitle(p)} onClose={() => setDeleting(false)}
              onDeleted={() => navigate('/properties', { replace: true })} />
          )}

          {/* The card in tabs (decision 240): general first; rent, purchase, movements and documents a click away. */}
          <Tabs value={tab} onChange={(v) => setTab(v ?? 'general')} keepMounted={false}>
            <Tabs.List mb="md">
              <Tabs.Tab value="general">כללי</Tabs.Tab>
              <Tabs.Tab value="rent">שכירות</Tabs.Tab>
              <Tabs.Tab value="purchase">רכישה</Tabs.Tab>
              <Tabs.Tab value="entries">תנועות</Tabs.Tab>
              <Tabs.Tab value="documents">מסמכים</Tabs.Tab>
              <Tabs.Tab value="chat">שיחה</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="general"><Stack>
              <Paper withBorder p="md">
                {/* Editing the details sits on the details (decision 243). */}
                <Group justify="space-between" mb="sm">
                  <Title order={4}>פרטי הנכס</Title>
                  {access.canEdit(p.country_code) && <Button size="xs" variant="light" leftSection={<IconPencil size={14} />} onClick={() => setEditing(true)}>עריכה</Button>}
                </Group>
                <SimpleGrid cols={{ base: 2, sm: 4 }}>
                  <Field label="מדינה">{COUNTRY_HE[p.country_code]}</Field>
                  <Field label="עיר"><CityLink city={p.building.city.name_he} country={p.country_code} /></Field>
                  <div><Text size="xs" c="dimmed">פרויקט · מנהל נכס</Text><PropertyCategories p={p} canEdit={access.canEdit(p.country_code)} /></div>
                  <Field label="בניין">{p.building.name}</Field>
                  <Field label="כתובת">{p.building.address}</Field>
                  <Field label="קומה">{p.floor}</Field>
                  <Field label="דירה">{p.unit_no}</Field>
                  <Field label='שטח (מ"ר)'>{p.sqm}</Field>
                  {p.country_code === 'GE' && <Field label="חדרים">{roomsLabel(p.rooms)}</Field>}
                  <Field label="שנת בנייה">{p.year_built}</Field>
                  <Field label="עבר שיפוץ">{renovatedLabel(p.renovated)}</Field>
                  {p.country_code === 'RO' && <Field label="נקודה אדומה">{redDotLabel(p.red_dot)}</Field>}
                </SimpleGrid>
                {p.renovated && p.renovation_notes && (
                  <div style={{ marginTop: 'var(--mantine-spacing-md)' }}>
                    <Text size="xs" c="dimmed">תיאור השיפוץ</Text>
                    <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{p.renovation_notes}</Text>
                  </div>
                )}
                {p.notes && <Text size="sm" mt="md" style={{ whiteSpace: 'pre-wrap' }}>{p.notes}</Text>}
              </Paper>

              <Paper withBorder p="md">
                <Group justify="space-between" mb="sm">
                  <Title order={4}>בעלים</Title>
                  {access.canEdit(p.country_code) && <Button size="xs" variant="light" onClick={() => setOwning(true)}>שינוי בעלות</Button>}
                </Group>
                <Table verticalSpacing="xs">
                  <Table.Thead>
                    <Table.Tr><Table.Th>שם</Table.Th><Table.Th>חלק</Table.Th><Table.Th>מתאריך</Table.Th><Table.Th>עד</Table.Th><Table.Th>הערות</Table.Th></Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {ownerships.map((o) => (
                      <Table.Tr key={o.id} c={isCurrentOwnership(o) ? undefined : 'dimmed'}>
                        <Table.Td><Anchor component={Link} to={`/clients/${o.party.id}`} size="sm">{o.party.display_name}</Anchor></Table.Td>
                        <Table.Td>{Number(o.share_pct)}%</Table.Td>
                        <Table.Td>{o.notes?.includes('Start date unknown') ? <Text size="sm" c="dimmed">לא ידוע</Text> : date(o.valid_from)}</Table.Td>
                        <Table.Td>{o.valid_to ? date(o.valid_to) : <Badge size="xs" variant="light" color="teal">נוכחי</Badge>}</Table.Td>
                        <Table.Td><Text size="xs" c="dimmed">{o.notes}</Text></Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Paper>

              <PropertyContacts propertyId={p.id} buildingId={p.building.id} countryCode={p.country_code} />
              <Notes entityType="property" entityId={p.id} country={p.country_code} />

            </Stack></Tabs.Panel>
            <Tabs.Panel value="rent"><Stack>
              <Paper withBorder p="md">
                <Group justify="space-between" mb="sm">
                  <Title order={4}>חוזי שכירות</Title>
                  {access.canEdit(p.country_code) && <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setAddingLease(true)}>חוזה חדש</Button>}
                </Group>
                <LeaseTable leases={leases} country={p.country_code} />
                {addingLease && <LeaseForm propertyId={p.id} opened onClose={() => setAddingLease(false)} />}
              </Paper>

              <PropertyServices propertyId={p.id} />
              <PropertyCharges propertyId={p.id} />
            </Stack></Tabs.Panel>
            <Tabs.Panel value="purchase">
              <PropertyDeals propertyId={p.id} country={p.country_code} canEdit={access.canEdit(p.country_code)} ownerId={ownerships.find((o) => !o.valid_to)?.party.id ?? null} />
            </Tabs.Panel>
            <Tabs.Panel value="entries"><Stack>
              <PropertyItemSearch propertyId={p.id} />
              <PropertyEntries propertyId={p.id} country={p.country_code} accounts={ledger.data?.accounts ?? []}>
                <QueryState q={ledger}>{(m) => <EditableLedger accounts={m.accounts} entries={m.entries} property title={`תנועות ${propertyTitle(p)}`} clientIds={p.ownerships.map((o) => o.party.id)} />}</QueryState>
              </PropertyEntries>
            </Stack></Tabs.Panel>
            <Tabs.Panel value="documents">
              <PropertyFiles propertyId={p.id} country={p.country_code} />
            </Tabs.Panel>
            <Tabs.Panel value="chat">
              <PropertyChat propertyId={p.id} country={p.country_code} ownerId={ownerships.find((o) => !o.valid_to)?.party.id ?? null} />
            </Tabs.Panel>
          </Tabs>
        </Stack>
      );
    }}</QueryState>
  );
}
