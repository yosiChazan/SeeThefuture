import { ActionIcon, Button, Group, Modal, Popover, ScrollArea, Stack, Text, Textarea, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconBolt, IconPencil, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { must, supabase } from '../lib/supabase';

// Ready answers (decision 271): picked from the typing bar, written into the message with the
// client's name for {שם}, changed if needed, and sent like any reply.
interface QuickReply { id: string; title: string; body: string; position: number }
export const fillName = (body: string, name: string) => body.replace(/\{שם\}/g, name);

function useQuickReplies() {
  return useQuery({ queryKey: ['quick-replies'], queryFn: async () => must(await supabase.from('quick_replies').select('id, title, body, position').order('position').order('title')) as QuickReply[] });
}

export function QuickReplies({ name, disabled, onPick }: { name: string; disabled?: boolean; onPick: (text: string) => void }) {
  const q = useQuickReplies();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [managing, setManaging] = useState(false);
  const list = (q.data ?? []).filter((r) => !search.trim() || `${r.title} ${r.body}`.includes(search.trim()));
  return (
    <>
      <Popover opened={open} onChange={setOpen} position="top-start" width={340} shadow="md" withinPortal>
        <Popover.Target>
          <Tooltip label="תשובות מוכנות"><ActionIcon variant="subtle" color="gray" size="lg" disabled={disabled} onClick={() => setOpen((o) => !o)} aria-label="תשובות מוכנות"><IconBolt size={22} /></ActionIcon></Tooltip>
        </Popover.Target>
        <Popover.Dropdown p="xs">
          <Stack gap={6}>
            <TextInput size="xs" placeholder="חיפוש" value={search} onChange={(e) => setSearch(e.currentTarget.value)} data-autofocus />
            <ScrollArea.Autosize mah={280}>
              <Stack gap={2}>
                {list.map((r) => (
                  <UnstyledButton key={r.id} p={6} style={{ borderRadius: 6 }} className="qr-item" onClick={() => { onPick(fillName(r.body, name)); setOpen(false); setSearch(''); }}>
                    <Text size="sm" fw={600}>{r.title}</Text>
                    <Text size="xs" c="dimmed" lineClamp={2} style={{ whiteSpace: 'pre-wrap' }}>{fillName(r.body, name)}</Text>
                  </UnstyledButton>
                ))}
                {!list.length && <Text size="xs" c="dimmed" p={6}>{q.data?.length ? 'לא נמצא' : 'עוד אין תשובות מוכנות'}</Text>}
              </Stack>
            </ScrollArea.Autosize>
            <Button size="compact-xs" variant="subtle" onClick={() => { setOpen(false); setManaging(true); }}>ניהול התשובות המוכנות</Button>
          </Stack>
        </Popover.Dropdown>
      </Popover>
      {managing && <ManageQuickReplies onClose={() => setManaging(false)} />}
    </>
  );
}

function ManageQuickReplies({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuickReplies();
  const [edit, setEdit] = useState<{ id?: string; title: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const done = async (error: { message: string } | null, ok: string) => {
    if (error) { notifications.show({ color: 'red', message: error.message.includes('row-level') ? 'רק עורכים יכולים לשנות תשובות מוכנות' : error.message }); return false; }
    notifications.show({ color: 'teal', message: ok });
    await qc.invalidateQueries({ queryKey: ['quick-replies'] });
    return true;
  };
  async function save() {
    if (!edit) return;
    setBusy(true);
    const max = Math.max(0, ...(q.data ?? []).map((r) => r.position));
    const r = edit.id ? await supabase.from('quick_replies').update({ title: edit.title.trim(), body: edit.body.trim() }).eq('id', edit.id)
      : await supabase.from('quick_replies').insert({ title: edit.title.trim(), body: edit.body.trim(), position: max + 10 });
    setBusy(false);
    if (await done(r.error, 'נשמר')) setEdit(null);
  }
  const remove = async (r: QuickReply) => { await done((await supabase.from('quick_replies').delete().eq('id', r.id)).error, 'נמחק'); };
  return (
    <Modal opened onClose={onClose} title="תשובות מוכנות" size="lg">
      <Stack>
        <Text size="xs" c="dimmed">טקסטים שנכתבים לתוך ההודעה בלחיצה, ואפשר לשנות אותם לפני השליחה. {'{שם}'} מתחלף בשם הלקוח. הם נשלחים רק בתוך 24 השעות שאחרי הודעה של הלקוח. אחרי זה אפשר לשלוח רק תבנית מאושרת.</Text>
        {(q.data ?? []).map((r) => (
          <Group key={r.id} justify="space-between" wrap="nowrap" align="flex-start" style={{ borderBottom: '1px solid var(--mantine-color-gray-2)', paddingBottom: 6 }}>
            <div style={{ minWidth: 0 }}><Text size="sm" fw={600}>{r.title}</Text><Text size="xs" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>{r.body}</Text></div>
            <Group gap={2} wrap="nowrap">
              <ActionIcon variant="subtle" color="gray" onClick={() => setEdit({ id: r.id, title: r.title, body: r.body })} aria-label="עריכה"><IconPencil size={14} /></ActionIcon>
              <ActionIcon variant="subtle" color="red" onClick={() => remove(r)} aria-label="מחיקה"><IconTrash size={14} /></ActionIcon>
            </Group>
          </Group>
        ))}
        {edit ? (
          <Stack gap="xs">
            <TextInput label="כותרת" placeholder="למשל: שעות פעילות" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.currentTarget.value })} maxLength={60} />
            <Textarea label="הטקסט" autosize minRows={3} placeholder={'שלום {שם}, שעות הפעילות של המשרד: א׳–ה׳ 9:00–17:00.'} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.currentTarget.value })} />
            <Group justify="flex-end"><Button variant="default" onClick={() => setEdit(null)}>ביטול</Button><Button onClick={save} loading={busy} disabled={!edit.title.trim() || !edit.body.trim()}>שמירה</Button></Group>
          </Stack>
        ) : <Button variant="light" onClick={() => setEdit({ title: '', body: '' })} w="fit-content">תשובה מוכנה חדשה</Button>}
      </Stack>
    </Modal>
  );
}
