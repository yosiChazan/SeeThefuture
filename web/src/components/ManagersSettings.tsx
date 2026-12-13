import { ActionIcon, Alert, Button, Group, Paper, SegmentedControl, Select, Stack, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { must, supabase } from '../lib/supabase';

// Settings: the list of property managers (decision 275), the choices of "מנהל נכס" on the
// property card. A manager is any person or company with the role "manager": the office adds an
// existing contact (Hotel Alliance, for example) or a new one, and removes the role. Removing it
// does not touch the management agreements: apartments keep their manager until it is changed.
type Party = { id: string; display_name: string; kind: 'person' | 'company'; party_roles: { role: string }[] };

export function ManagersSettings() {
  const qc = useQueryClient();
  const parties = useQuery({
    queryKey: ['parties-for-managers'],
    queryFn: async () => must(await supabase.from('parties').select('id, display_name, kind, party_roles(role)').order('display_name')) as Party[],
  });
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [pick, setPick] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'company' | 'person'>('company');
  const [busy, setBusy] = useState(false);

  const all = parties.data ?? [];
  const isManager = (p: Party) => p.party_roles.some((r) => r.role === 'manager');
  const managers = all.filter(isManager);
  const others = all.filter((p) => !isManager(p));
  const taken = (n: string) => all.some((p) => p.display_name.trim().toLowerCase() === n.trim().toLowerCase());

  async function run(step: () => Promise<void>, ok: string) {
    setBusy(true);
    try {
      await step();
      notifications.show({ color: 'teal', message: ok });
      await Promise.all([qc.invalidateQueries({ queryKey: ['parties-for-managers'] }), qc.invalidateQueries({ queryKey: ['managers'] })]);
      return true;
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); return false; } finally { setBusy(false); }
  }

  const addExisting = () => run(async () => { must(await supabase.from('party_roles').insert({ party_id: pick, role: 'manager' })); }, 'נוסף לרשימת מנהלי הנכסים')
    .then((ok) => ok && setPick(null));
  const addNew = () => run(async () => {
    const id = crypto.randomUUID();
    must(await supabase.from('parties').insert({ id, kind, display_name: name.trim() }));
    must(await supabase.from('party_roles').insert({ party_id: id, role: 'manager' }));
  }, 'מנהל הנכס נוסף').then((ok) => ok && setName(''));
  const remove = (p: Party) => run(async () => { must(await supabase.from('party_roles').delete().eq('party_id', p.id).eq('role', 'manager')); }, 'הוסר מהרשימה');

  return (
    <Paper withBorder p="md">
      <Title order={4} mb={4}>מנהלי נכסים</Title>
      <Text size="sm" c="dimmed" mb="sm">הרשימה שממנה בוחרים "מנהל נכס" בכרטיס הנכס. אפשר להוסיף איש קשר קיים (למשל Hotel Alliance) או מנהל חדש. הסרה מהרשימה לא משנה את הדירות שהוא כבר מנהל.</Text>
      <Stack gap="xs">
        {managers.length > 0 && (
          <Table verticalSpacing={4}>
            <Table.Tbody>{managers.map((p) => (
              <Table.Tr key={p.id}>
                <Table.Td><Link to={`/contacts/${p.id}`}>{p.display_name}</Link></Table.Td>
                <Table.Td><Text size="xs" c="dimmed">{p.kind === 'company' ? 'חברה' : 'אדם'}</Text></Table.Td>
                <Table.Td><Group justify="flex-end">
                  <Tooltip label="הסרה מרשימת מנהלי הנכסים"><ActionIcon variant="subtle" color="red" disabled={busy} onClick={() => remove(p)} aria-label="הסרה"><IconTrash size={14} /></ActionIcon></Tooltip>
                </Group></Table.Td>
              </Table.Tr>
            ))}</Table.Tbody>
          </Table>
        )}
        <SegmentedControl size="xs" w="fit-content" value={mode} onChange={(v) => setMode(v as 'existing' | 'new')}
          data={[{ value: 'existing', label: 'מאנשי הקשר' }, { value: 'new', label: 'מנהל חדש' }]} />
        {mode === 'existing' ? (
          <Group align="flex-end" gap="xs">
            <Select label="איש קשר או חברה" placeholder="חיפוש" searchable clearable value={pick} onChange={setPick} w={300}
              data={others.map((p) => ({ value: p.id, label: p.display_name }))} nothingFoundMessage="לא נמצא" />
            <Button onClick={addExisting} loading={busy} disabled={!pick}>הוספה</Button>
          </Group>
        ) : (
          <Group align="flex-end" gap="xs">
            <TextInput label="שם" placeholder="למשל: Hotel Alliance" value={name} onChange={(e) => setName(e.currentTarget.value)} w={260}
              error={name.trim() && taken(name) ? 'כבר קיים באנשי הקשר: הוסיפו אותו מ"מאנשי הקשר"' : undefined} />
            <Select label="סוג" value={kind} onChange={(v) => setKind((v as 'company' | 'person') ?? 'company')} allowDeselect={false} w={110}
              data={[{ value: 'company', label: 'חברה' }, { value: 'person', label: 'אדם' }]} />
            <Button onClick={addNew} loading={busy} disabled={!name.trim() || taken(name)}>הוספה</Button>
          </Group>
        )}
        {parties.error && <Alert color="red">{(parties.error as Error).message}</Alert>}
      </Stack>
    </Paper>
  );
}
