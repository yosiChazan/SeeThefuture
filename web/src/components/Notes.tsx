import { ActionIcon, Box, Button, Group, Paper, SimpleGrid, Stack, Text, Textarea, Title, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconPencil, IconPin, IconPinnedOff, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useAccess } from '../lib/access';
import { must, supabase } from '../lib/supabase';
import type { Country } from '../lib/types';
import { useMe, useStaff } from './ManualTopics';
import { AddToAgendaButton, AgendaLineModal, type LineSource } from './Agenda';

// Notes on a card (decision 239): sticky notes of the office on an apartment or a client, each
// with who wrote it and when; pinned ones first, then the newest. Only staff see them.
export type NoteColor = 'yellow' | 'blue' | 'green' | 'pink' | 'gray';
type Color = NoteColor;
export const NOTE_COLORS: Record<Color, string> = { yellow: '#fff3bf', blue: '#d0ebff', green: '#d3f9d8', pink: '#ffdeeb', gray: '#f1f3f5' };
interface Note { id: string; body: string; color: Color; pinned: boolean; created_by: string; created_at: string; updated_at: string | null }

function ColorPick({ value, onChange }: { value: Color; onChange: (c: Color) => void }) {
  return <Group gap={4}>{(Object.keys(NOTE_COLORS) as Color[]).map((c) => (
    <Box key={c} w={18} h={18} onClick={() => onChange(c)} aria-label={c}
      style={{ background: NOTE_COLORS[c], borderRadius: 4, cursor: 'pointer', border: value === c ? '2px solid var(--mantine-color-dark-4)' : '1px solid var(--mantine-color-gray-4)' }} />
  ))}</Group>;
}

export function Notes({ entityType, entityId, country }: { entityType: 'property' | 'party'; entityId: string; country?: Country | null }) {
  const qc = useQueryClient();
  const access = useAccess();
  const me = useMe();
  const staff = useStaff();
  const key = ['entity-notes', entityType, entityId];
  const q = useQuery({
    queryKey: key,
    queryFn: async () => must(await supabase.from('entity_notes').select('id, body, color, pinned, created_by, created_at, updated_at')
      .eq('entity_type', entityType).eq('entity_id', entityId).order('pinned', { ascending: false }).order('created_at', { ascending: false })) as Note[],
  });
  const canAdd = country ? access.canEdit(country) : access.isAdmin || access.countries.some((c) => access.canEdit(c));
  const [draft, setDraft] = useState<{ id?: string; body: string; color: Color } | null>(null);
  const [busy, setBusy] = useState(false);
  // A note can go to the writer's agenda (decision 294): from the note, or right when saving it.
  const [toAgenda, setToAgenda] = useState<LineSource | null>(null);
  const path = entityType === 'property' ? `/properties/${entityId}` : `/clients/${entityId}`;
  const agendaSrc = (id: string, body: string): LineSource => ({ source: 'note', id, label: body.replace(/\s+/g, ' ').slice(0, 60), path });
  const name = (id: string) => staff.data?.find((s) => s.user_id === id)?.display_name ?? '';
  const mine = (n: Note) => n.created_by === me || access.isAdmin;
  const done = async (error: { message: string } | null) => {
    if (error) { notifications.show({ color: 'red', message: error.message }); return false; }
    await qc.invalidateQueries({ queryKey: key });
    return true;
  };

  async function save(agenda = false) {
    if (!draft?.body.trim()) return;
    setBusy(true);
    const body = draft.body.trim();
    const { data, error } = draft.id
      ? await supabase.from('entity_notes').update({ body, color: draft.color, updated_at: new Date().toISOString() }).eq('id', draft.id).select('id').single()
      : await supabase.from('entity_notes').insert({ entity_type: entityType, entity_id: entityId, country_code: country ?? null, body, color: draft.color }).select('id').single();
    setBusy(false);
    if (await done(error)) {
      setDraft(null);
      if (agenda && data) setToAgenda(agendaSrc(data.id, body));
    }
  }
  const pin = async (n: Note) => done((await supabase.from('entity_notes').update({ pinned: !n.pinned }).eq('id', n.id)).error);
  const remove = (n: Note) => modals.openConfirmModal({
    title: 'מחיקת הפתק', children: <Text size="sm">למחוק את הפתק? אי אפשר לבטל.</Text>, labels: { confirm: 'מחיקה', cancel: 'ביטול' }, confirmProps: { color: 'red' },
    onConfirm: async () => { await done((await supabase.from('entity_notes').delete().eq('id', n.id)).error); },
  });

  const editor = draft && (
    <Paper p="sm" radius="md" style={{ background: NOTE_COLORS[draft.color] }}>
      <Stack gap={6}>
        <Textarea autosize minRows={3} maxRows={12} placeholder="כתבו פתק…" value={draft.body} data-autofocus variant="unstyled"
          onChange={(e) => setDraft({ ...draft, body: e.currentTarget.value })}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); }} />
        <Group justify="space-between">
          <ColorPick value={draft.color} onChange={(color) => setDraft({ ...draft, color })} />
          <Group gap={6}>
            <Button size="compact-xs" variant="default" onClick={() => setDraft(null)}>ביטול</Button>
            <Button size="compact-xs" variant="light" color="violet" onClick={() => save(true)} loading={busy} disabled={!draft.body.trim()}>שמירה + לסדר יום</Button>
            <Button size="compact-xs" onClick={() => save()} loading={busy} disabled={!draft.body.trim()}>שמירה</Button>
          </Group>
        </Group>
      </Stack>
    </Paper>
  );

  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm">
        <Title order={4}>פתקים</Title>
        {canAdd && !draft && <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setDraft({ body: '', color: 'yellow' })}>פתק חדש</Button>}
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
        {draft && !draft.id && editor}
        {(q.data ?? []).map((n) => draft?.id === n.id ? <Box key={n.id}>{editor}</Box> : (
          <Paper key={n.id} p="sm" radius="md" shadow="xs" style={{ background: NOTE_COLORS[n.color] ?? NOTE_COLORS.yellow, display: 'flex', flexDirection: 'column' }}>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', flex: 1 }} dir="auto">{n.body}</Text>
            <Group justify="space-between" mt={8} gap={4} wrap="nowrap">
              <Text size="xs" c="dimmed">{name(n.created_by)}{name(n.created_by) ? ' · ' : ''}{dayjs(n.created_at).format('DD.MM.YYYY')}{n.updated_at ? ' · נערך' : ''}</Text>
              <Group gap={0} wrap="nowrap">
                <AddToAgendaButton variant="icon" src={agendaSrc(n.id, n.body)} />
                {canAdd && <Tooltip label={n.pinned ? 'ביטול הצמדה' : 'הצמדה למעלה'}><ActionIcon size="sm" variant="subtle" color={n.pinned ? 'orange' : 'gray'} onClick={() => pin(n)} aria-label="הצמדה">{n.pinned ? <IconPinnedOff size={14} /> : <IconPin size={14} />}</ActionIcon></Tooltip>}
                {mine(n) && <Tooltip label="עריכה"><ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setDraft({ id: n.id, body: n.body, color: n.color })} aria-label="עריכה"><IconPencil size={14} /></ActionIcon></Tooltip>}
                {mine(n) && <Tooltip label="מחיקה"><ActionIcon size="sm" variant="subtle" color="red" onClick={() => remove(n)} aria-label="מחיקה"><IconTrash size={14} /></ActionIcon></Tooltip>}
              </Group>
            </Group>
          </Paper>
        ))}
      </SimpleGrid>
      {!q.data?.length && !draft && <Text c="dimmed" size="sm">אין פתקים</Text>}
      {toAgenda && <AgendaLineModal opened onClose={() => setToAgenda(null)} src={toAgenda} />}
    </Paper>
  );
}
