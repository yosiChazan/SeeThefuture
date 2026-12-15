import { Anchor, Button, Group, Paper, SegmentedControl, SimpleGrid, Text, TextInput, Title } from '@mantine/core';
import { IconPinFilled, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useMemo, useState } from 'react';
import { propertyTitle } from '../lib/format';
import { useProperties } from '../lib/queries';
import { must, supabase } from '../lib/supabase';
import { PartyLink } from './EntityLinks';
import { useStaff } from './ManualTopics';
import { NOTE_COLORS, type NoteColor } from './Notes';
import { PropertyAnchor } from './PropertyAnchor';

// The notes of all cards on the home page (decision 291): every note the user may read (RLS:
// an apartment's by its country, a client's by all staff), pinned ones first, then the newest,
// each with a link to its apartment or client. Reading only; a note is written and edited on its card.
interface Row { id: string; entity_type: 'property' | 'party'; entity_id: string; body: string; color: NoteColor; pinned: boolean; created_by: string; created_at: string; updated_at: string | null }
type Kind = 'all' | 'property' | 'party';
const PAGE = 9;

export function DashboardNotes() {
  const notes = useQuery({
    queryKey: ['entity-notes', 'all'],
    queryFn: async () => must(await supabase.from('entity_notes').select('id, entity_type, entity_id, body, color, pinned, created_by, created_at, updated_at')
      .order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(500)) as Row[],
  });
  const partyIds = useMemo(() => [...new Set((notes.data ?? []).filter((n) => n.entity_type === 'party').map((n) => n.entity_id))].sort(), [notes.data]);
  const parties = useQuery({
    queryKey: ['note-parties', partyIds], enabled: partyIds.length > 0,
    queryFn: async () => new Map((must(await supabase.from('parties').select('id, display_name').in('id', partyIds)) as { id: string; display_name: string }[]).map((p) => [p.id, p])),
  });
  const properties = useProperties();
  const staff = useStaff();
  const [kind, setKind] = useState<Kind>('all');
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(PAGE);

  const propertyName = (id: string) => { const p = properties.data?.find((x) => x.id === id); return p ? propertyTitle(p) : 'דירה'; };
  const partyName = (id: string) => parties.data?.get(id)?.display_name ?? 'לקוח';
  const author = (id: string) => staff.data?.find((s) => s.user_id === id)?.display_name ?? '';
  const subject = (n: Row) => n.entity_type === 'property' ? propertyName(n.entity_id) : partyName(n.entity_id);

  const q = search.trim().toLowerCase();
  const list = (notes.data ?? []).filter((n) => (kind === 'all' || n.entity_type === kind)
    && (!q || n.body.toLowerCase().includes(q) || subject(n).toLowerCase().includes(q) || author(n.created_by).toLowerCase().includes(q)));
  if (!notes.isLoading && !notes.data?.length) return null;   // nothing to read: no empty box on the home page

  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm" gap="xs">
        <Title order={4}>פתקים{notes.data ? ` (${notes.data.length})` : ''}</Title>
        <Group gap="xs">
          <TextInput size="xs" placeholder="חיפוש בפתקים" leftSection={<IconSearch size={14} />} value={search}
            onChange={(e) => { setSearch(e.currentTarget.value); setShown(PAGE); }} />
          <SegmentedControl size="xs" value={kind} onChange={(v) => { setKind(v as Kind); setShown(PAGE); }}
            data={[{ value: 'all', label: 'הכול' }, { value: 'property', label: 'דירות' }, { value: 'party', label: 'לקוחות' }]} />
        </Group>
      </Group>
      {notes.isLoading ? <Text c="dimmed" size="sm">טוען…</Text> : notes.error ? <Text c="red" size="sm">{(notes.error as Error).message}</Text> : (
        <>
          <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
            {list.slice(0, shown).map((n) => (
              <Paper key={n.id} p="sm" radius="md" shadow="xs" style={{ background: NOTE_COLORS[n.color] ?? NOTE_COLORS.yellow, display: 'flex', flexDirection: 'column' }}>
                <Group gap={4} mb={4} wrap="nowrap">
                  {n.pinned && <IconPinFilled size={13} color="var(--mantine-color-orange-7)" aria-label="מוצמד" />}
                  {n.entity_type === 'property'
                    ? <PropertyAnchor id={n.entity_id} size="sm" fw={600}>{propertyName(n.entity_id)}</PropertyAnchor>
                    : <PartyLink party={{ id: n.entity_id, display_name: partyName(n.entity_id) }} fw={600} />}
                </Group>
                <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', flex: 1 }} dir="auto" lineClamp={8}>{n.body}</Text>
                <Text size="xs" c="dimmed" mt={6}>{author(n.created_by)}{author(n.created_by) ? ' · ' : ''}{dayjs(n.created_at).format('DD.MM.YYYY')}{n.updated_at ? ' · נערך' : ''}</Text>
              </Paper>
            ))}
          </SimpleGrid>
          {!list.length && <Text c="dimmed" size="sm">אין פתקים שמתאימים לחיפוש</Text>}
          {list.length > shown && (
            <Group justify="center" mt="sm">
              <Button size="xs" variant="subtle" onClick={() => setShown((s) => s + PAGE * 2)}>עוד פתקים ({list.length - shown})</Button>
            </Group>
          )}
          <Text size="xs" c="dimmed" mt="sm">כותבים ועורכים פתק בכרטיס הדירה או הלקוח; לחיצה על השם פותחת אותו. <Anchor size="xs" onClick={() => notes.refetch()}>רענון</Anchor></Text>
        </>
      )}
    </Paper>
  );
}
