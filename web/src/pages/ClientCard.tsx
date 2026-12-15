import { Anchor, Badge, Breadcrumbs, Button, Group, Paper, SimpleGrid, Stack, Table, Tabs, Text, Title } from '@mantine/core';
import { Notes } from '../components/Notes';
import { AllianceAccessForm } from '../components/AllianceAccessForm';

// Alliance Palace (Batumi), the hotel that runs the Alliance apartments: its access form is made from its card (decision 273).
const ALLIANCE_HOTEL = 'b0000000-0000-4000-8000-0000000a11a1';
import { IconAddressBook, IconPencil, IconPlus, IconTrash, IconUserCheck } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MemberOf, Partners } from '../components/Partners';
import { CompanyPartners, ContactAssignments, PartnerIn } from '../components/CardExtras';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { DeleteRecord } from '../components/DeleteRecord';
import { ClientDocuments } from '../components/ClientDocuments';
import { ClientPropertyActivity } from '../components/ClientPropertyActivity';
import { ClientForm } from '../components/ClientForm';
import { PropertyForm } from '../components/PropertyForm';
import { useAccess } from '../lib/access';
import { CountryBadge, QueryState, StatusBadge } from '../components/common';
import { EditableLedger } from '../components/PropertyEntries';
import { ClientEntries } from '../components/ClientEntries';
import { ChatSummary, type SummaryChat } from '../components/ChatSummary';
import { supabase } from '../lib/supabase';
import { ACCOUNT_KIND_HE, COUNTRY_HE, amountLabel, currentLease, date, isCurrentOwnership, money, propertyTitle } from '../lib/format';
import { setClientRole, useAccountEntries, useClient, useClientAccounts, useClientProperties, useIdentity, usePartyLinks, isFormerClient } from '../lib/queries';
import { validIsraeliId } from '../lib/idnumber';
import { sortTaxIds, TAX_ID_NAME } from '../lib/taxIds';
import { Phones } from '../components/Phone';
import { PropertyAnchor } from '../components/PropertyAnchor';
import { CityLink, PartyLink } from '../components/EntityLinks';

export function ClientCard() {
  const { id } = useParams();
  const client = useClient(id!);
  // A client and the partners linked to it are one client (SPEC decision 77).
  const links = usePartyLinks();
  const members = (links.data ?? []).filter((l) => l.main_party_id === id);
  const memberOf = (links.data ?? []).find((l) => l.member_party_id === id);
  const household = [id!, ...members.map((m) => m.member_party_id)];
  const properties = useClientProperties(household);
  const accounts = useClientAccounts(household);
  const qc = useQueryClient();
  const entries = useAccountEntries((accounts.data ?? []).map((a) => a.id));
  const access = useAccess();
  // Any editor may change a client's details (the parties table is not per country).
  const canEdit = access.isAdmin || access.countries.some((x) => access.canEdit(x));
  const [editing, setEditing] = useState(false);
  const [accessForm, setAccessForm] = useState(false);   // decision 273
  // The open tab, in the address (?tab=entries), so a link or a refresh keeps it.
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'general';
  const setTab = (v: string) => setParams((ps) => { const n = new URLSearchParams(ps); if (v === 'general') n.delete('tab'); else n.set('tab', v); return n; }, { replace: true });
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  const identity = useIdentity(id!);
  const [addingProperty, setAddingProperty] = useState(false);
  const canAddProperty = access.countries.some((x) => access.canEdit(x));

  // Clients and contacts are listed apart (SPEC decision 76); the card is the same.
  async function moveTo(asClient: boolean) {
    try {
      await setClientRole(id!, asClient);
      notifications.show({ color: 'teal', message: asClient ? 'הועבר ללקוחות' : 'הועבר לאנשי הקשר' });
      await qc.invalidateQueries();
      navigate(asClient ? `/clients/${id}` : `/contacts/${id}`, { replace: true });
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
  }

  return (
    <QueryState q={client}>{(c) => {
      const isClient = !!c.party_roles?.some((r) => r.role === 'client');
      return (
      <Stack>
        <Breadcrumbs>
          {isClient ? <Anchor component={Link} to="/clients" size="sm">לקוחות</Anchor> : <Anchor component={Link} to="/contacts" size="sm">אנשי קשר</Anchor>}
          <Text size="sm">{c.display_name}</Text>
        </Breadcrumbs>
        <Group justify="space-between">
          <Group gap="xs">
            <Title order={2}>{c.display_name}</Title>
            {c.kind === 'company' && <Badge variant="light">חברה</Badge>}
            {isClient && isFormerClient(c) && <Badge color="gray" variant="filled">לקוח לשעבר · כל הדירות נמכרו</Badge>}
            {c.id === ALLIANCE_HOTEL && <Button size="xs" variant="light" color="indigo" onClick={() => setAccessForm(true)}>טופס כניסה לדירה</Button>}
          </Group>
          <Group gap="xs">
            {access.isAdmin && <Button variant="subtle" color="red" leftSection={<IconTrash size={16} />} onClick={() => setDeleting(true)}>מחיקה</Button>}
            {canEdit && (isClient
              ? <Button variant="subtle" leftSection={<IconAddressBook size={16} />} onClick={() => moveTo(false)}>הגדרה כאיש קשר</Button>
              : <Button variant="subtle" leftSection={<IconUserCheck size={16} />} onClick={() => moveTo(true)}>הגדרה כלקוח</Button>)}
          </Group>
        </Group>
        {isClient && <PartnerIn partyId={c.id} />}
        {memberOf && <MemberOf link={memberOf} canEdit={canEdit} />}
        {deleting && <DeleteRecord kind="client" id={c.id} name={c.display_name} onClose={() => setDeleting(false)} onDeleted={() => navigate('/clients', { replace: true })} />}
        {accessForm && <AllianceAccessForm onClose={() => setAccessForm(false)} />}
        {editing && <ClientForm client={c} idNumber={identity.data?.id_number ?? null} passportNumber={identity.data?.passport_number ?? null} opened onClose={() => setEditing(false)} />}

        {/* The card in tabs (decision 244): general first; documents and movements a click away. A
            client's leases are the apartments' (on the apartment's card), not shown here. */}
        <Tabs value={!isClient && tab === 'entries' ? 'general' : tab} onChange={(v) => setTab(v ?? 'general')} keepMounted={false}>
          <Tabs.List mb="md">
            <Tabs.Tab value="general">כללי</Tabs.Tab>
            <Tabs.Tab value="documents">מסמכים</Tabs.Tab>
            {isClient && <Tabs.Tab value="entries">תנועות</Tabs.Tab>}
          </Tabs.List>
          <Tabs.Panel value="general"><Stack>
            <ClientChats partyIds={household} />
            <Paper withBorder p="md">
              {/* Editing the details sits on the details (decision 243). */}
              <Group justify="space-between" mb="sm">
                <Title order={4}>{isClient ? 'פרטי הלקוח' : 'פרטי איש הקשר'}</Title>
                {canEdit && <Button size="xs" variant="light" leftSection={<IconPencil size={14} />} onClick={() => setEditing(true)}>עריכה</Button>}
              </Group>
              <SimpleGrid cols={{ base: 1, sm: 3 }}>
                <div><Text size="xs" c="dimmed">שם בדוחות</Text><Text size="sm" dir="ltr" ta="right">{c.legal_name ?? '—'}</Text></div>
                <div><Text size="xs" c="dimmed">טלפון</Text><Phones phone={c.phone} label={c.phone_label} extra={c.extra_phones} /></div>
                <div><Text size="xs" c="dimmed">מייל</Text><Text size="sm" dir="ltr" ta="right">{c.email ?? '—'}</Text></div>
                {(c.first_name || c.last_name) && (
                  <>
                    <div><Text size="xs" c="dimmed">שם פרטי</Text><Text size="sm">{c.first_name ?? '—'}</Text></div>
                    <div><Text size="xs" c="dimmed">שם משפחה</Text><Text size="sm">{c.last_name ?? '—'}</Text></div>
                  </>
                )}
                {(
                  <div><Text size="xs" c="dimmed">תעודת זהות</Text>
                    <Group gap={6}>
                      <Text size="sm" dir="ltr">{identity.data?.id_number ?? '—'}</Text>
                      {identity.data?.id_number && !validIsraeliId(identity.data.id_number) && <Badge size="xs" color="orange" variant="light">לא מספר ישראלי תקין</Badge>}
                      {identity.data?.source?.startsWith('ocr:') && <Badge size="xs" variant="light" color="gray">זוהה ממסמך</Badge>}
                    </Group>
                  </div>
                )}
                <div><Text size="xs" c="dimmed">מספר דרכון</Text><Text size="sm" dir="ltr" ta="right">{identity.data?.passport_number ?? '—'}</Text></div>
                {/* Tax numbers per country (decision 287). */}
                {c.tax_ids?.length ? sortTaxIds(c.tax_ids).map((t) => (
                  <div key={t.country_code}><Text size="xs" c="dimmed">מספר מס · {COUNTRY_HE[t.country_code]} ({TAX_ID_NAME[t.country_code]})</Text><Text size="sm" dir="ltr" ta="right">{t.tax_id}</Text></div>
                )) : <div><Text size="xs" c="dimmed">מספר מס</Text><Text size="sm">—</Text></div>}
                <div><Text size="xs" c="dimmed">כתובת</Text><Text size="sm">{c.address ?? '—'}</Text></div>
                <div><Text size="xs" c="dimmed">הגיע דרך</Text><Text size="sm" component="div"><PartyLink party={c.referred_by} /></Text></div>
              </SimpleGrid>
              {c.notes && <Text size="sm" mt="md" style={{ whiteSpace: 'pre-wrap' }}>{c.notes}</Text>}
            </Paper>

            {/* A contact is responsible for places, it does not own them (SPEC decision 79). */}
            {!isClient && <ContactAssignments partyId={c.id} />}
            <Notes entityType="party" entityId={c.id} />

            {isClient && c.kind === 'company' && <CompanyPartners companyId={c.id} />}
            {isClient && !memberOf && c.kind === 'person' && <Partners mainId={c.id} members={members} canEdit={canEdit} />}

            {isClient && <>
            <Paper withBorder p="md">
              <Group justify="space-between" mb="sm">
                <Title order={4}>נכסים</Title>
                {canAddProperty && <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setAddingProperty(true)}>נכס חדש</Button>}
              </Group>
              {addingProperty && <PropertyForm ownerId={c.id} onClose={() => setAddingProperty(false)} />}
              <QueryState q={properties}>{(ps) => ps.length ? (
                <Table.ScrollContainer minWidth={600}>
                  <Table verticalSpacing="xs">
                    <Table.Thead>
                      <Table.Tr><Table.Th>מדינה</Table.Th><Table.Th>נכס</Table.Th><Table.Th>חלק</Table.Th><Table.Th>סטטוס</Table.Th><Table.Th>שכירות נוכחית</Table.Th></Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {ps.map((p) => {
                        const own = p.ownerships.find((o) => household.includes(o.party.id));
                        const l = currentLease(p);
                        const past = own && !isCurrentOwnership(own);
                        return (
                          <Table.Tr key={p.id} c={past ? 'dimmed' : undefined}>
                            <Table.Td><CountryBadge code={p.country_code} /></Table.Td>
                            <Table.Td><PropertyAnchor id={p.id} size="sm">{propertyTitle(p)}</PropertyAnchor>
                              <Text size="xs" c="dimmed"><CityLink city={p.building.city.name_he} country={p.country_code} size="xs" c="dimmed" /></Text></Table.Td>
                            <Table.Td>{own ? `${Number(own.share_pct)}%` : '—'}{past && <Text size="xs">עד {date(own!.valid_to)}</Text>}
                              {members.length > 0 && own && <Text size="xs" c="dimmed"><PartyLink party={own.party} size="xs" c="dimmed" /></Text>}</Table.Td>
                            <Table.Td><StatusBadge status={p.status} /></Table.Td>
                            <Table.Td style={{ whiteSpace: 'nowrap' }}>{l ? money(l.rent_amount, l.rent_currency) : '—'}</Table.Td>
                          </Table.Tr>
                        );
                      })}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              ) : <Text c="dimmed" size="sm">אין נכסים</Text>}</QueryState>
            </Paper>

            {properties.data && <ClientPropertyActivity partyIds={household} properties={properties.data} />}

            </>}
          </Stack></Tabs.Panel>
          <Tabs.Panel value="documents">
            {isClient
              ? <ClientDocuments partyId={c.id} countries={[...new Set((properties.data ?? []).map((p) => p.country_code))]} />
              : <ClientDocuments partyId={c.id} countries={[]} />}
          </Tabs.Panel>
          {isClient && <Tabs.Panel value="entries"><Stack>
            <Paper withBorder p="md">
              <Title order={4} mb={4}>חשבונות ויתרות</Title>
              <Text size="xs" c="dimmed" mb="sm">כל מטבע מוצג בנפרד, ורק תנועות שאושרו נספרות. בחשבון הבנק של הלקוח מוצג כמה הופקד אליו לפי הדוחות, ולא היתרה בבנק.</Text>
              <QueryState q={accounts}>{(as) => as.length ? (
                <Table.ScrollContainer minWidth={700}>
                  <Table verticalSpacing="xs">
                    <Table.Thead>
                      <Table.Tr><Table.Th>מדינה</Table.Th><Table.Th>סוג</Table.Th><Table.Th>מחזיק</Table.Th><Table.Th>בנק</Table.Th><Table.Th>IBAN</Table.Th><Table.Th>סכום</Table.Th></Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {as.map((a) => (
                        <Table.Tr key={a.id} c={a.active ? undefined : 'dimmed'}>
                          <Table.Td>{COUNTRY_HE[a.country_code]}</Table.Td>
                          <Table.Td>{ACCOUNT_KIND_HE[a.kind] ?? a.kind}{a.label && <Text size="xs" c="dimmed">{a.label}</Text>}</Table.Td>
                          <Table.Td>{a.holder.id === c.id ? a.holder.display_name : <PartyLink party={a.holder} />}</Table.Td>
                          <Table.Td>{a.bank_name ?? '—'}</Table.Td>
                          <Table.Td dir="ltr" style={{ textAlign: 'right', fontFamily: 'monospace', fontSize: 12 }}>{a.iban ?? (a.card_last4 ? `•••• ${a.card_last4}` : '—')}</Table.Td>
                          <Table.Td style={{ whiteSpace: 'nowrap' }}>
                            <Text size="sm" fw={500}>{money(a.balance, a.currency)}</Text>
                            <Text size="xs" c="dimmed">{amountLabel(a.kind)}</Text>
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              ) : <Text c="dimmed" size="sm">אין חשבונות</Text>}</QueryState>
            </Paper>
            <Paper withBorder p="md">
              <ClientEntries clientId={c.id} clientName={c.display_name} accounts={accounts.data ?? []} properties={properties.data ?? []} />
              <QueryState q={accounts}>{(as) => (
                entries.isLoading ? <Text c="dimmed" size="sm">טוען תנועות…</Text>
                  : <EditableLedger accounts={as} entries={entries.data ?? []} title={`תנועות ${c.display_name}`} />
              )}</QueryState>
            </Paper>
          </Stack></Tabs.Panel>}
        </Tabs>
      </Stack>
      );
    }}</QueryState>
  );
}

// The client's WhatsApp chats, each with its AI summary (decision 186).
function ClientChats({ partyIds }: { partyIds: string[] }) {
  const q = useQuery({
    queryKey: ['client-chats', partyIds],
    queryFn: async () => ((await supabase.from('conversations').select('id, wa_phone, last_message_at, ai_summary, ai_summary_at, ai_waiting_on')
      .in('client_party_id', partyIds).order('last_message_at', { ascending: false })).data ?? []) as (SummaryChat & { wa_phone: string })[],
  });
  const chats = (q.data ?? []).filter((c) => c.last_message_at);
  if (!chats.length) return null;
  return (
    <Paper withBorder p={0} style={{ overflow: 'hidden' }}>
      <Text size="sm" fw={600} px="md" pt="sm" pb={4}>וואטסאפ</Text>
      {chats.map((c) => <ChatSummary key={c.id} chat={c} link />)}
    </Paper>
  );
}
