import { ActionIcon, Alert, Badge, Box, Button, Checkbox, CloseButton, Group, Loader, Menu, Modal, NumberInput, Paper, Progress, SegmentedControl, Stack, Text, TextInput, Textarea, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowsMaximize, IconArrowsMinimize, IconCalendarCheck, IconCalendarEvent, IconCalendarPlus, IconCheck, IconDotsVertical, IconExternalLink, IconPencil, IconPinnedOff, IconPlus, IconSubtask, IconPlayerPause, IconPlayerPlay, IconSparkles, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { agendaForAi, averageMinutes, planMinutes, PLAN_MIN_MEASURED, continueLater, doneToday, looksLikeMeeting, splitPauses, fmtMinutes, rankAgenda, type AgendaItem, type AgendaPriority, type AgendaSource, type ContinueWhen, type Ranked } from '../lib/agenda';
import { usePlanSettings } from '../lib/agendaSettings';
import { useCalendarToAgenda } from '../lib/calendarData';
import { must, supabase } from '../lib/supabase';
import { TaskContextView, useAgendaTaskContext } from './AgendaTaskContext';
import { useMe } from './ManualTopics';

// The personal agenda (decision 294): each employee's own checklist, ranked so that the line to do
// now is on top. Lines come by hand, or from a task, a chat or a note through the AI, which
// proposes the line; the person edits and approves it.

const KEY = ['agenda'];
const COLS = 'id, title, details, due_at, fixed_time, estimate_minutes, priority, source_kind, source_id, source_label, source_path, started_at, done_at, created_at, worked_minutes, occurs_on, time_set, planned_at';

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
const SOURCE_HE: Record<AgendaSource, string> = { manual: '', task: 'משימה', chat: 'שיחה', note: 'פתק', calendar: 'יומן צוות' };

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
  // A calendar line whose event I wrote (and that does not repeat): the new hour can move the event
  // for everyone (decision 314). Otherwise a new hour stays on my agenda only.
  const me = useMe();
  const ev = useQuery({
    queryKey: ['calendar', 'event', item?.source_id], enabled: item?.source_kind === 'calendar' && !!item.source_id,
    queryFn: async () => must(await supabase.from('calendar_events').select('id, created_by, repeat, starts_at, ends_at').eq('id', item!.source_id!).maybeSingle()) as
      { id: string; created_by: string | null; repeat: string; starts_at: string; ends_at: string } | null,
  });
  const canMove = !!ev.data && ev.data.created_by === me && ev.data.repeat === 'none';
  const [moveEvent, setMoveEvent] = useState(true);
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
      if (item) {
        const f = lineFields(draft);
        const moved = f.due_at !== item.due_at || f.estimate_minutes !== item.estimate_minutes;
        if (item.source_kind === 'calendar' && canMove && moveEvent && moved && f.due_at) {
          const length = (f.estimate_minutes ?? Math.round((Date.parse(ev.data!.ends_at) - Date.parse(ev.data!.starts_at)) / 60000)) * 60000;
          must(await supabase.from('calendar_events').update({ starts_at: f.due_at, ends_at: new Date(Date.parse(f.due_at) + length).toISOString() }).eq('id', ev.data!.id).select('id'));
          must(await supabase.from('agenda_items').update({ ...f, occurs_on: dayjs(f.due_at).format('YYYY-MM-DD'),
            source_path: `/calendar?e=${ev.data!.id}&d=${dayjs(f.due_at).format('YYYY-MM-DD')}` }).eq('id', item.id).select('id'));
          // The event moved too, so the line follows the event again.
          must(await supabase.from('agenda_items').update({ time_set: false }).eq('id', item.id).select('id'));
          qc.invalidateQueries({ queryKey: ['calendar'] });
        } else must(await supabase.from('agenda_items').update(f).eq('id', item.id).select('id'));
      } else await insertLine(draft, src);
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
      {item?.source_kind === 'calendar' && (canMove
        ? <Checkbox size="xs" label="להזיז גם ביומן הצוות (אתה כתבת את האירוע)" checked={moveEvent} onChange={(e) => setMoveEvent(e.currentTarget.checked)} />
        : <Text size="xs" c="dimmed">שעה חדשה כאן תשתנה רק בסדר היום שלך, לא ביומן הצוות.</Text>)}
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
  // The note stays on the agenda; on a task's line it can also go to the task, as a reply that
  // everyone on the task sees (decision 310).
  const [toTask, setToTask] = useState(false);
  const isTask = item.source_kind === 'task' && !!item.source_id;
  async function save() {
    setBusy(true);
    await patch(item.id, continueLater(item, new Date(), note, when, custom));
    if (isTask && toTask && note.trim()) {
      const { error } = await supabase.from('office_task_events').insert({ task_id: item.source_id, kind: 'reply', body: `⏸ עבדתי על זה, אמשיך אחר כך: ${note.trim()}` });
      if (error) notifications.show({ color: 'red', message: `העדכון לא נכנס למשימה: ${error.message}` });
      else await qc.invalidateQueries({ queryKey: ['office-task-events', item.source_id] });
    }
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
        {isTask && <Checkbox size="xs" label="גם לעדכן במשימה (כולם במשימה יראו את ההערה)" checked={toTask} disabled={!note.trim()} onChange={(e) => setToTask(e.currentTarget.checked)} />}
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
  const me = useMe();
  // My team events of the coming week come in as lines (decision 314).
  const cal = useCalendarToAgenda(me);
  const items = useMemo(() => q.data ?? [], [q.data]);
  // A task's line shows the task's whole context (decision 321).
  const taskCtx = useAgendaTaskContext(items);
  const planSet = usePlanSettings();
  const plan_ = planMinutes(items, planSet.data);
  const avg = useMemo(() => averageMinutes(items), [items]);
  const ranked = useMemo(() => rankAgenda(items, now, avg.minutes), [items, now, avg.minutes]);
  const done = useMemo(() => doneToday(items, now), [items, now]);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<LineSource & { ai: boolean } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [showLater, setShowLater] = useState(false);
  const [pausing, setPausing] = useState<string | null>(null);
  const [pastOpen, setPastOpen] = useState<string | null>(null);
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
  // A task's line closes, reopens or starts the task too (decision 310): the tasks card refreshes.
  const synced = (i: AgendaItem) => i.source_kind === 'task' && qc.invalidateQueries({ queryKey: ['office-tasks'] });
  const toggle = async (i: AgendaItem) => { await patch(i.id, { done_at: i.done_at ? null : new Date().toISOString() }); await refresh(); synced(i); };
  const start = async (i: AgendaItem) => { await patch(i.id, { started_at: i.started_at ? null : new Date().toISOString() }); await refresh(); synced(i); };
  const remove = async (i: AgendaItem) => { const { error } = await supabase.from('agenda_items').delete().eq('id', i.id); if (error) notifications.show({ color: 'red', message: error.message }); await refresh(); };
  async function askAi() {
    setPlanning(true);
    try {
      const { data, error } = await supabase.functions.invoke('agenda-ai', { body: { action: 'plan', agenda: agendaForAi(ranked, now, avg.minutes), now: now.toISOString() } });
      if (error) throw new Error(error.message);
      setPlan(data as Plan);
    } catch (e) { notifications.show({ color: 'red', message: `ה-AI לא ענה: ${(e as Error).message}` }); } finally { setPlanning(false); }
  }
  // A checklist, not a calendar (decision 299): one list of checkboxes in the app's order, the first
  // one marked "now"; lines set for the coming days folded away; what was done today stays below,
  // struck through. The AI's pick goes first while it is open.
  const pick = (plan?.now_id && ranked.find((r) => r.item.id === plan.now_id)) || null;
  const ordered = pick ? [pick, ...ranked.filter((r) => r !== pick)] : ranked;
  const list = ordered.filter((r) => r.urgency !== 'later');
  const later = ordered.filter((r) => r.urgency === 'later');
  const noteOf = (id: string) => (plan?.now_id === id ? plan.reason : plan?.next.find((n) => n.id === id)?.note);
  const total = list.length + done.length;

  const sourceLink = (i: AgendaItem) => {
    const path = i.source_path;
    if (!path) return null;
    return <Text size="xs" c="dimmed" component="span" style={{ cursor: 'pointer', textDecoration: 'underline dotted' }} onClick={() => open(path)}>
      {SOURCE_HE[i.source_kind]}{i.source_label ? `: ${i.source_label}` : ''} <IconExternalLink size={11} style={{ verticalAlign: 'middle' }} /></Text>;
  };
  // A time is a quiet note on the line; it turns red only when it is close.
  const timeNote = (r: Ranked) => {
    const t = timeOf(r);
    if (!t) return null;
    const hot = r.urgency === 'now' || r.urgency === 'overdue';
    return <Text span size="xs" c={hot ? 'red.7' : 'dimmed'} fw={hot ? 600 : 400}>{r.item.fixed_time ? `ב-${t}` : `עד ${t}`}</Text>;
  };

  const row = (r: Ranked, first: boolean) => {
    const note = noteOf(r.item.id) ?? (first || r.urgency === 'now' || r.urgency === 'overdue' || r.urgency === 'soon' ? r.reason : '');
    return (
      <Box key={r.item.id} py={compact ? 4 : 8} px={6} style={{
        borderBottom: '1px solid var(--mantine-color-gray-2)',
        ...(first ? { background: 'var(--mantine-color-violet-0)', borderInlineStart: '3px solid var(--mantine-color-violet-5)', borderRadius: 4 } : {}),
      }}>
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <Checkbox mt={2} size={compact ? 'sm' : 'md'} radius="xl" color="teal" checked={false} onChange={() => toggle(r.item)} aria-label="בוצע" />
          <Box style={{ flex: 1, minWidth: 0 }}>
            <Text size={compact ? 'sm' : 'md'} fw={first || r.item.started_at ? 600 : 400} style={{ overflowWrap: 'anywhere' }}>
              {r.item.priority === 'high' && <Text span c="red.7" fw={700}>! </Text>}{r.item.title}
            </Text>
            <Group gap={8} wrap="wrap">
              {first && <Badge size="xs" color="violet" variant="filled">עכשיו</Badge>}
              {r.item.started_at && <Badge size="xs" color="teal" variant="light">בעבודה</Badge>}
              {timeNote(r)}
              {r.item.planned_at && <Text span size="xs" c="violet.7">📌 ביומן ב-{dayjs(r.item.planned_at).format(dayjs(r.item.planned_at).isSame(dayjs(), 'day') ? 'HH:mm' : 'DD.MM HH:mm')}</Text>}
              {note && <Text span size="xs" c={plan && noteOf(r.item.id) ? 'violet.8' : 'dimmed'}>{plan && noteOf(r.item.id) ? '✨ ' : ''}{note}</Text>}
              {sourceLink(r.item)}
            </Group>
            {r.item.source_kind === 'task' && r.item.source_id && taskCtx.data?.get(r.item.source_id)
              && <TaskContextView ctx={taskCtx.data.get(r.item.source_id)!} compact={compact} open={open} startOpen={first && !compact} />}
            {!compact && first && splitPauses(r.item.details).text && <Text size="xs" c="dimmed" mt={2} style={{ whiteSpace: 'pre-wrap' }}>{splitPauses(r.item.details).text}</Text>}
            {/* The last "continue later" note, small, on every line (decision 300); all of them in the edit form. */}
            {splitPauses(r.item.details).last && <Text size="xs" c="orange.8" mt={2} style={{ overflowWrap: 'anywhere' }}>
              {splitPauses(r.item.details).last}
              {/* "+N קודמות" opens the earlier notes, with a close button (decision 327). */}
              {splitPauses(r.item.details).count > 1 && pastOpen !== r.item.id && <Text span size="xs" c="orange.7" ms={4}
                style={{ cursor: 'pointer', textDecoration: 'underline dotted' }} onClick={() => setPastOpen(r.item.id)}>(+{splitPauses(r.item.details).count - 1} קודמות)</Text>}</Text>}
            {pastOpen === r.item.id && <Paper withBorder p={6} mt={4} bg="orange.0">
              <Group justify="space-between" mb={2} wrap="nowrap">
                <Text size="xs" fw={600} c="orange.9">הערות קודמות ({splitPauses(r.item.details).earlier.length})</Text>
                <CloseButton size="xs" aria-label="סגירה" onClick={() => setPastOpen(null)} />
              </Group>
              {splitPauses(r.item.details).earlier.map((p, k) => <Text key={k} size="xs" c="orange.8" style={{ overflowWrap: 'anywhere' }}>{p}</Text>)}
            </Paper>}
            {pausing === r.item.id && <ContinueEditor item={r.item} compact={compact} onDone={() => setPausing(null)} />}
            {editor(r.item)}
          </Box>
          <Menu position="bottom-end" withinPortal={false} shadow="md">
            <Menu.Target><ActionIcon size="sm" variant="subtle" color="gray" aria-label="פעולות"><IconDotsVertical size={16} /></ActionIcon></Menu.Target>
            <Menu.Dropdown>
              <Menu.Item leftSection={<IconPlayerPlay size={14} />} onClick={() => start(r.item)}>{r.item.started_at ? 'ביטול "התחלתי"' : 'התחלתי (מודד זמן)'}</Menu.Item>
              <Menu.Item leftSection={<IconPlayerPause size={14} />} color="orange" onClick={() => setPausing(r.item.id)}>המשך אחר כך</Menu.Item>
              <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => setEditingId(r.item.id)}>עריכה</Menu.Item>
              {r.item.source_kind === 'task' && r.item.source_id
                ? <Menu.Item leftSection={<IconCalendarEvent size={14} />} onClick={() => open(`/calendar?task=${r.item.source_id}`)}>לקבוע ביומן הצוות</Menu.Item>
                : r.item.source_kind !== 'calendar' && r.item.due_at && r.item.fixed_time
                  && <Menu.Item leftSection={<IconCalendarEvent size={14} />} onClick={() => open(`/calendar?line=${r.item.id}`)}>להוסיף ליומן הצוות</Menu.Item>}
              {(r.item.source_kind === 'manual' || r.item.source_kind === 'chat' || r.item.source_kind === 'note')
                && <Menu.Item leftSection={<IconSubtask size={14} />} onClick={() => open(`/tasks?from_line=${r.item.id}`)}>להפוך למשימה בכרטיס המשימות</Menu.Item>}
              {r.item.planned_at && <Menu.Item leftSection={<IconPinnedOff size={14} />} onClick={async () => { await patch(r.item.id, { planned_at: null }); await refresh(); }}>
                ביטול הנעיצה ביומן</Menu.Item>}
              <Menu.Item leftSection={<IconTrash size={14} />} color="red" onClick={() => remove(r.item)}>
                {r.item.source_kind === 'calendar' ? 'הסרה מסדר היום (נשאר ביומן)' : 'מחיקה'}</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
      </Box>
    );
  };

  return (
    <Stack gap={compact ? 6 : 'sm'}>
      {editing ? (
        <Paper withBorder p="xs"><LineEditor compact={compact} ai={editing.ai} src={editing} onDone={() => { setEditing(null); setText(''); }} onCancel={() => setEditing(null)} /></Paper>
      ) : (
        <Group gap={4} wrap="nowrap">
          <TextInput style={{ flex: 1 }} size={compact ? 'xs' : 'sm'} leftSection={<IconPlus size={16} />} placeholder="משימה חדשה… (Enter)" value={text}
            onChange={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') quickAdd(); }} />
          <Tooltip label="ה-AI יבין מתי ולכמה זמן, ותאשר לפני שמוסיפים" disabled={compact}>
            <ActionIcon size={compact ? 'md' : 'lg'} variant="light" color="violet" disabled={!text.trim()} onClick={() => setEditing({ source: 'text', text: text.trim(), ai: true })} aria-label="הוספה עם AI"><IconSparkles size={16} /></ActionIcon>
          </Tooltip>
          <Tooltip label="הוספה עם שעה, משך ועדיפות" disabled={compact}>
            <ActionIcon size={compact ? 'md' : 'lg'} variant="default" onClick={() => setEditing({ source: 'text', text: text.trim(), ai: false })} aria-label="הוספה מפורטת"><IconCalendarPlus size={16} /></ActionIcon>
          </Tooltip>
        </Group>
      )}

      {total > 0 && (
        <Group gap="xs" wrap="nowrap">
          <Progress value={(done.length / total) * 100} color="teal" size="sm" style={{ flex: 1 }} />
          <Text size="xs" c="dimmed">{done.length}/{total} היום</Text>
        </Group>
      )}

      {cal.absencesToday.length > 0 && <Alert color="orange" p="xs"><Text size="xs">היום: {cal.absencesToday.join(', ')}</Text></Alert>}
      {q.isError && <Alert color="red" p="xs"><Text size="xs">סדר היום לא נטען: {(q.error as Error).message}</Text></Alert>}
      {plan?.tip && <Alert color="violet" p="xs" icon={<IconSparkles size={16} />} withCloseButton onClose={() => setPlan({ ...plan, tip: null })}><Text size="xs">{plan.tip}</Text></Alert>}

      {list.length > 0 ? <Box>{list.map((r, i) => row(r, i === 0))}</Box>
        : q.isLoading ? <Loader size="sm" /> : !q.isError && <Text c="dimmed" size="sm" ta="center" py="sm">{done.length ? 'הכול בוצע להיום ✓' : 'אין משימות. מה הדבר הבא?'}</Text>}

      {done.length > 0 && (
        <Box>
          {done.map((i) => (
            <Group key={i.id} gap="sm" wrap="nowrap" py={3} px={6}>
              <Checkbox size={compact ? 'sm' : 'md'} radius="xl" color="teal" checked onChange={() => toggle(i)} aria-label="החזרה לפתוחות" />
              <Text size={compact ? 'xs' : 'sm'} td="line-through" c="dimmed" style={{ flex: 1 }}>{i.title}</Text>
              <Text size="xs" c="dimmed">{dayjs(i.done_at).format('HH:mm')}</Text>
            </Group>
          ))}
        </Box>
      )}

      {later.length > 0 && (
        <Box>
          <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setShowLater(!showLater)}>{showLater ? '▾' : '▸'} בימים הבאים ({later.length})</Button>
          {showLater && later.map((r) => row(r, false))}
        </Box>
      )}

      <Group justify="space-between" gap="xs">
        <Text size="xs" c="dimmed">
          זמן ממוצע למשימה: {fmtMinutes(avg.minutes)}{avg.basis === 'history' ? ` (לפי ${avg.count} שסיימת)` : avg.basis === 'estimates' ? ' (לפי ההערכות)' : ''}
        </Text>
<Tooltip label="נמדדת משימה שלחצת עליה &quot;התחלתי&quot; ואחר כך סימנת ✓. משנים בהגדרות, בלשונית סדר היום." disabled={compact}>
          <Text size="xs" c="dimmed" style={{ cursor: compact ? undefined : 'pointer' }} onClick={compact ? undefined : () => open('/settings?tab=agenda')}>
            בשיבוץ ביומן: {fmtMinutes(plan_.minutes)} למשימה{plan_.byAverage ? ' (הממוצע שלך)'
              : planSet.data?.use_average !== false ? `, עד ${planSet.data?.min_measured ?? PLAN_MIN_MEASURED} משימות שנמדדו (יש ${plan_.measured})` : ''}</Text>
        </Tooltip>
        <Button size="compact-xs" variant="light" color="violet" leftSection={<IconSparkles size={12} />} loading={planning} disabled={!ranked.length} onClick={askAi}>מה עכשיו?</Button>
      </Group>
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

const SMALL = { width: 320, height: 130 };
const LARGE = { width: 380, height: 600 };

/** The floating window (decision 302): small, with only the line to do now, until the mouse is over
 *  it; then the whole checklist (scrolling inside the window). A browser lets a page resize its
 *  floating window only on a click, so "⤢" makes the window itself bigger, and "⤡" small again. */
function FloatingAgenda({ win, onOpenPath }: { win: Window; onOpenPath: (path: string) => void }) {
  const qc = useQueryClient();
  const q = useAgenda();
  const now = useNow();
  const ranked = useMemo(() => rankAgenda(q.data ?? [], now), [q.data, now]);
  const [hover, setHover] = useState(false);
  const [big, setBig] = useState(false);
  const leave = useRef<number | null>(null);
  const enter = () => { if (leave.current) win.clearTimeout(leave.current); setHover(true); };
  // A short delay, so that moving to a menu or across the edge does not fold the list.
  const out = () => { leave.current = win.setTimeout(() => setHover(false), 600); };
  const resize = () => {
    const to = big ? SMALL : LARGE;
    try { win.resizeTo(to.width, to.height); } catch { /* not allowed: the list still opens on hover */ }
    setBig(!big);
  };
  const top = ranked[0];
  const time = top?.item.due_at ? dayjs(top.item.due_at).format('HH:mm') : null;
  const done = async () => { if (!top) return; await patch(top.item.id, { done_at: new Date().toISOString() }); await qc.invalidateQueries({ queryKey: KEY }); };
  return (
    <Box p="xs" dir="rtl" mih="100vh" onMouseEnter={enter} onMouseLeave={out}>
      <Group justify="space-between" mb={4} wrap="nowrap">
        <Text fw={700} size="xs" c="dimmed">סדר יום · {ranked.length ? `${ranked.length} פתוחות` : 'ריק'}</Text>
        <ActionIcon size="sm" variant="subtle" color="gray" onClick={resize} aria-label={big ? 'הקטנה' : 'הגדלה'} title={big ? 'להקטין את החלון' : 'להגדיל את החלון'}>
          {big ? <IconArrowsMinimize size={14} /> : <IconArrowsMaximize size={14} />}</ActionIcon>
      </Group>
      {hover || big ? <AgendaBoard compact onOpenPath={onOpenPath} /> : top ? (
        <Group gap="xs" wrap="nowrap" align="flex-start">
          <Checkbox mt={2} size="sm" radius="xl" color="teal" checked={false} onChange={done} aria-label="בוצע" />
          <Box style={{ minWidth: 0 }}>
            <Text size="sm" fw={600} lineClamp={2}>{top.item.priority === 'high' && <Text span c="red.7" fw={700}>! </Text>}{top.item.title}</Text>
            <Text size="xs" c={top.urgency === 'now' || top.urgency === 'overdue' ? 'red.7' : 'dimmed'} lineClamp={1}>
              {time ? (top.item.fixed_time ? `ב-${time}` : `עד ${time}`) : 'עכשיו'}{ranked.length > 1 ? ` · ועוד ${ranked.length - 1}` : ''}</Text>
          </Box>
        </Group>
      ) : <Text size="sm" c="dimmed">אין משימות פתוחות ✓</Text>}
    </Box>
  );
}

export function AgendaFloatProvider({ children }: { children: ReactNode }) {
  const [win, setWin] = useState<Window | null>(null);
  const navigate = useNavigate();
  const pip = (window as unknown as { documentPictureInPicture?: { requestWindow: (o: { width: number; height: number }) => Promise<Window> } }).documentPictureInPicture;
  const open = useCallback(async () => {
    if (!pip) { openMiniWindow(); return; }
    if (win) { win.focus(); return; }
    try {
      // Small at first (decision 302): only the line to do now; the whole list on hover.
      const w = await pip.requestWindow({ width: SMALL.width, height: SMALL.height });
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
      {win && createPortal(<FloatingAgenda win={win} onOpenPath={openPath} />, win.document.body)}
    </Ctx.Provider>
  );
}
