import { ActionIcon, Alert, Badge, Box, Button, Checkbox, Group, Loader, Modal, NumberInput, Paper, SegmentedControl, Stack, Text, TextInput, Textarea, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCalendarCheck, IconCalendarPlus, IconCheck, IconExternalLink, IconPencil, IconPlayerPause, IconPlayerPlay, IconSparkles, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { agendaForAi, averageMinutes, continueLater, doneToday, looksLikeMeeting, fmtMinutes, rankAgenda, type AgendaItem, type AgendaPriority, type AgendaSource, type ContinueWhen, type Ranked, type Urgency } from '../lib/agenda';
import { must, supabase } from '../lib/supabase';

// The personal agenda (decision 294): each employee's own checklist, ranked so that the line to do
// now is on top. Lines come by hand, or from a task, a chat or a note through the AI, which
// proposes the line; the person edits and approves it.

const KEY = ['agenda'];
const COLS = 'id, title, details, due_at, fixed_time, estimate_minutes, priority, source_kind, source_id, source_label, source_path, started_at, done_at, created_at, worked_minutes';

/** The person's own lines: every open one, and the done ones of the last 60 days (for the average). */
export function useAgenda() {
  return useQuery({
    queryKey: KEY, refetchInterval: 60_000, refetchOnWindowFocus: true,
    queryFn: async () => must(await supabase.from('agenda_items').select(COLS)
      .or(`done_at.is.null,done_at.gte.${dayjs().subtract(60, 'day').toISOString()}`)
      .order('created_at')) as AgendaItem[],
  });
}

/** The clock, ticking every 30 seconds, so that the order follows the time. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

/** Where a line opens in the app: the task, the chat, or the card the note is on. */
export const sourcePath = (src: LineSource): string | null =>
  src.source === 'task' ? `/tasks?task=${src.id}` : src.source === 'chat' ? `/messages?c=${src.id}` : src.source === 'note' ? src.path ?? null : null;
const SOURCE_HE: Record<AgendaSource, string> = { manual: '', task: 'משימה', chat: 'שיחה', note: 'פתק' };
const URGENCY: Record<Urgency, { color: string; label: string }> = {
  overdue: { color: 'red', label: 'באיחור' }, now: { color: 'red', label: 'עכשיו' }, soon: { color: 'orange', label: 'מתקרב' },
  today: { color: 'blue', label: 'היום' }, later: { color: 'gray', label: 'בהמשך' },
};

// ---- Adding a line --------------------------------------------------------------------------

export interface LineDraft { title: string; details: string; due: string; fixed_time: boolean; estimate_minutes: number | ''; priority: AgendaPriority }
// An hour is when the line starts (a meeting) unless the person says it is a deadline (decision 296).
const emptyDraft = (title = ''): LineDraft => ({ title, details: '', due: '', fixed_time: true, estimate_minutes: '', priority: 'medium' });
const draftOf = (i: AgendaItem): LineDraft => ({ title: i.title, details: i.details ?? '', due: toLocalInput(i.due_at), fixed_time: i.due_at ? i.fixed_time : true,
  estimate_minutes: i.estimate_minutes ?? '', priority: i.priority });
const lineFields = (d: LineDraft) => ({ title: d.title.trim(), details: d.details.trim() || null, due_at: d.due ? dayjs(d.due).toISOString() : null,
  fixed_time: !!d.due && d.fixed_time, estimate_minutes: d.estimate_minutes === '' ? null : d.estimate_minutes, priority: d.priority });
// A native date-and-time field works in the floating window too (no popover in another document).
const toLocalInput = (iso: string | null | undefined) => (iso ? dayjs(iso).format('YYYY-MM-DDTHH:mm') : '');

export interface LineSource { source: AgendaSource | 'text'; id?: string | null; label?: string | null; text?: string | null; path?: string | null }

async function propose(src: LineSource): Promise<{ draft: LineDraft; question: string | null }> {
  const { data, error } = await supabase.functions.invoke('agenda-ai', {
    body: { action: 'propose', source: src.source, id: src.id ?? null, label: src.label ?? null, text: src.text ?? null, now: new Date().toISOString() },
  });
  if (error || !data?.title) throw new Error(error?.message ?? 'ה-AI לא הציע שורה');
  return {
    draft: { title: data.title, details: data.details ?? '', due: toLocalInput(data.due_at), fixed_time: !!data.due_at && (!!data.fixed_time || looksLikeMeeting(data.title)),
      estimate_minutes: data.estimate_minutes ?? '', priority: data.priority ?? 'medium' },
    question: data.question ?? null,
  };
}

export async function insertLine(d: LineDraft, src: LineSource) {
  const kind: AgendaSource = src.source === 'text' ? 'manual' : src.source;
  return must(await supabase.from('agenda_items').insert({
    ...lineFields(d),
    source_kind: kind, source_id: kind === 'manual' ? null : src.id ?? null,
    source_label: kind === 'manual' ? null : src.label?.slice(0, 300) || null, source_path: kind === 'manual' ? null : sourcePath(src),
  }).select('id'));
}

/** The line to approve: what the AI proposed (or the label), editable. Inline, so it works in a
 *  modal and inside the floating window alike. */
export function LineEditor({ src, item, ai = true, compact = false, onDone, onCancel }: { src: LineSource; item?: AgendaItem; ai?: boolean; compact?: boolean; onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<LineDraft | null>(item ? draftOf(item) : ai ? null : emptyDraft(src.text ?? src.label ?? ''));
  const [question, setQuestion] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!ai || item) return;
    let live = true;
    propose(src).then((r) => { if (live) { setDraft(r.draft); setQuestion(r.question); } })
      .catch((e) => { if (live) { setFailed((e as Error).message); setDraft(emptyDraft(src.text ?? src.label ?? '')); } });
    return () => { live = false; };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!draft) return <Group gap="xs" p="sm"><Loader size="sm" /><Text size="sm">ה-AI מכין שורה לסדר היום…</Text></Group>;
  const set = (p: Partial<LineDraft>) => setDraft({ ...draft, ...p });
  async function save() {
    if (!draft?.title.trim()) return;
    setBusy(true);
    try {
      if (item) must(await supabase.from('agenda_items').update(lineFields(draft)).eq('id', item.id).select('id'));
      else await insertLine(draft, src);
      await qc.invalidateQueries({ queryKey: KEY });
      notifications.show({ color: 'teal', message: item ? 'נשמר' : 'נוסף לסדר היום' });
      onDone();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
  }
  return (
    <Stack gap={compact ? 6 : 'sm'}>
      {failed && <Alert color="yellow" p="xs"><Text size="xs">ה-AI לא זמין כרגע ({failed}). אפשר למלא בעצמך.</Text></Alert>}
      {question && <Alert color="violet" p="xs" icon={<IconSparkles size={16} />}><Text size="sm">{question}</Text></Alert>}
      <TextInput label={compact ? undefined : 'מה לעשות'} placeholder="מה לעשות" value={draft.title} data-autofocus size={compact ? 'xs' : 'sm'}
        onChange={(e) => set({ title: e.currentTarget.value })} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
      <Textarea label={compact ? undefined : 'פרטים'} placeholder="פרטים (לא חובה)" autosize minRows={compact ? 1 : 2} maxRows={6} value={draft.details} size={compact ? 'xs' : 'sm'}
        onChange={(e) => set({ details: e.currentTarget.value })} />
      <Group gap="xs" align="flex-end" wrap="wrap">
        <TextInput type="datetime-local" label="מתי" size="xs" w={190} value={draft.due} onChange={(e) => set({ due: e.currentTarget.value })} />
        <NumberInput label="כמה זמן (דק׳)" size="xs" w={110} min={1} max={1440} value={draft.estimate_minutes} onChange={(v) => set({ estimate_minutes: typeof v === 'number' ? v : '' })} />
      </Group>
      {draft.due && <SegmentedControl size="xs" value={draft.fixed_time ? 'start' : 'end'} onChange={(v) => set({ fixed_time: v === 'start' })}
        data={[{ value: 'start', label: 'מתחיל בשעה הזו (פגישה)' }, { value: 'end', label: 'צריך להסתיים עד' }]} />}
      <SegmentedControl size="xs" value={draft.priority} onChange={(v) => set({ priority: v as AgendaPriority })}
        data={[{ value: 'high', label: 'דחוף' }, { value: 'medium', label: 'רגיל' }, { value: 'low', label: 'יכול לחכות' }]} />
      <Group justify="flex-end" gap="xs">
        <Button size="xs" variant="default" onClick={onCancel}>ביטול</Button>
        <Button size="xs" onClick={save} loading={busy} disabled={!draft.title.trim()} leftSection={<IconCheck size={14} />}>{item ? 'שמירה' : 'אישור והוספה'}</Button>
      </Group>
    </Stack>
  );
}

export function AgendaLineModal({ opened, onClose, src }: { opened: boolean; onClose: () => void; src: LineSource }) {
  return (
    <Modal opened={opened} onClose={onClose} title={<Group gap={6}><IconSparkles size={18} color="var(--mantine-color-violet-6)" /><Text fw={600}>הוספה לסדר היום</Text></Group>} size="md">
      {opened && <LineEditor src={src} onDone={onClose} onCancel={onClose} />}
    </Modal>
  );
}

/** "הוסף לסדר יום" on a task, a chat or a note. Marked when the item is already on the agenda. */
export function AddToAgendaButton({ src, variant = 'button' }: { src: LineSource; variant?: 'button' | 'icon' }) {
  const [open, setOpen] = useState(false);
  const agenda = useAgenda();
  const already = !!src.id && (agenda.data ?? []).some((i) => i.source_id === src.id && !i.done_at);
  const label = already ? 'כבר בסדר היום · להוסיף עוד שורה' : 'הוסף לסדר יום';
  return (
    <>
      {variant === 'icon'
        ? <Tooltip label={label}><ActionIcon variant="subtle" color={already ? 'teal' : 'violet'} onClick={() => setOpen(true)} aria-label="הוסף לסדר יום">
            {already ? <IconCalendarCheck size={18} /> : <IconCalendarPlus size={18} />}</ActionIcon></Tooltip>
        : <Button size="xs" variant="light" color={already ? 'teal' : 'violet'} leftSection={already ? <IconCalendarCheck size={14} /> : <IconCalendarPlus size={14} />} onClick={() => setOpen(true)}>
            {already ? 'בסדר היום' : 'הוסף לסדר יום'}</Button>}
      <AgendaLineModal opened={open} onClose={() => setOpen(false)} src={src} />
    </>
  );
}

// ---- The checklist --------------------------------------------------------------------------

async function patch(id: string, fields: Partial<AgendaItem>) {
  const { error } = await supabase.from('agenda_items').update(fields).eq('id', id);
  if (error) notifications.show({ color: 'red', message: error.message });
}

const timeOf = (r: Ranked) => {
  if (!r.item.due_at) return null;
  const d = dayjs(r.item.due_at);
  return d.isSame(dayjs(), 'day') ? d.format('HH:mm') : d.isSame(dayjs().add(1, 'day'), 'day') ? `מחר ${d.format('HH:mm')}` : d.format('DD.MM HH:mm');
};

/** "המשך אחר כך" (decision 295): where I stopped, and when to go on. The line stays open. */
function ContinueEditor({ item, compact, onDone }: { item: AgendaItem; compact: boolean; onDone: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [when, setWhen] = useState<ContinueWhen>('none');
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    await patch(item.id, continueLater(item, new Date(), note, when, custom));
    await qc.invalidateQueries({ queryKey: KEY });
    setBusy(false);
    notifications.show({ color: 'teal', message: 'נשמר. השורה נשארת בסדר היום' });
    onDone();
  }
  return (
    <Paper withBorder p="xs" mt={6} bg="white">
      <Stack gap={6}>
        <Text size="xs" fw={600}>המשך אחר כך: {item.title}</Text>
        <Textarea size="xs" autosize minRows={1} maxRows={4} placeholder="איפה עצרתי / מה נשאר (לא חובה)" value={note} data-autofocus
          onChange={(e) => setNote(e.currentTarget.value)} />
        <SegmentedControl size="xs" value={when} onChange={(v) => setWhen(v as ContinueWhen)} fullWidth={compact}
          data={[{ value: 'none', label: 'בלי שעה' }, { value: 'hour', label: 'בעוד שעה' }, { value: 'tomorrow', label: 'מחר 9:00' }, { value: 'custom', label: 'שעה אחרת' }]} />
        {when === 'custom' && <TextInput type="datetime-local" size="xs" w={200} value={custom} onChange={(e) => setCustom(e.currentTarget.value)} />}
        <Group justify="flex-end" gap="xs">
          <Button size="compact-xs" variant="default" onClick={onDone}>ביטול</Button>
          <Button size="compact-xs" color="orange" loading={busy} disabled={when === 'custom' && !custom} onClick={save}>שמירה</Button>
        </Group>
      </Stack>
    </Paper>
  );
}

interface Plan { now_id: string | null; reason: string; next: { id: string; note: string }[]; tip: string | null }

/** The agenda: the line to do now on top, then the rest, the quick add, and what was done today.
 *  `compact` is the floating window: smaller, no modals (nothing that opens in another document). */
export function AgendaBoard({ compact = false, onOpenPath }: { compact?: boolean; onOpenPath?: (path: string) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useAgenda();
  const now = useNow();
  const items = useMemo(() => q.data ?? [], [q.data]);
  const avg = useMemo(() => averageMinutes(items), [items]);
  const ranked = useMemo(() => rankAgenda(items, now, avg.minutes), [items, now, avg.minutes]);
  const done = useMemo(() => doneToday(items, now), [items, now]);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<LineSource & { ai: boolean } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [pausing, setPausing] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editor = (i: AgendaItem) => editingId === i.id && (
    <Paper withBorder p="xs" mt={6} bg="white"><LineEditor compact={compact} item={i} src={{ source: 'text' }} onDone={() => setEditingId(null)} onCancel={() => setEditingId(null)} /></Paper>);
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const open = (path: string) => (onOpenPath ? onOpenPath(path) : navigate(path));

  const quickAdd = async () => {
    const t = text.trim();
    if (!t) return;
    try { await insertLine(emptyDraft(t), { source: 'text' }); setText(''); await refresh(); } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
  };
  const toggle = async (i: AgendaItem) => { await patch(i.id, { done_at: i.done_at ? null : new Date().toISOString() }); await refresh(); };
  const start = async (i: AgendaItem) => { await patch(i.id, { started_at: i.started_at ? null : new Date().toISOString() }); await refresh(); };
  const remove = async (i: AgendaItem) => { const { error } = await supabase.from('agenda_items').delete().eq('id', i.id); if (error) notifications.show({ color: 'red', message: error.message }); await refresh(); };
  async function askAi() {
    setPlanning(true);
    try {
      const { data, error } = await supabase.functions.invoke('agenda-ai', { body: { action: 'plan', agenda: agendaForAi(ranked, now, avg.minutes), now: now.toISOString() } });
      if (error) throw new Error(error.message);
      setPlan(data as Plan);
    } catch (e) { notifications.show({ color: 'red', message: `ה-AI לא ענה: ${(e as Error).message}` }); } finally { setPlanning(false); }
  }
  // The AI's pick goes first while it is still open; otherwise the app's own order.
  const top = (plan?.now_id && ranked.find((r) => r.item.id === plan.now_id)) || ranked[0];
  const rest = ranked.filter((r) => r !== top);
  const noteOf = (id: string) => plan?.next.find((n) => n.id === id)?.note;

  const sourceLink = (i: AgendaItem) => {
    const path = i.source_path;
    if (!path) return null;
    return <Text size="xs" c="dimmed" component="span" style={{ cursor: 'pointer', textDecoration: 'underline dotted' }} onClick={() => open(path)}>
      {SOURCE_HE[i.source_kind]}{i.source_label ? `: ${i.source_label}` : ''} <IconExternalLink size={11} style={{ verticalAlign: 'middle' }} /></Text>;
  };

  const row = (r: Ranked) => (
    <Group key={r.item.id} gap="xs" wrap="nowrap" align="flex-start" py={4} style={{ borderBottom: '1px solid var(--mantine-color-gray-2)' }}>
      <Checkbox mt={2} size={compact ? 'xs' : 'sm'} checked={false} onChange={() => toggle(r.item)} aria-label="בוצע" />
      <Box style={{ flex: 1, minWidth: 0 }}>
        <Group gap={6} wrap="wrap">
          <Text size={compact ? 'xs' : 'sm'} fw={r.item.started_at ? 700 : 500} style={{ overflowWrap: 'anywhere' }}>{r.item.title}</Text>
          {timeOf(r) && <Badge size="xs" variant="light" color={URGENCY[r.urgency].color}>{r.item.fixed_time ? '🕑 מתחיל ' : 'עד '}{timeOf(r)}</Badge>}
          {r.item.priority === 'high' && <Badge size="xs" color="red" variant="dot">דחוף</Badge>}
          {r.item.started_at && <Badge size="xs" color="teal" variant="light">בעבודה</Badge>}
        </Group>
        {(r.reason || noteOf(r.item.id)) && <Text size="xs" c={r.urgency === 'now' || r.urgency === 'overdue' ? 'red.7' : 'dimmed'}>{noteOf(r.item.id) ?? r.reason}</Text>}
        {!compact && r.item.details && <Text size="xs" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>{r.item.details}</Text>}
        {sourceLink(r.item)}
        {pausing === r.item.id && <ContinueEditor item={r.item} compact={compact} onDone={() => setPausing(null)} />}
        {editor(r.item)}
      </Box>
      <Group gap={0} wrap="nowrap">
        <ActionIcon size="sm" variant="subtle" color={r.item.started_at ? 'teal' : 'gray'} onClick={() => start(r.item)} aria-label="התחלתי" title={r.item.started_at ? 'ביטול התחלה' : 'התחלתי (למדידת הזמן)'}><IconPlayerPlay size={14} /></ActionIcon>
        <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setEditingId(editingId === r.item.id ? null : r.item.id)} aria-label="עריכה" title="עריכה"><IconPencil size={14} /></ActionIcon>
        <ActionIcon size="sm" variant="subtle" color="orange" onClick={() => setPausing(pausing === r.item.id ? null : r.item.id)} aria-label="המשך אחר כך" title="עבדתי על זה, אמשיך אחר כך"><IconPlayerPause size={14} /></ActionIcon>
        <ActionIcon size="sm" variant="subtle" color="red" onClick={() => remove(r.item)} aria-label="מחיקה" title="מחיקה"><IconTrash size={14} /></ActionIcon>
      </Group>
    </Group>
  );

  return (
    <Stack gap={compact ? 'xs' : 'md'}>
      {top ? (
        <Paper p={compact ? 'xs' : 'md'} radius="md" withBorder style={{ borderColor: 'var(--mantine-color-violet-4)', background: 'var(--mantine-color-violet-0)' }}>
          <Group justify="space-between" wrap="nowrap" align="flex-start">
            <Box style={{ minWidth: 0 }}>
              <Text size="xs" c="violet.8" fw={700}>עכשיו</Text>
              <Text fw={700} size={compact ? 'sm' : 'lg'} style={{ overflowWrap: 'anywhere' }}>{top.item.title}</Text>
              <Group gap={6}>
                {timeOf(top) && <Badge size="sm" variant="light" color={URGENCY[top.urgency].color}>{top.item.fixed_time ? '🕑 מתחיל ' : 'עד '}{timeOf(top)}</Badge>}
                {top.item.estimate_minutes && <Badge size="sm" variant="light" color="gray">~{fmtMinutes(top.item.estimate_minutes)}</Badge>}
              </Group>
              {plan?.now_id === top.item.id ? <Text size="xs" c="violet.9" mt={4}>✨ {plan.reason}</Text> : top.reason && <Text size="xs" c="dimmed" mt={4}>{top.reason}</Text>}
              {!compact && top.item.details && <Text size="sm" mt={4} style={{ whiteSpace: 'pre-wrap' }}>{top.item.details}</Text>}
              {sourceLink(top.item)}
            </Box>
            <Stack gap={4}>
              <Button size="compact-sm" color="teal" leftSection={<IconCheck size={14} />} onClick={() => toggle(top.item)}>בוצע</Button>
              <Button size="compact-sm" variant={top.item.started_at ? 'filled' : 'light'} color="violet" leftSection={<IconPlayerPlay size={14} />} onClick={() => start(top.item)}>
                {top.item.started_at ? 'בעבודה' : 'התחלתי'}</Button>
              <Button size="compact-sm" variant="subtle" color="gray" leftSection={<IconPencil size={14} />} onClick={() => setEditingId(editingId === top.item.id ? null : top.item.id)}>עריכה</Button>
              <Button size="compact-sm" variant="light" color="orange" leftSection={<IconPlayerPause size={14} />} onClick={() => setPausing(pausing === top.item.id ? null : top.item.id)}>המשך אחר כך</Button>
            </Stack>
          </Group>
          {pausing === top.item.id && <ContinueEditor item={top.item} compact={compact} onDone={() => setPausing(null)} />}
          {editor(top.item)}
        </Paper>
      ) : q.isLoading ? <Loader size="sm" /> : <Text c="dimmed" size="sm">סדר היום ריק. מה הדבר הבא?</Text>}

      {plan?.tip && <Alert color="violet" p="xs" icon={<IconSparkles size={16} />} withCloseButton onClose={() => setPlan({ ...plan, tip: null })}><Text size="xs">{plan.tip}</Text></Alert>}

      {editing ? (
        <Paper withBorder p="xs"><LineEditor compact={compact} ai={editing.ai} src={editing} onDone={() => { setEditing(null); setText(''); }} onCancel={() => setEditing(null)} /></Paper>
      ) : (
        <Group gap={4} wrap="nowrap">
          <TextInput style={{ flex: 1 }} size="xs" placeholder="להוסיף לסדר היום… (Enter)" value={text}
            onChange={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') quickAdd(); }} />
          <Tooltip label="ה-AI יבין מתי ולכמה זמן, ותאשר לפני שמוסיפים" disabled={compact}>
            <ActionIcon size="lg" variant="light" color="violet" disabled={!text.trim()} onClick={() => setEditing({ source: 'text', text: text.trim(), ai: true })} aria-label="הוספה עם AI"><IconSparkles size={16} /></ActionIcon>
          </Tooltip>
          <Tooltip label="הוספה עם שעה, משך ועדיפות" disabled={compact}>
            <ActionIcon size="lg" variant="default" onClick={() => setEditing({ source: 'text', text: text.trim(), ai: false })} aria-label="הוספה מפורטת"><IconCalendarPlus size={16} /></ActionIcon>
          </Tooltip>
        </Group>
      )}

      {rest.length > 0 && <Box>{rest.map(row)}</Box>}

      <Group justify="space-between" gap="xs">
        <Text size="xs" c="dimmed">
          זמן ממוצע למשימה: {fmtMinutes(avg.minutes)}{avg.basis === 'history' ? ` (לפי ${avg.count} שסיימת)` : avg.basis === 'estimates' ? ' (לפי ההערכות)' : ' (ברירת מחדל, עד שיצטברו משימות עם "התחלתי")'}
        </Text>
        <Group gap={4}>
          {done.length > 0 && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setShowDone(!showDone)}>בוצעו היום: {done.length}</Button>}
          <Button size="compact-xs" variant="light" color="violet" leftSection={<IconSparkles size={12} />} loading={planning} disabled={!ranked.length} onClick={askAi}>מה עכשיו?</Button>
        </Group>
      </Group>
      {showDone && done.map((i) => (
        <Group key={i.id} gap="xs" wrap="nowrap">
          <Checkbox size="xs" checked onChange={() => toggle(i)} aria-label="החזרה לפתוחות" />
          <Text size="xs" td="line-through" c="dimmed" style={{ flex: 1 }}>{i.title}</Text>
          <Text size="xs" c="dimmed">{dayjs(i.done_at).format('HH:mm')}</Text>
        </Group>
      ))}
    </Stack>
  );
}

// ---- The floating window --------------------------------------------------------------------
// Document Picture-in-Picture (Chrome and Edge on a computer): a small window that stays above
// every other window, also outside the browser, while the office tab is open. The board inside it
// is part of the same app (same data, same session). Where it is not supported, a small separate
// window of /agenda/mini, which can also be installed as an app or added to the phone's home screen.

interface FloatCtx { open: () => void; close: () => void; isOpen: boolean; supported: boolean }
const Ctx = createContext<FloatCtx | null>(null);
export const useAgendaFloat = () => useContext(Ctx);

export function openMiniWindow() {
  window.open('/agenda/mini', 'agenda-mini', 'popup,width=380,height=620');
}

export function AgendaFloatProvider({ children }: { children: ReactNode }) {
  const [win, setWin] = useState<Window | null>(null);
  const navigate = useNavigate();
  const pip = (window as unknown as { documentPictureInPicture?: { requestWindow: (o: { width: number; height: number }) => Promise<Window> } }).documentPictureInPicture;
  const open = useCallback(async () => {
    if (!pip) { openMiniWindow(); return; }
    if (win) { win.focus(); return; }
    try {
      const w = await pip.requestWindow({ width: 380, height: 600 });
      // The app's styles and the page's direction, so that it looks the same.
      for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) w.document.head.appendChild(node.cloneNode(true));
      for (const a of document.documentElement.attributes) w.document.documentElement.setAttribute(a.name, a.value);
      w.document.title = 'סדר יום';
      w.document.body.style.margin = '0';
      w.document.body.style.background = 'var(--mantine-color-body)';
      w.addEventListener('pagehide', () => setWin(null));
      setWin(w);
    } catch { openMiniWindow(); }
  }, [pip, win]);
  const close = useCallback(() => { win?.close(); setWin(null); }, [win]);
  // A link in the floating window opens in the office tab.
  const openPath = useCallback((path: string) => { navigate(path); window.focus(); }, [navigate]);
  return (
    <Ctx.Provider value={{ open, close, isOpen: !!win, supported: !!pip }}>
      {children}
      {win && createPortal(
        <Box p="xs" dir="rtl">
          <Group justify="space-between" mb={6}><Text fw={700} size="sm">סדר יום</Text><Text size="xs" c="dimmed">{dayjs().format('DD.MM')}</Text></Group>
          <AgendaBoard compact onOpenPath={openPath} />
        </Box>, win.document.body)}
    </Ctx.Provider>
  );
}
