import { ActionIcon, Alert, Table, Anchor, Badge, Box, Button, Card, FileButton, Group, Image, Modal, MultiSelect, NumberInput, Paper, SegmentedControl, Select, Stack, Switch, Tabs, Text, Textarea, TextInput, Timeline, Title, Checkbox, Tooltip } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { modals } from '@mantine/modals';
import { AiFollowUp } from '../components/AiFollowUp';
import { AddToAgendaButton } from '../components/Agenda';
import { splitPauses, type AgendaItem } from '../lib/agenda';
import dayjs from 'dayjs';
import { notifications } from '@mantine/notifications';
import { IconCalendarEvent, IconCheck, IconSearch, IconFile, IconFileTypePdf, IconMail, IconPencil, IconPhoto, IconPlus, IconRepeat, IconTrash, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { addDays, DAY_HE, expand, hhmm, startOfDay } from '../lib/calendar';
import { useTaskEvents } from '../lib/calendarData';
import { AddLink, append, LinkedText, useMe } from '../components/ManualTopics';
import { taskPrint, type PrintReply } from '../lib/taskPrint';

// A picture inside the page, so it is there when the page is printed.
const dataUrl = (blob: Blob) => new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => fail(r.error); r.readAsDataURL(blob); });
import { useAccess } from '../lib/access';
import { COUNTRIES, COUNTRY_HE, propertyTitle } from '../lib/format';
import {
  assigneeKey, buildThreads, describeEvent, openBranches, type ThreadNode, FILTER_FIELD_HE, filterTasks, MONTH_HE, nextOccurrence, openByAssignee, PRIORITY_COLOR, PRIORITY_HE, recurrenceText, sortTasks, STATUS_COLOR, STATUS_HE, taskMail, WEEKDAY_HE,
  type Assignee, type FilterField, type OfficeTask, type TaskFilter, type Priority, type Series, type SortKey, type TaskEvent, type TaskLink, type TaskStatus,
} from '../lib/officeTasks';
import { useClients, useContacts, useProperties } from '../lib/queries';
import { must, supabase } from '../lib/supabase';
import { gmailLink, mailtoLink } from '../lib/topicMail';
import { SendMailButton } from '../components/SendMailButton';

// Tasks (SPEC decisions 128–130). Each task is seen only by its author, whoever it is with,
// management and admins; the database enforces it. All of them may answer it. Recurring
// tasks are written once and open a task on each of their dates.

interface Person { user_id: string; display_name: string; email: string | null; client_party_id: string | null }

function usePeople() {
  return useQuery({ queryKey: ['task-people'], queryFn: async () => must(await supabase.rpc('task_people')) as Person[] });
}
export interface TaskCategory { id: string; label: string; position: number }
// The lists kept in Settings: categories and triggers (decisions 129, 130).
export function useLabelList(table: 'task_categories' | 'task_triggers') {
  return useQuery({ queryKey: [table], queryFn: async () => must(await supabase.from(table).select('id, label, position').order('position').order('label')) as TaskCategory[] });
}
export const useTaskCategories = () => useLabelList('task_categories');
function useSeries() {
  return useQuery({ queryKey: ['office-task-series'], queryFn: async () => must(await supabase.from('office_task_series').select('*').order('subject')) as Series[] });
}
function useTasks() {
  return useQuery({
    queryKey: ['office-tasks'],
    queryFn: async () => must(await supabase.from('office_tasks')
      .select('*, office_task_assignees(id, user_id, party_id), office_task_links(id, kind, entity_id, country_code)')
      .order('updated_at', { ascending: false })) as OfficeTask[],
  });
}
function useEvents(taskId: string | null) {
  return useQuery({
    queryKey: ['office-task-events', taskId], enabled: !!taskId,
    queryFn: async () => must(await supabase.from('office_task_events').select('*').eq('task_id', taskId!).order('created_at')) as TaskEvent[],
  });
}

// Names, e-mails and the choices of every list the page needs, in one place.
function useDirectory() {
  const access = useAccess();
  const people = usePeople();
  const clients = useClients();
  const contacts = useContacts();
  const properties = useProperties();
  const cats = useTaskCategories();
  const trigs = useLabelList('task_triggers');
  // Cities and projects a task can be about (decision 213).
  const places = useQuery({
    queryKey: ['task-places'], staleTime: 10 * 60_000,
    queryFn: async () => {
      const [c, p] = await Promise.all([
        supabase.from('cities').select('id, name_he').order('name_he'),
        supabase.from('projects').select('id, name, city:cities(name_he)').order('name'),
      ]);
      return { cities: must(c) as { id: string; name_he: string }[], projects: must(p) as unknown as { id: string; name: string; city: { name_he: string } | null }[] };
    },
  });
  return useMemo(() => {
    const cityName = new Map((places.data?.cities ?? []).map((c) => [c.id, c.name_he]));
    const project = new Map((places.data?.projects ?? []).map((p) => [p.id, p]));
    const users = new Map((people.data ?? []).map((p) => [p.user_id, p]));
    const parties = new Map<string, { name: string; email: string | null }>();
    for (const c of clients.data ?? []) parties.set(c.id, { name: c.display_name, email: c.email ?? null });
    for (const c of contacts.data ?? []) parties.set(c.id, { name: c.display_name, email: c.email ?? null });
    const props = new Map((properties.data ?? []).map((p) => [p.id, propertyTitle(p)]));
    const nameOf = (a: { user_id: string | null; party_id: string | null }) =>
      (a.user_id ? users.get(a.user_id)?.display_name : a.party_id ? parties.get(a.party_id)?.name : null) ?? 'לא ידוע';
    const emailOf = (a: Assignee) => (a.user_id ? users.get(a.user_id)?.email : a.party_id ? parties.get(a.party_id)?.email : null) ?? null;
    const linkName = (l: TaskLink) => l.kind === 'country' ? `מדינה: ${COUNTRY_HE[l.country_code as keyof typeof COUNTRY_HE] ?? l.country_code}`
      : l.kind === 'city' ? `עיר: ${cityName.get(l.entity_id ?? '') ?? ''}`
      : l.kind === 'project' ? `פרויקט: ${project.get(l.entity_id ?? '')?.name ?? ''}`
      : l.kind === 'property' ? `נכס ${props.get(l.entity_id ?? '') ?? ''}` : `${l.kind === 'client' ? 'לקוח' : 'איש קשר'} ${parties.get(l.entity_id ?? '')?.name ?? ''}`;
    const linkPath = (l: TaskLink) => l.kind === 'city' ? `/properties?city=${encodeURIComponent(cityName.get(l.entity_id ?? '') ?? '')}`
      : l.kind === 'project' ? `/properties?project=${encodeURIComponent(project.get(l.entity_id ?? '')?.name ?? '')}`
      : l.kind === 'property' ? `/properties/${l.entity_id}` : l.kind === 'client' ? `/clients/${l.entity_id}` : l.kind === 'contact' ? `/contacts/${l.entity_id}` : null;
    // Who a task can be with: users (staff, management, client users), and clients without a login.
    const staffUsers = (people.data ?? []).filter((p) => !p.client_party_id);
    const clientUsers = (people.data ?? []).filter((p) => p.client_party_id);
    const withLogin = new Set(clientUsers.map((p) => p.client_party_id));
    const assigneeOptions = access.isClient ? [] : [
      { group: 'עובדים והנהלה', items: staffUsers.map((p) => ({ value: `u:${p.user_id}`, label: p.display_name })) },
      { group: 'לקוחות עם כניסה למערכת', items: clientUsers.map((p) => ({ value: `u:${p.user_id}`, label: p.display_name })) },
      { group: 'לקוחות בלי כניסה (מייל בלבד)', items: (clients.data ?? []).filter((c) => !withLogin.has(c.id)).map((c) => ({ value: `p:${c.id}`, label: c.display_name })) },
    ];
    // Who a recurring task's e-mail can also go to: anyone above, and contacts.
    const mailOptions = [...assigneeOptions,
      ...(access.isClient ? [] : [{ group: 'אנשי קשר', items: (contacts.data ?? []).map((c) => ({ value: `p:${c.id}`, label: c.display_name })) }])];
    const linkOptions = [
      { group: 'לקוחות', items: (clients.data ?? []).map((c) => ({ value: `client:${c.id}`, label: c.display_name })) },
      { group: 'נכסים', items: (properties.data ?? []).map((p) => ({ value: `property:${p.id}`, label: propertyTitle(p) })) },
      { group: 'אנשי קשר', items: (contacts.data ?? []).map((c) => ({ value: `contact:${c.id}`, label: c.display_name })) },
      { group: 'מדינות', items: COUNTRIES.map((c) => ({ value: `country:${c}`, label: COUNTRY_HE[c] })) },
      { group: 'ערים', items: (places.data?.cities ?? []).map((c) => ({ value: `city:${c.id}`, label: c.name_he })) },
      { group: 'פרויקטים', items: (places.data?.projects ?? []).map((p) => ({ value: `project:${p.id}`, label: `${p.name}${p.city ? ` (${p.city.name_he})` : ''}` })) },
    ];
    const catList = cats.data ?? [];
    const catLabel = (id: string | null | undefined) => catList.find((c) => c.id === id)?.label ?? null;
    const catRank = (id: string | null | undefined) => { const i = catList.findIndex((c) => c.id === id); return i < 0 ? 9999 : i; };
    const catOptions = catList.map((c) => ({ value: c.id, label: c.label }));
    const trList = trigs.data ?? [];
    const trigLabel = (id: string | null | undefined) => trList.find((c) => c.id === id)?.label ?? null;
    const trigRank = (id: string | null | undefined) => { const i = trList.findIndex((c) => c.id === id); return i < 0 ? 9999 : i; };
    const trigOptions = trList.map((c) => ({ value: c.id, label: c.label }));
    return { nameOf, emailOf, linkName, linkPath, assigneeOptions, mailOptions, linkOptions, users, catLabel, catRank, catOptions, trigLabel, trigRank, trigOptions };
  }, [people.data, clients.data, contacts.data, properties.data, cats.data, trigs.data, places.data, access.isClient]);
}
type Directory = ReturnType<typeof useDirectory>;

const linkValue = (l: TaskLink) => `${l.kind}:${l.entity_id ?? l.country_code}`;
const toLink = (v: string): TaskLink => {
  const [kind, id] = v.split(':') as [TaskLink['kind'], string];
  return kind === 'country' ? { kind, entity_id: null, country_code: id } : { kind, entity_id: id, country_code: null };
};
const toAssignee = (v: string): Assignee => (v.startsWith('u:') ? { user_id: v.slice(2), party_id: null } : { user_id: null, party_id: v.slice(2) });
const PRIORITIES = (Object.keys(PRIORITY_HE) as Priority[]).map((k) => ({ value: k, label: PRIORITY_HE[k] }));
const STATUSES = (Object.keys(STATUS_HE) as TaskStatus[]).map((k) => ({ value: k, label: STATUS_HE[k] }));

// The e-mail to each person a task is with: sent from the system on a press (replies go to
// the sender), or a draft in Gmail or the computer's mail app.
function MailLinks({ task, to, dir, from }: { task: OfficeTask; to: Assignee[]; dir: Directory; from: string }) {
  const withMail = to.filter((a) => dir.emailOf(a));
  if (!withMail.length) return <Text size="xs" c="dimmed">אין כתובת מייל לאף אחד מהם.</Text>;
  return (
    <Stack gap={4}>
      {withMail.map((a) => {
        const m = taskMail({ ...task, trigger: dir.trigLabel(task.trigger_id) }, dir.nameOf(a), from, window.location.origin);
        const email = dir.emailOf(a)!;
        return (
          <Group key={assigneeKey(a)} gap="xs">
            <IconMail size={14} />
            <Text size="sm">{dir.nameOf(a)}</Text>
            <SendMailButton size="xs" to={email} subject={m.subject} text={m.body} />
            <Anchor size="sm" href={gmailLink(email, m.subject, m.body)} target="_blank" rel="noopener noreferrer">Gmail</Anchor>
            <Anchor size="sm" href={mailtoLink(email, m.subject, m.body)}>תוכנת מייל</Anchor>
          </Group>
        );
      })}
    </Stack>
  );
}

// Leaving a form with something typed in it (a click outside, Esc, ×) asks first (decision 198).
function useGuardedClose(state: unknown, onClose: () => void) {
  const start = useRef(JSON.stringify(state));
  return () => {
    if (JSON.stringify(state) === start.current) { onClose(); return; }
    modals.openConfirmModal({
      title: 'לצאת בלי לשמור?', children: <Text size="sm">מה שהקלדת לא יישמר.</Text>,
      labels: { confirm: 'יציאה בלי שמירה', cancel: 'חזרה לטופס' }, confirmProps: { color: 'red' }, onConfirm: onClose,
    });
  };
}

// New task, or changing one (every change goes to the history).
function TaskForm({ dir, task, question = task?.kind === 'question', initial, onClose, onSaved }: {
  dir: Directory; task?: OfficeTask; question?: boolean; onClose: () => void; onSaved: (t: OfficeTask, added: Assignee[]) => void;
  /** A new task filled in from an agenda line (decision 325). */
  initial?: { subject: string; body: string; priority: Priority; assignees: string[] };
}) {
  const qc = useQueryClient();
  const [v, setV] = useState({
    trigger: (task?.trigger_id ?? null) as string | null, subject: task?.subject ?? initial?.subject ?? '', body: task?.body ?? initial?.body ?? '',
    priority: (task?.priority ?? initial?.priority ?? 'medium') as Priority, category: (task?.category_id ?? null) as string | null,
    links: (task?.office_task_links ?? []).map(linkValue), assignees: task ? task.office_task_assignees.map(assigneeKey) : initial?.assignees ?? [],
    kept: task?.files ?? [] as string[],
  });
  // Pictures and files on the task or question itself (decision 201).
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useGuardedClose({ ...v, newFiles: newFiles.map((f) => f.name) }, onClose);
  async function save() {
    setBusy(true); setError(null);
    try {
      let id = task?.id;
      if (!task) {
        const assignees = v.assignees.map(toAssignee);
        id = must(await supabase.rpc('create_office_task', {
          p_trigger: v.trigger, p_subject: v.subject, p_body: v.body, p_priority: v.priority,
          p_users: assignees.filter((a) => a.user_id).map((a) => a.user_id), p_parties: assignees.filter((a) => a.party_id).map((a) => a.party_id),
          p_links: v.links.map(toLink), p_category: v.category, p_kind: question ? 'question' : 'task',
        })) as string;
        if (newFiles.length) must(await supabase.from('office_tasks').update({ files: await uploadTaskFiles(id, newFiles) }).eq('id', id));
      } else {
        const fields = { trigger_id: v.trigger, subject: v.subject.trim(), body: v.body.trim() || null, priority: v.priority, category_id: v.category };
        if (fields.trigger_id !== (task.trigger_id ?? null) || fields.subject !== task.subject || fields.body !== (task.body ?? null) || fields.priority !== task.priority || fields.category_id !== (task.category_id ?? null)) {
          must(await supabase.from('office_tasks').update(fields).eq('id', task.id));
        }
        const files = [...v.kept, ...(newFiles.length ? await uploadTaskFiles(task.id, newFiles) : [])];
        if (JSON.stringify(files) !== JSON.stringify(task.files ?? [])) must(await supabase.from('office_tasks').update({ files }).eq('id', task.id));
        const oldA = new Map(task.office_task_assignees.map((a) => [assigneeKey(a), a]));
        for (const k of v.assignees.filter((k) => !oldA.has(k))) must(await supabase.from('office_task_assignees').insert({ task_id: task.id, ...toAssignee(k) }));
        for (const [k, a] of oldA) if (!v.assignees.includes(k)) must(await supabase.from('office_task_assignees').delete().eq('id', a.id!));
        const oldL = new Map(task.office_task_links.map((l) => [linkValue(l), l]));
        for (const k of v.links.filter((k) => !oldL.has(k))) must(await supabase.from('office_task_links').insert({ task_id: task.id, ...toLink(k) }));
        for (const [k, l] of oldL) if (!v.links.includes(k)) must(await supabase.from('office_task_links').delete().eq('id', l.id!));
      }
      await qc.invalidateQueries({ queryKey: ['office-tasks'] });
      await qc.invalidateQueries({ queryKey: ['office-task-events', id] });
      const fresh = must(await supabase.from('office_tasks').select('*, office_task_assignees(id, user_id, party_id), office_task_links(id, kind, entity_id, country_code)').eq('id', id!).single()) as OfficeTask;
      const before = new Set((task?.office_task_assignees ?? []).map(assigneeKey));
      onSaved(fresh, fresh.office_task_assignees.filter((a) => !before.has(assigneeKey(a))));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <Modal opened onClose={close} title={question ? (task ? 'שינוי השאלה' : 'שאלה חדשה') : task ? 'שינוי פרטי המשימה' : 'משימה חדשה'} size="lg">
      <Stack>
        {!question && <Group grow align="flex-start">
          <Select label="טריגר" placeholder="בלי טריגר" clearable data={dir.trigOptions} value={v.trigger} onChange={(x) => setV({ ...v, trigger: x })} />
          <Select label="קטגוריה" placeholder="בלי קטגוריה" clearable data={dir.catOptions} value={v.category} onChange={(x) => setV({ ...v, category: x })} />
          <Select label="עדיפות" required data={PRIORITIES} value={v.priority} allowDeselect={false} onChange={(x) => x && setV({ ...v, priority: x as Priority })} />
        </Group>}
        <TextInput label={question ? 'השאלה' : 'נושא'} required value={v.subject} onChange={(e) => setV({ ...v, subject: e.currentTarget.value })} />
        <div>
          <Textarea label={question ? 'פירוט (לא חובה)' : 'תוכן'} autosize minRows={3} value={v.body} onChange={(e) => setV({ ...v, body: e.currentTarget.value })}
            onPaste={pasteFiles((f) => setNewFiles((x) => [...x, ...f]))} description="אפשר להדביק כאן תמונה (Ctrl+V): היא מצורפת" />
          <Group gap="xs" align="center">
            <AddLink onAdd={(l) => setV({ ...v, body: append(v.body, l) })} />
            <AddImages files={newFiles} onChange={setNewFiles} />
          </Group>
          <TaskFiles files={v.kept} onRemove={(f) => setV({ ...v, kept: v.kept.filter((x) => x !== f) })} />
        </div>
        <MultiSelect label="קשור ל" placeholder="לקוחות, נכסים, אנשי קשר, מדינות, ערים, פרויקטים" searchable clearable data={dir.linkOptions} value={v.links}
          onChange={(x) => setV({ ...v, links: x })} nothingFoundMessage="לא נמצא" limit={60} />
        <MultiSelect label={question ? 'לשאול את' : 'לטיפול של'} required={question} placeholder="עובד, מנהל או לקוח" searchable clearable data={dir.assigneeOptions} value={v.assignees}
          onChange={(x) => setV({ ...v, assignees: x })} nothingFoundMessage="לא נמצא" limit={60}
          description={question ? 'השאלה תופיע אצל מי שנשאל. התשובה הראשונה סוגרת אותה' : 'המשימה גלויה רק לך, למי שהיא בטיפולו, להנהלה ולמנהל המערכת. אחרי השמירה יופיעו קישורים למייל אליהם'} />
        {task && <Text size="xs" c="dimmed">כל שינוי נרשם בהיסטוריה של המשימה.</Text>}
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button>
          <Button onClick={save} loading={busy} disabled={!v.subject.trim() || (question && !v.assignees.length)}>{task ? 'שמירת השינויים' : question ? 'שליחת השאלה' : 'יצירה'}</Button></Group>
      </Stack>
    </Modal>
  );
}

// One task: its details, its history, and the answer (a reply and the state).
// A done task may be deleted by its author, management or an admin (decision 134).
function useCanDelete() {
  const access = useAccess();
  const me = useMe();
  // A question may be deleted at any time by whoever asked or was asked ("already talked about", decision 194).
  return (t: OfficeTask) => (t.kind === 'question' && (access.isManagement || access.isAdmin || t.created_by === me || t.office_task_assignees.some((a) => a.user_id === me)))
    // A task: at any time, by whoever opened it, management or an admin (decision 262).
    || (t.kind !== 'question' && (access.isManagement || access.isAdmin || t.created_by === me));
}
function TaskView({ task, dir, onClose }: { task: OfficeTask; dir: Directory; onClose: () => void }) {
  const qc = useQueryClient();
  const access = useAccess();
  const canDelete = useCanDelete();
  const remove = () => modals.openConfirmModal({
    title: task.kind === 'question' ? 'מחיקת השאלה (דובר כבר)' : 'מחיקת משימה', children: <Text size="sm">"{task.subject}" תימחק עם ההיסטוריה שלה. אי אפשר לשחזר.</Text>,
    labels: { confirm: 'מחיקה', cancel: 'ביטול' }, confirmProps: { color: 'red' },
    onConfirm: async () => {
      const r = await supabase.from('office_tasks').delete().eq('id', task.id).select('id');
      if (r.error || !r.data?.length) { notifications.show({ color: 'red', message: r.error?.message ?? 'המשימה לא נמחקה' }); return; }
      notifications.show({ color: 'teal', message: task.kind === 'question' ? 'השאלה נמחקה' : 'המשימה נמחקה' });
      await qc.invalidateQueries({ queryKey: ['office-tasks'] });
      onClose();
    },
  });
  const events = useEvents(task.id);
  const [reply, setReply] = useState('');
  const [images, setImages] = useState<File[]>([]);
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [editing, setEditing] = useState(false);
  const [mailTo, setMailTo] = useState<Assignee[] | null>(null);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    try {
      if (reply.trim() || images.length) {
        const files = await uploadTaskFiles(task.id, images);
        must(await supabase.from('office_task_events').insert({ task_id: task.id, kind: 'reply', body: reply.trim() || null, files }));
      }
      if (status !== task.status) must(await supabase.from('office_tasks').update({ status }).eq('id', task.id));
      setReply(''); setImages([]);
      await qc.invalidateQueries({ queryKey: ['office-tasks'] });
      await qc.invalidateQueries({ queryKey: ['office-task-events', task.id] });
      await qc.invalidateQueries({ queryKey: ['office-task-branches'] });
      notifications.show({ color: 'teal', message: 'נשמר' });
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
  }
  const author = dir.users.get(task.created_by)?.display_name ?? 'לא ידוע';
  const [exporting, setExporting] = useState(false);
  // The card as a Word document (decision 171).
  // The card as a PDF (decision 175): a page for printing in a new window; the print window saves it as PDF.
  async function exportPdf(w: Window) {
    const evs = events.data ?? [];
    const pics = new Map<string, string>();
    for (const path of evs.flatMap((e) => e.files ?? [])) {
      const { data } = await supabase.storage.from('tasks').download(path);
      if (data?.type.startsWith('image/')) pics.set(path, await dataUrl(data));
    }
    const who = (id: string | null) => (id ? dir.users.get(id)?.display_name ?? 'לא ידוע' : 'המערכת');
    const when = (s: string) => new Date(s).toLocaleString('he-IL');
    const conv = (n: ThreadNode): PrintReply => ({
      who: who(n.event.created_by), at: when(n.event.created_at), body: n.event.body, edited: !!n.event.edited_at, files: n.event.files?.length ?? 0, open: n.open,
      images: (n.event.files ?? []).filter((f) => pics.has(f)).map((f) => pics.get(f)!),
      resolved: n.resolved ? { who: who(n.resolved.created_by), at: when(n.resolved.created_at), body: n.resolved.body } : null, children: n.children.map(conv),
    });
    const threads = buildThreads(evs);
    const html = taskPrint({
      subject: task.subject, status: STATUS_HE[task.status], priority: PRIORITY_HE[task.priority], trigger: dir.trigLabel(task.trigger_id) ?? null,
      category: dir.catLabel(task.category_id) ?? null, series: task.series_id ? `חוזרת · ${task.occurrence_on ? dayjs(task.occurrence_on).format('DD.MM.YYYY') : ''}` : null,
      author, created: when(task.created_at), body: task.body, links: task.office_task_links.map(dir.linkName), assignees: task.office_task_assignees.map(dir.nameOf),
      replies: threads.map(conv), openBranches: openBranches(threads),
      history: evs.filter((e) => e.kind !== 'reply' && e.kind !== 'resolve').map((e) => ({ who: who(e.created_by), what: describeEvent(e, dir.nameOf, dir.linkName), at: when(e.created_at), body: e.body })),
    }, window.location.origin);
    w.document.open(); w.document.write(html); w.document.close();
    // Print once every picture is drawn.
    await Promise.all([...w.document.images].map((im) => im.decode().catch(() => undefined)));
    w.focus(); w.print();
  }
  return (
    <Modal opened onClose={onClose} size="xl" title={task.subject}>
      <Stack>
        <Group gap="xs">
          {task.kind === 'question' ? <Badge color={task.status === 'done' ? 'teal' : 'blue'}>{task.status === 'done' ? 'שאלה · נענתה' : 'שאלה · ממתינה לתשובה'}</Badge> : <>
          <Badge color={STATUS_COLOR[task.status]}>{STATUS_HE[task.status]}</Badge>
          <Badge variant="light" color={PRIORITY_COLOR[task.priority]}>עדיפות {PRIORITY_HE[task.priority]}</Badge></>}
          {dir.trigLabel(task.trigger_id) && <Badge variant="outline">{dir.trigLabel(task.trigger_id)}</Badge>}
          {task.series_id && <Badge variant="light" color="indigo" leftSection={<IconRepeat size={12} />}>חוזרת · {task.occurrence_on && dayjs(task.occurrence_on).format('DD.MM.YYYY')}</Badge>}
          {dir.catLabel(task.category_id) && <Badge variant="light" color="cyan">{dir.catLabel(task.category_id)}</Badge>}
          <Text size="xs" c="dimmed">נפתחה ע"י {author}, {new Date(task.created_at).toLocaleString('he-IL')}</Text>
        </Group>
        {(task.body || (task.files ?? []).length > 0) && <Paper withBorder p="sm">{task.body && <LinkedText text={task.body} />}<TaskFiles files={task.files ?? []} /></Paper>}
        <Group gap="xs" align="flex-start">
          <Text size="sm" fw={600} w={80}>קשור ל:</Text>
          <Group gap={6}>{task.office_task_links.length ? task.office_task_links.map((l) => {
            const p = dir.linkPath(l);
            return p ? <Badge key={linkValue(l)} variant="light" component={Link} to={p} style={{ cursor: 'pointer' }}>{dir.linkName(l)}</Badge>
              : <Badge key={linkValue(l)} variant="light">{dir.linkName(l)}</Badge>;
          }) : <Text size="sm" c="dimmed">—</Text>}</Group>
        </Group>
        <Group gap="xs" align="flex-start">
          <Text size="sm" fw={600} w={80}>בטיפול של:</Text>
          <Group gap={6}>{task.office_task_assignees.length ? task.office_task_assignees.map((a) => <Badge key={assigneeKey(a)} color="grape" variant="light">{dir.nameOf(a)}</Badge>) : <Text size="sm" c="dimmed">—</Text>}</Group>
          {!access.isClient && task.office_task_assignees.length > 0 && <Button size="compact-xs" variant="subtle" leftSection={<IconMail size={12} />} onClick={() => setMailTo(task.office_task_assignees)}>מייל</Button>}
        </Group>
        {mailTo && <Paper withBorder p="sm"><MailLinks task={task} to={mailTo} dir={dir} from={access.displayName} /></Paper>}
        {!access.isClient && <TaskSchedule taskId={task.id} />}

        <AiSummary taskId={task.id} />

        <Threads task={task} events={events.data ?? []} dir={dir} />

        <Title order={5}>היסטוריה</Title>
        <Timeline bulletSize={12} lineWidth={2}>
          {(events.data ?? []).filter((e) => e.kind !== 'reply' && e.kind !== 'resolve').map((e) => (
            <Timeline.Item key={e.id} title={<Text size="sm"><b>{e.created_by ? dir.users.get(e.created_by)?.display_name ?? 'לא ידוע' : 'המערכת'}</b> {describeEvent(e, dir.nameOf, dir.linkName)}</Text>}>
              {e.body && <LinkedText text={e.body} />}
              <Text size="xs" c="dimmed">{new Date(e.created_at).toLocaleString('he-IL')}</Text>
            </Timeline.Item>
          ))}
        </Timeline>

        <Paper withBorder p="sm">
          <Stack gap="xs">
            <Textarea label={task.kind === 'question' ? 'תשובה' : 'תגובה חדשה (פותחת ענף)'} autosize minRows={2} onPaste={pasteFiles((f) => setImages((x) => [...x, ...f]))} value={reply} onChange={(e) => setReply(e.currentTarget.value)} />
            <Group justify="space-between" align="flex-end">
              <Group gap="xs" align="flex-end">
                <AddLink onAdd={(l) => setReply(append(reply, l))} />
                <AddImages files={images} onChange={setImages} />
                {task.kind !== 'question' && <Select size="xs" w={150} label="מצב" data={STATUSES} value={status} allowDeselect={false} onChange={(x) => x && setStatus(x as TaskStatus)} />}
              </Group>
              <Group gap="xs">
                {!access.isClient && <AddToAgendaButton src={{ source: 'task', id: task.id, label: task.subject }} />}
                <Button size="xs" variant="default" leftSection={<IconFileTypePdf size={14} />} loading={exporting} onClick={async () => {
                  // The window opens on the click itself, or the browser blocks it.
                  const w = window.open('', '_blank');
                  if (!w) { notifications.show({ color: 'red', message: 'הדפדפן חסם את החלון. יש לאפשר חלונות קופצים לאתר' }); return; }
                  setExporting(true);
                  try { await exportPdf(w); } catch (e) { w.close(); notifications.show({ color: 'red', message: (e as Error).message }); } finally { setExporting(false); }
                }}>ייצוא ל-PDF</Button>
                {canDelete(task) && <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={remove}>{task.kind === 'question' ? 'מחיקה (דובר כבר)' : 'מחיקה'}</Button>}
                {!access.isClient && <Button size="xs" variant="default" onClick={() => setEditing(true)}>העברה ושינוי פרטים</Button>}
                <Button size="xs" onClick={send} loading={busy} disabled={!reply.trim() && !images.length && status === task.status}>{task.kind === 'question' ? 'שליחת התשובה' : 'שליחה'}</Button>
              </Group>
            </Group>
          </Stack>
        </Paper>
      </Stack>
      {editing && <TaskForm dir={dir} task={task} onClose={() => setEditing(false)}
        onSaved={(_t, added) => { setEditing(false); if (added.length) setMailTo(added); }} />}
    </Modal>
  );
}


// A recurring task: everything a task has, and how often (decision 130). Editing it changes
// the tasks opened from now on; the tasks already opened stay as they are.
const FREQ = [{ value: 'daily', label: 'יומית' }, { value: 'weekly', label: 'שבועית' }, { value: 'monthly', label: 'חודשית' }, { value: 'yearly', label: 'שנתית' }];
const today = () => dayjs().format('YYYY-MM-DD');
function SeriesForm({ dir, series, onClose }: { dir: Directory; series?: Series; onClose: () => void }) {
  const qc = useQueryClient();
  const access = useAccess();
  const [v, setV] = useState({
    subject: series?.subject ?? '', body: series?.body ?? '', priority: (series?.priority ?? 'medium') as Priority,
    category: series?.category_id ?? null as string | null, trigger: series?.trigger_id ?? null as string | null,
    links: (series?.links ?? []).map(linkValue), assignees: [...(series?.users ?? []).map((u) => `u:${u}`), ...(series?.parties ?? []).map((p) => `p:${p}`)],
    frequency: (series?.frequency ?? 'monthly') as Series['frequency'], workdays_only: series?.workdays_only ?? true, weekday: series?.weekday ?? 0,
    month_days: (series?.month_days ?? [1]).map(String), last_day: series?.last_day ?? false, year_dates: series?.year_dates ?? [] as string[],
    newDay: 1, newMonth: 1,
    start_on: series?.start_on ?? today(), end_on: series?.end_on ?? null as string | null, lead_days: series?.lead_days ?? 0,
    mail: series?.mail ?? false, mail_assignees: series?.mail_assignees ?? true, mail_hour: series?.mail_hour ?? 8,
    mail_people: [...(series?.mail_users ?? []).map((u) => `u:${u}`), ...(series?.mail_parties ?? []).map((p) => `p:${p}`)],
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useGuardedClose(v, onClose);
  const rule = { ...v, weekday: v.frequency === 'weekly' ? v.weekday : null, month_days: v.frequency === 'monthly' ? v.month_days.map(Number) : [],
    last_day: v.frequency === 'monthly' && v.last_day, year_dates: v.frequency === 'yearly' ? v.year_dates : [], workdays_only: v.frequency === 'daily' && v.workdays_only };
  const dateKey = (m: number, d: number) => `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const daysOk = v.frequency === 'monthly' ? v.month_days.length > 0 || v.last_day : v.frequency === 'yearly' ? v.year_dates.length > 0 : true;
  const mailOk = !v.mail || v.mail_assignees || v.mail_people.length > 0;
  const preview = taskMail({ id: '…', subject: v.subject || '…', body: v.body, priority: v.priority, trigger: dir.trigLabel(v.trigger) },
    'שם המקבל', series ? dir.nameOf({ user_id: series.created_by, party_id: null }) : access.displayName, window.location.origin);
  const next = nextOccurrence(rule, series?.last_spawned ? dayjs(series.last_spawned).add(1, 'day').format('YYYY-MM-DD') : v.start_on);
  async function save() {
    setBusy(true); setError(null);
    const a = v.assignees.map(toAssignee);
    const row = {
      subject: v.subject.trim(), body: v.body.trim() || null, priority: v.priority, category_id: v.category, trigger_id: v.trigger,
      users: a.filter((x) => x.user_id).map((x) => x.user_id), parties: a.filter((x) => x.party_id).map((x) => x.party_id), links: v.links.map(toLink),
      frequency: v.frequency, workdays_only: rule.workdays_only, weekday: rule.weekday, month_days: rule.month_days, last_day: rule.last_day,
      year_dates: rule.year_dates, start_on: v.start_on, end_on: v.end_on, lead_days: v.lead_days, updated_at: new Date().toISOString(),
      mail: v.mail, mail_assignees: v.mail_assignees, mail_hour: v.mail_hour,
      mail_users: v.mail_people.filter((x) => x.startsWith('u:')).map((x) => x.slice(2)),
      mail_parties: v.mail_people.filter((x) => x.startsWith('p:')).map((x) => x.slice(2)),
    };
    const r = series ? await supabase.from('office_task_series').update(row).eq('id', series.id) : await supabase.from('office_task_series').insert(row);
    if (r.error) { setBusy(false); setError(r.error.message); return; }
    const opened = await supabase.rpc('spawn_recurring_tasks');
    setBusy(false);
    await qc.invalidateQueries({ queryKey: ['office-task-series'] });
    await qc.invalidateQueries({ queryKey: ['office-tasks'] });
    notifications.show({ color: 'teal', message: opened.data ? `נשמר, ונפתחו ${opened.data} משימות שהמועד שלהן הגיע` : 'נשמר' });
    onClose();
  }
  return (
    <Modal opened onClose={close} title={series ? 'עריכת משימה חוזרת' : 'משימה חוזרת חדשה'} size="lg">
      <Stack>
        <TextInput label="נושא" required value={v.subject} onChange={(e) => setV({ ...v, subject: e.currentTarget.value })} />
        <div>
          <Textarea label="תוכן" autosize minRows={2} value={v.body} onChange={(e) => setV({ ...v, body: e.currentTarget.value })} />
          <AddLink onAdd={(l) => setV({ ...v, body: append(v.body, l) })} />
        </div>
        <Group grow align="flex-start">
          <Select label="טריגר" placeholder="בלי טריגר" clearable data={dir.trigOptions} value={v.trigger} onChange={(x) => setV({ ...v, trigger: x })} />
          <Select label="קטגוריה" placeholder="בלי קטגוריה" clearable data={dir.catOptions} value={v.category} onChange={(x) => setV({ ...v, category: x })} />
          <Select label="עדיפות" data={PRIORITIES} value={v.priority} allowDeselect={false} onChange={(x) => x && setV({ ...v, priority: x as Priority })} />
        </Group>
        <MultiSelect label="קשור ל" searchable clearable data={dir.linkOptions} value={v.links} onChange={(x) => setV({ ...v, links: x })} nothingFoundMessage="לא נמצא" limit={60} />
        <MultiSelect label="לטיפול של" searchable clearable data={dir.assigneeOptions} value={v.assignees} onChange={(x) => setV({ ...v, assignees: x })} nothingFoundMessage="לא נמצא" limit={60} />
        <Paper withBorder p="sm">
          <Stack gap="xs">
            <SegmentedControl value={v.frequency} onChange={(x) => setV({ ...v, frequency: x as Series['frequency'] })} data={FREQ} />
            {v.frequency === 'daily' && <Switch label="רק בימי עבודה (א׳–ה׳)" checked={v.workdays_only} onChange={(e) => setV({ ...v, workdays_only: e.currentTarget.checked })} />}
            {v.frequency === 'weekly' && <Select label="ביום" w={160} allowDeselect={false} value={String(v.weekday)} onChange={(x) => x && setV({ ...v, weekday: Number(x) })}
              data={WEEKDAY_HE.map((d, i) => ({ value: String(i), label: d }))} />}
            {v.frequency === 'monthly' && <Group align="flex-end">
              <MultiSelect label="בימים בחודש" placeholder="אפשר לבחור כמה" style={{ flex: 1 }} value={v.month_days}
                onChange={(x) => setV({ ...v, month_days: [...x].sort((a, b) => Number(a) - Number(b)) })}
                data={Array.from({ length: 31 }, (_, i) => String(i + 1))} />
              <Switch label="וגם היום האחרון בחודש" checked={v.last_day} onChange={(e) => setV({ ...v, last_day: e.currentTarget.checked })} mb={8} />
            </Group>}
            {v.frequency === 'yearly' && <Stack gap={6}>
              <Group gap={6}>{v.year_dates.length ? [...v.year_dates].sort().map((x) => (
                <Badge key={x} variant="light" rightSection={<ActionIcon size="xs" variant="transparent" onClick={() => setV({ ...v, year_dates: v.year_dates.filter((y) => y !== x) })} aria-label="הסרה"><IconTrash size={10} /></ActionIcon>}>
                  {Number(x.slice(3))} ב{MONTH_HE[Number(x.slice(0, 2)) - 1]}</Badge>
              )) : <Text size="xs" c="dimmed">עוד לא נבחר תאריך</Text>}</Group>
              <Group align="flex-end" gap="xs">
                <NumberInput label="יום" w={90} min={1} max={31} value={v.newDay} onChange={(x) => setV({ ...v, newDay: Number(x) || 1 })} />
                <Select label="חודש" w={140} allowDeselect={false} value={String(v.newMonth)} onChange={(x) => x && setV({ ...v, newMonth: Number(x) })}
                  data={MONTH_HE.map((m, i) => ({ value: String(i + 1), label: m }))} />
                <Button size="xs" variant="light" mb={4} disabled={v.year_dates.includes(dateKey(v.newMonth, v.newDay))}
                  onClick={() => setV({ ...v, year_dates: [...v.year_dates, dateKey(v.newMonth, v.newDay)] })}>הוספת תאריך</Button>
              </Group>
            </Stack>}
            {['monthly', 'yearly'].includes(v.frequency) && <Text size="xs" c="dimmed">יום שאין בחודש (31 בחודש קצר, 29 בפברואר) נופל ביום האחרון של החודש.</Text>}
            <Group grow>
              <DateInput label="מתאריך" valueFormat="DD.MM.YYYY" value={v.start_on} onChange={(d) => d && setV({ ...v, start_on: dayjs(d).format('YYYY-MM-DD') })} />
              <DateInput label="עד תאריך (לא חובה)" valueFormat="DD.MM.YYYY" clearable value={v.end_on} onChange={(d) => setV({ ...v, end_on: d ? dayjs(d).format('YYYY-MM-DD') : null })} />
              <NumberInput label="להופיע ימים לפני" min={0} max={60} value={v.lead_days} onChange={(x) => setV({ ...v, lead_days: Number(x) || 0 })} />
            </Group>
            <Text size="sm">{recurrenceText(rule)} · המועד הבא: <b>{next ? dayjs(next).format('DD.MM.YYYY') : 'אין (עבר תאריך הסיום)'}</b></Text>
          </Stack>
        </Paper>
        <Paper withBorder p="sm">
          <Stack gap="xs">
            <Switch label="לשלוח גם מייל בכל פעם שהמשימה נפתחת" checked={v.mail} onChange={(e) => setV({ ...v, mail: e.currentTarget.checked })} />
            {v.mail && <>
              <Group align="flex-end">
                <Switch label="למטפלים במשימה" checked={v.mail_assignees} onChange={(e) => setV({ ...v, mail_assignees: e.currentTarget.checked })} mb={8} />
                <Select label="בשעה" w={110} allowDeselect={false} value={String(v.mail_hour)} onChange={(x) => x && setV({ ...v, mail_hour: Number(x) })}
                  data={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))} />
              </Group>
              <MultiSelect label="וגם אל" placeholder="עובד, לקוח או איש קשר שיש לו מייל במערכת" searchable clearable data={dir.mailOptions} value={v.mail_people}
                onChange={(x) => setV({ ...v, mail_people: x })} nothingFoundMessage="לא נמצא" limit={60} />
              <Text size="xs" c="dimmed">המייל כמו בשליחת משימה רגילה: לכל אחד בשמו, עם עדיפות, תוכן המשימה וקישור אליה. יוצא מכתובת המערכת ביום שהמשימה נפתחת{v.lead_days ? ` (${v.lead_days} ימים לפני המועד)` : ''}, בשעה שנבחרה (שעון ישראל), רק למי שיש לו מייל במערכת.</Text>
              <Paper bg="gray.0" p="xs" style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>
                <Text size="xs" fw={600}>{preview.subject}</Text>
                <Text size="xs">{preview.body}</Text>
              </Paper>
              {!mailOk && <Text size="xs" c="red">צריך לבחור למי לשלוח.</Text>}
            </>}
          </Stack>
        </Paper>
        {series && <Text size="xs" c="dimmed">השינוי חל על המשימות שייפתחו מעכשיו. משימות שכבר נפתחו לא משתנות.</Text>}
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>ביטול</Button>
          <Button onClick={save} loading={busy} disabled={!v.subject.trim() || !daysOk || !mailOk}>שמירה</Button></Group>
      </Stack>
    </Modal>
  );
}

function SeriesList({ dir }: { dir: Directory }) {
  const qc = useQueryClient();
  const series = useSeries();
  const me = useMe();
  const access = useAccess();
  const [editing, setEditing] = useState<Series | 'new' | null>(null);
  const toggle = async (s: Series, active: boolean) => {
    const r = await supabase.from('office_task_series').update({ active }).eq('id', s.id);
    if (r.error) notifications.show({ color: 'red', message: r.error.message });
    await qc.invalidateQueries({ queryKey: ['office-task-series'] });
  };
  const remove = (s: Series) => modals.openConfirmModal({
    title: 'מחיקת משימה חוזרת', children: <Text size="sm">"{s.subject}" לא תיפתח יותר. המשימות שכבר נפתחו ממנה נשארות.</Text>,
    labels: { confirm: 'מחיקה', cancel: 'ביטול' }, confirmProps: { color: 'red' },
    onConfirm: async () => {
      const r = await supabase.from('office_task_series').delete().eq('id', s.id);
      if (r.error) notifications.show({ color: 'red', message: r.error.message });
      await qc.invalidateQueries({ queryKey: ['office-task-series'] });
    },
  });
  const list = series.data ?? [];
  return (
    <Stack>
      <Group justify="space-between">
        <Text size="sm" c="dimmed">נרשמות פעם אחת; בכל מועד נפתחת מהן משימה רגילה (כל בוקר, ובפתיחת הדף). השהיה עוצרת את הפתיחה עד שמחדשים.</Text>
        <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>משימה חוזרת חדשה</Button>
      </Group>
      {series.error && <Alert color="red">{(series.error as Error).message}</Alert>}
      {!list.length && !series.isLoading && <Text c="dimmed">אין משימות חוזרות.</Text>}
      {list.map((s) => {
        const next = s.active ? nextOccurrence(s, s.last_spawned ? dayjs(s.last_spawned).add(1, 'day').format('YYYY-MM-DD') : s.start_on) : null;
        const people = [...s.users.map((u) => dir.nameOf({ user_id: u, party_id: null })), ...s.parties.map((p) => dir.nameOf({ user_id: null, party_id: p }))];
        return (
          <Card key={s.id} withBorder padding="sm" opacity={s.active ? 1 : 0.6}>
            <Group justify="space-between" wrap="nowrap" align="flex-start">
              <Stack gap={4} style={{ minWidth: 0 }}>
                <Group gap="xs">
                  <Text fw={600}>{s.subject}</Text>
                  <Badge size="sm" variant="light" color={PRIORITY_COLOR[s.priority]}>{PRIORITY_HE[s.priority]}</Badge>
                  {dir.trigLabel(s.trigger_id) && <Badge size="sm" variant="outline">{dir.trigLabel(s.trigger_id)}</Badge>}
                  {dir.catLabel(s.category_id) && <Badge size="sm" variant="light" color="cyan">{dir.catLabel(s.category_id)}</Badge>}
                  {s.mail && <Badge size="sm" variant="light" color="grape" leftSection={<IconMail size={10} />}>מייל ב-{String(s.mail_hour).padStart(2, '0')}:00</Badge>}
                </Group>
                <Text size="sm"><IconRepeat size={12} /> {recurrenceText(s)}</Text>
                <Text size="xs" c="dimmed">{people.length ? `בטיפול של ${people.join(', ')}` : 'בלי מטפל'}
                  {s.links.length ? ` · ${s.links.map(dir.linkName).join(', ')}` : ''}</Text>
              </Stack>
              <Stack gap={4} align="flex-end">
                <Text size="xs" c="dimmed">{s.active ? (next ? `המועד הבא: ${dayjs(next).format('DD.MM.YYYY')}` : 'הסתיימה') : 'מושהית'}</Text>
                <Group gap={4} wrap="nowrap">
                  <Switch size="xs" label="פעילה" checked={s.active} onChange={(e) => toggle(s, e.currentTarget.checked)} />
                  <ActionIcon variant="subtle" onClick={() => setEditing(s)} aria-label="עריכה"><IconPencil size={14} /></ActionIcon>
                  {(access.isAdmin || s.created_by === me) && <ActionIcon variant="subtle" color="red" onClick={() => remove(s)} aria-label="מחיקה"><IconTrash size={14} /></ActionIcon>}
                </Group>
              </Stack>
            </Group>
          </Card>
        );
      })}
      {editing && <SeriesForm dir={dir} series={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </Stack>
  );
}

// Filters, the same fields as sorting (decision 132): choose a field, then one or more of its
// values (a text for the subject, a range for the dates). Several filters narrow together:
// first a category, then within it a trigger, and so on.
function TaskFilters({ filters, setFilters, choices }: {
  filters: TaskFilter[]; setFilters: (f: TaskFilter[]) => void; choices: Partial<Record<FilterField, { value: string; label: string }[]>>;
}) {
  const used = new Set(filters.map((f) => f.field));
  const fields = (Object.keys(FILTER_FIELD_HE) as FilterField[]).filter((f) => !used.has(f));
  const set = (i: number, values: string[]) => setFilters(filters.map((f, j) => (j === i ? { ...f, values } : f)));
  const remove = (i: number) => setFilters(filters.filter((_, j) => j !== i));
  return (
    <Group gap="xs" align="flex-end">
      {filters.map((f, i) => (
        <Group key={f.field} gap={4} align="flex-end" wrap="nowrap">
          {f.field === 'subject'
            ? <TextInput size="xs" w={200} label={FILTER_FIELD_HE.subject} placeholder="מילה בנושא או בתוכן" value={f.values[0] ?? ''} onChange={(e) => set(i, [e.currentTarget.value])} />
            : f.field === 'created' || f.field === 'updated'
              ? <Group gap={4} wrap="nowrap">
                  <DateInput size="xs" w={120} label={`${FILTER_FIELD_HE[f.field]} מ-`} valueFormat="DD.MM.YYYY" clearable value={f.values[0] || null}
                    onChange={(d) => set(i, [d ? dayjs(d).format('YYYY-MM-DD') : '', f.values[1] ?? ''])} />
                  <DateInput size="xs" w={120} label="עד" valueFormat="DD.MM.YYYY" clearable value={f.values[1] || null}
                    onChange={(d) => set(i, [f.values[0] ?? '', d ? dayjs(d).format('YYYY-MM-DD') : ''])} />
                </Group>
              : <MultiSelect size="xs" w={260} label={FILTER_FIELD_HE[f.field]} placeholder="בחירה (אפשר כמה)" searchable data={choices[f.field] ?? []}
                  value={f.values} onChange={(x) => set(i, x)} />}
          <ActionIcon variant="subtle" color="gray" mb={2} onClick={() => remove(i)} aria-label="הסרת הסינון"><IconTrash size={14} /></ActionIcon>
        </Group>
      ))}
      {fields.length > 0 && <Select size="xs" w={170} label={filters.length ? 'ועוד סינון לפי' : 'סינון לפי'} placeholder="בחירת שדה" value={null}
        data={fields.map((f) => ({ value: f, label: FILTER_FIELD_HE[f] }))}
        onChange={(x) => x && setFilters([...filters, { field: x as FilterField, values: [] }])} />}
      {filters.length > 0 && <Button size="xs" variant="subtle" color="gray" onClick={() => setFilters([])}>ניקוי הסינון</Button>}
    </Group>
  );
}

export function Tasks() {
  const access = useAccess();
  const me = useMe();
  const tasks = useTasks();
  const branches = useOpenBranches((tasks.data ?? []).map((t) => t.id));
  const dir = useDirectory();
  const [params, setParams] = useSearchParams();
  const [sort, setSortKey] = useState<SortKey>('updated');
  const [thenSort, setThen] = useState<SortKey | undefined>(undefined);   // the sort before, kept as second (decision 157)
  const setSort = (k: SortKey) => { if (k !== sort) setThen(sort); setSortKey(k); };
  const [state, setState] = useState<'open' | 'done' | 'all'>('open');
  const [filters, setFilters] = useState<TaskFilter[]>([]);
  // Search (decision 214): words in the subject, the text, who it is with, what it is about, who opened it.
  const [query, setQuery] = useState('');
  const canDelete = useCanDelete();
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<{ task: OfficeTask; to: Assignee[] } | null>(null);
  const all = tasks.data ?? [];
  const qc = useQueryClient();
  const [tab, setTab] = useState<string>('tasks');
  // Tasks or questions (decision 194). Questions: only those I asked or was asked, whoever I am.
  const [mode, setMode] = useState<'tasks' | 'questions'>(() => (params.get('mode') === 'questions' ? 'questions' : 'tasks'));
  const questions = mode === 'questions';
  const pool = all.filter((t) => questions
    ? t.kind === 'question' && (t.created_by === me || t.office_task_assignees.some((a) => a.user_id === me))
    : t.kind !== 'question');
  const askedMe = all.filter((t) => t.kind === 'question' && t.status !== 'done' && t.office_task_assignees.some((a) => a.user_id === me)).length;
  // Recurring tasks whose date has come open now too, if the morning run has not yet.
  useEffect(() => {
    if (access.isClient) return;
    supabase.rpc('spawn_recurring_tasks').then(({ data }) => { if (data) qc.invalidateQueries({ queryKey: ['office-tasks'] }); });
  }, [access.isClient, qc]);
  // A task from a recurring one whose earlier task is not done yet.
  const stillOpen = new Set(all.filter((t) => t.series_id && all.some((o) => o.series_id === t.series_id && o.id !== t.id
    && (o.occurrence_on ?? '') < (t.occurrence_on ?? '') && o.status !== 'done')).map((t) => t.id));
  const open = params.get('task');
  const current = all.find((t) => t.id === open) ?? null;
  // "להפוך למשימה" on an agenda line (decision 325): /tasks?from_line=<id> opens a new task filled in
  // from the line; once saved, the line is the task's line (not twice on the agenda).
  const [fromLine, setFromLine] = useState<AgendaItem | null>(null);
  useEffect(() => {
    const id = params.get('from_line');
    if (!id) return;
    setParams({}, { replace: true });
    supabase.from('agenda_items').select('*').eq('id', id).maybeSingle().then(({ data, error }) => {
      if (error || !data) notifications.show({ color: 'red', message: error?.message ?? 'השורה לא נמצאה בסדר היום' });
      else setFromLine(data as AgendaItem);
    });
  }, [params]);   // eslint-disable-line react-hooks/exhaustive-deps
  const counts = openByAssignee(all);
  const whoOptions = [
    { value: 'mine', label: 'אצלי' }, { value: 'sent', label: 'שפתחתי' },
    ...[...counts].map(([k, n]) => ({ value: k, label: `${dir.nameOf(toAssignee(k))} (${n})` })).sort((a, b) => a.label.localeCompare(b.label, 'he')),
  ];
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = (t: OfficeTask) => [t.subject, t.body, ...t.office_task_assignees.map(dir.nameOf), ...t.office_task_links.map(dir.linkName),
    dir.users.get(t.created_by)?.display_name].filter(Boolean).join(' ').toLowerCase();
  const searched = (t: OfficeTask) => !words.length || words.every((w) => haystack(t).includes(w));
  const shown = sortTasks(filterTasks(pool.filter((t) => (state === 'all' || (state === 'done') === (t.status === 'done')) && searched(t)), filters, me),
    sort, dir.nameOf, { trigger: dir.trigRank, category: dir.catRank }, thenSort);
  // Deleting the done tasks shown (after the filters), those the viewer may delete.
  const removeDone = () => {
    const ids = shown.filter(canDelete).map((t) => t.id);
    modals.openConfirmModal({
      title: 'מחיקת משימות שטופלו', children: <Text size="sm">{ids.length} משימות שטופלו, כפי שהן מסוננות עכשיו, יימחקו עם ההיסטוריה שלהן. אי אפשר לשחזר.</Text>,
      labels: { confirm: 'מחיקה', cancel: 'ביטול' }, confirmProps: { color: 'red' },
      onConfirm: async () => {
        const r = await supabase.from('office_tasks').delete().in('id', ids).select('id');
        notifications.show(r.error ? { color: 'red', message: r.error.message } : { color: 'teal', message: `נמחקו ${r.data?.length ?? 0} משימות` });
        await qc.invalidateQueries({ queryKey: ['office-tasks'] });
      },
    });
  };
  // The values each filter offers, as in sorting.
  const choices: Partial<Record<FilterField, { value: string; label: string }[]>> = {
    priority: [{ value: 'high', label: PRIORITY_HE.high }, { value: 'medium', label: PRIORITY_HE.medium }, { value: 'low', label: PRIORITY_HE.low }],
    assignee: [...whoOptions, { value: 'none', label: 'לא הועברה לטיפול' }],
    trigger: [...dir.trigOptions, { value: 'none', label: 'בלי טריגר' }],
    category: [...dir.catOptions, { value: 'none', label: 'בלי קטגוריה' }],
  };

  return (
    <Stack>
      <Group justify="space-between">
        <Group gap="sm">
          <Title order={2}>{questions ? 'שאלות' : 'משימות'}</Title>
          {!access.isClient && <SegmentedControl value={mode} onChange={(x) => { setMode(x as typeof mode); setTab('tasks'); setFilters([]); }}
            data={[{ value: 'tasks', label: 'משימות' }, { value: 'questions', label: askedMe ? `שאלות (${askedMe})` : 'שאלות' }]} />}
        </Group>
        {!access.isClient && tab === 'tasks' && <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>{questions ? 'שאלה חדשה' : 'משימה חדשה'}</Button>}
      </Group>
      {!questions && <Tabs value={tab} onChange={(x) => x && setTab(x)}>
        <Tabs.List><Tabs.Tab value="tasks">משימות</Tabs.Tab>{!access.isClient && <Tabs.Tab value="series" leftSection={<IconRepeat size={14} />}>משימות חוזרות</Tabs.Tab>}</Tabs.List>
      </Tabs>}
      {tab === 'series' && !questions ? <SeriesList dir={dir} /> : <>
      <Group gap="sm" align="flex-end">
        <SegmentedControl value={state} onChange={(x) => setState(x as typeof state)}
          data={questions ? [{ value: 'open', label: 'ממתינות לתשובה' }, { value: 'done', label: 'נענו' }, { value: 'all', label: 'הכול' }] : [{ value: 'open', label: 'פתוחות' }, { value: 'done', label: 'טופלו' }, { value: 'all', label: 'הכול' }]} />
        <Select label="מיון" w={170} allowDeselect={false} value={sort} onChange={(x) => x && setSort(x as SortKey)}
          data={[{ value: 'updated', label: 'עדכון אחרון' }, { value: 'created', label: 'תאריך פתיחה' }, { value: 'priority', label: 'דחיפות' }, { value: 'subject', label: 'נושא' }, { value: 'assignee', label: 'בטיפול של' }, { value: 'trigger', label: 'טריגר' }, { value: 'category', label: 'קטגוריה' }]} />
        <Text size="sm" c="dimmed">{shown.length} {questions ? 'שאלות' : 'משימות'}</Text>
        {state === 'done' && shown.some(canDelete) && <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={removeDone}>מחיקת המשימות שטופלו ({shown.filter(canDelete).length})</Button>}
      </Group>
      <TextInput placeholder={questions ? 'חיפוש בשאלות: מילה מהשאלה, שם, לקוח, נכס…' : 'חיפוש במשימות: מילה מהנושא או מהתוכן, שם, לקוח, נכס…'} leftSection={<IconSearch size={16} />}
        value={query} onChange={(e) => setQuery(e.currentTarget.value)} maw={520} rightSection={query ? <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setQuery('')} aria-label="ניקוי"><IconX size={14} /></ActionIcon> : null} />
      <TaskFilters filters={filters} setFilters={setFilters} choices={choices} />
      {tasks.error && <Alert color="red">{(tasks.error as Error).message}</Alert>}
      {created && (
        <Alert color="teal" withCloseButton onClose={() => setCreated(null)} title={`המשימה "${created.task.subject}" נשמרה`}>
          {created.to.length ? <><Text size="sm" mb={4}>מייל למי שהמשימה בטיפולו:</Text><MailLinks task={created.task} to={created.to} dir={dir} from={access.displayName} /></> : null}
        </Alert>
      )}
      {!shown.length && !tasks.isLoading && <Text c="dimmed">{questions ? 'אין שאלות להצגה.' : 'אין משימות להצגה.'}</Text>}
      <Stack gap="xs">
        {shown.map((t) => (
          <Card key={t.id} withBorder padding="sm" style={{ cursor: 'pointer' }} onClick={() => setParams({ task: t.id })}>
            <Group justify="space-between" wrap="nowrap" align="flex-start">
              <Stack gap={4} style={{ minWidth: 0 }}>
                <Group gap="xs">
                  <Text fw={600}>{t.subject}</Text>
                  {!questions && <Badge size="sm" variant="light" color={PRIORITY_COLOR[t.priority]}>{PRIORITY_HE[t.priority]}</Badge>}
                  {dir.trigLabel(t.trigger_id) && <Badge size="sm" variant="outline">{dir.trigLabel(t.trigger_id)}</Badge>}
                  {t.series_id && <Badge size="sm" variant="light" color="indigo" leftSection={<IconRepeat size={10} />}>{t.occurrence_on && dayjs(t.occurrence_on).format('DD.MM')}</Badge>}
                  {stillOpen.has(t.id) && <Badge size="sm" variant="light" color="orange">גם הקודמת עוד פתוחה</Badge>}
                  {dir.catLabel(t.category_id) && <Badge size="sm" variant="light" color="cyan">{dir.catLabel(t.category_id)}</Badge>}
                  {!questions && (branches.data?.get(t.id) ?? 0) > 0 && <Badge size="sm" variant="light" color="orange">{branches.data!.get(t.id)} {branches.data!.get(t.id) === 1 ? 'ענף' : 'ענפים'} בטיפול</Badge>}
                </Group>
                <Text size="xs" c="dimmed" lineClamp={1}>
                  {questions ? `${t.created_by === me ? 'שאלת' : `${dir.users.get(t.created_by)?.display_name ?? 'לא ידוע'} שאל/ה`} את ${t.office_task_assignees.map(dir.nameOf).join(', ') || '—'}`
                    : t.office_task_assignees.length ? `בטיפול של ${t.office_task_assignees.map(dir.nameOf).join(', ')}` : 'לא הועברה לטיפול'}
                  {t.office_task_links.length ? ` · ${t.office_task_links.map(dir.linkName).join(', ')}` : ''}
                </Text>
              </Stack>
              <Stack gap={4} align="flex-end">
                {questions ? <Badge color={t.status === 'done' ? 'teal' : 'blue'}>{t.status === 'done' ? 'נענתה' : 'ממתינה לתשובה'}</Badge>
                  : <Badge color={STATUS_COLOR[t.status]}>{STATUS_HE[t.status]}</Badge>}
                <Text size="xs" c="dimmed">{new Date(t.updated_at).toLocaleDateString('he-IL')}</Text>
              </Stack>
            </Group>
          </Card>
        ))}
      </Stack>
      </>}
      {fromLine && <TaskForm dir={dir} initial={{ subject: fromLine.title.slice(0, 300), body: splitPauses(fromLine.details).text, priority: fromLine.priority, assignees: me ? [`u:${me}`] : [] }}
        onClose={() => setFromLine(null)}
        onSaved={async (t, to) => {
          const line = fromLine;
          setFromLine(null);
          try { await linkLineToTask(line, t); } catch (e) { notifications.show({ color: 'red', message: `המשימה נוצרה, אבל השורה בסדר היום לא קושרה: ${(e as Error).message}` }); }
          await qc.invalidateQueries({ queryKey: ['agenda'] });
          setCreated({ task: t, to });
        }} />}
      {adding && <TaskForm dir={dir} question={questions} onClose={() => setAdding(false)} onSaved={(t, to) => { setAdding(false); setCreated({ task: t, to }); }} />}
      {current && <TaskView key={current.id} task={current} dir={dir} onClose={() => setParams({})} />}
    </Stack>
  );
}

// Open branches per task, for the list (decision 142).
function useOpenBranches(ids: string[]) {
  return useQuery({
    queryKey: ['office-task-branches', ids.join(',')], enabled: ids.length > 0,
    queryFn: async () => new Map((must(await supabase.rpc('office_task_open_branches', { p_tasks: ids })) as { task_id: string; open: number }[]).map((r) => [r.task_id, r.open])),
  });
}

// The replies as a tree (decision 142): answer any reply, and end a branch with "טופל".
function Threads({ task, events, dir }: { task: OfficeTask; events: TaskEvent[]; dir: Directory }) {
  const threads = buildThreads(events);
  if (!threads.length) return null;
  const open = openBranches(threads);
  // A branch opened from a reply (decision 260) is shown under that reply, marked; it stays a
  // branch of its own (its own "בטיפול", and the reply it came from stays open too).
  const from = (n: ThreadNode) => (typeof n.event.data?.branched_from === 'string' ? n.event.data.branched_from : null);
  const ids = new Set(events.map((e) => e.id));
  const branchesOf = new Map<string, ThreadNode[]>();
  for (const n of threads) { const f = from(n); if (f && ids.has(f)) branchesOf.set(f, [...(branchesOf.get(f) ?? []), n]); }
  const top = threads.filter((n) => { const f = from(n); return !f || !ids.has(f); });
  return (
    <Stack gap="xs">
      <Group gap="xs">
        <Title order={5}>תגובות</Title>
        {open > 0 ? <Badge color="orange" variant="light">{open} {open === 1 ? 'ענף' : 'ענפים'} בטיפול</Badge> : <Badge color="teal" variant="light">כל הענפים טופלו</Badge>}
      </Group>
      {top.map((n) => <ThreadItem key={n.event.id} node={n} task={task} dir={dir} depth={0} branchesOf={branchesOf} />)}
    </Stack>
  );
}

function ThreadItem({ node, task, dir, depth, branchesOf = new Map(), branch = false }: { node: ThreadNode; task: OfficeTask; dir: Directory; depth: number; branchesOf?: Map<string, ThreadNode[]>; branch?: boolean }) {
  const qc = useQueryClient();
  const access = useAccess();
  const me = useMe();
  const [answering, setAnswering] = useState<'reply' | 'resolve' | null>(null);
  const [editing, setEditing] = useState<TaskEvent | null>(null);
  const e = node.event;
  const name = (id: string | null) => (id ? dir.users.get(id)?.display_name ?? 'לא ידוע' : 'המערכת');
  const canEdit = (x: TaskEvent) => access.isAdmin || x.created_by === me;
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['office-task-events', task.id] });
    await qc.invalidateQueries({ queryKey: ['office-task-branches'] });
  };
  // A reply goes under this one; marked "ענף חדש" (decision 260) it opens a branch of its own,
  // and this one stays open.
  async function add(text: string, files: string[], newBranch: boolean) {
    must(await supabase.from('office_task_events').insert(newBranch && answering === 'reply'
      ? { task_id: task.id, kind: 'reply', parent_id: null, body: text || null, files, data: { branched_from: e.id } }
      : { task_id: task.id, kind: answering, parent_id: e.id, body: text || null, files }));
    setAnswering(null); await refresh();
  }
  // Editing a reply may also make it a separate branch, or put it back under where it came from (decision 261).
  const isBranch = (x: TaskEvent) => !x.parent_id && typeof x.data?.branched_from === 'string';
  const canBranch = (x: TaskEvent) => x.kind === 'reply' && (!!x.parent_id || isBranch(x));
  async function save(x: TaskEvent, text: string, files: string[], branch?: boolean) {
    const r = await supabase.from('office_task_events').update({ body: text || null, files }).eq('id', x.id).select('id');
    if (r.error || !r.data?.length) throw new Error(r.error?.message ?? 'אין הרשאה לערוך');
    if (branch !== undefined && canBranch(x) && branch !== isBranch(x)) must(await supabase.rpc('set_reply_branch', { p_event: x.id, p_branch: branch }));
    setEditing(null); await refresh();
  }
  // Deleting a reply (decision 263) takes what was written under it too: its author may when all
  // of that is theirs; an admin always.
  const tree = (n: ThreadNode): TaskEvent[] => [n.event, ...n.children.flatMap(tree), ...(n.resolved ? [n.resolved] : [])];
  const canRemove = (x: TaskEvent, sub: TaskEvent[]) => access.isAdmin || (x.created_by === me && sub.every((y) => y.created_by === me));
  const remove = (x: TaskEvent, sub: TaskEvent[]) => modals.openConfirmModal({
    title: x.kind === 'resolve' ? 'מחיקת "טופל"' : 'מחיקת תגובה',
    children: <Text size="sm">{x.kind === 'resolve' ? 'הענף יחזור להיות בטיפול.' : sub.length > 1 ? `התגובה תימחק יחד עם ${sub.length - 1} תגובות וסימונים שמתחתיה.` : 'התגובה תימחק.'} אי אפשר לשחזר.</Text>,
    labels: { confirm: 'מחיקה', cancel: 'ביטול' }, confirmProps: { color: 'red' },
    onConfirm: async () => {
      const r = await supabase.from('office_task_events').delete().eq('id', x.id).select('id');
      if (r.error || !r.data?.length) { notifications.show({ color: 'red', message: r.error?.message ?? 'אין הרשאה למחוק' }); return; }
      await refresh();
    },
  });
  const meta = (x: TaskEvent) => <Text span size="xs" c="dimmed">{new Date(x.created_at).toLocaleString('he-IL')}{x.edited_at ? ' · נערך' : ''}</Text>;
  return (
    <Box style={depth ? { borderInlineStart: branch ? '2px dashed var(--mantine-color-violet-5)' : '2px solid var(--mantine-color-gray-3)', paddingInlineStart: 12, marginInlineStart: 6 } : undefined}>
      <Paper withBorder p="xs" radius="md" style={branch ? { borderColor: 'var(--mantine-color-violet-4)', background: 'var(--mantine-color-violet-0)' } : undefined}>
        <Group justify="space-between" gap="xs" wrap="nowrap">
          <Group gap={6} wrap="nowrap">
            {branch && <Badge size="xs" color="violet" variant="filled">ענף חדש</Badge>}
            <Text size="sm"><b>{name(e.created_by)}</b> {meta(e)}{!branch && typeof e.data?.branched_from === 'string' && <Text span size="xs" c="violet"> · ענף חדש מתוך תגובה קודמת</Text>}</Text>
          </Group>
          <Group gap={4} wrap="nowrap">
            {(branchesOf.get(e.id)?.length ?? 0) > 0 && <Badge size="xs" color="violet" variant="light">נפתח ממנה ענף{branchesOf.get(e.id)!.length > 1 ? ` (${branchesOf.get(e.id)!.length})` : ''}</Badge>}
            {node.open && <Badge size="xs" color="orange" variant="light">בטיפול</Badge>}
          </Group>
        </Group>
        {editing?.id === e.id ? (
          <Composer taskId={task.id} initialText={e.body ?? ''} initialFiles={e.files ?? []} submitLabel="שמירה" onCancel={() => setEditing(null)}
            branchOption={canBranch(e)} branchInitial={canBranch(e) ? isBranch(e) : undefined} onSubmit={(t, f, b) => save(e, t, f, canBranch(e) ? b : undefined)} />
        ) : (
          <>
            {e.body && <LinkedText text={e.body} />}
            <TaskFiles files={e.files ?? []} />
            <Group gap={4} mt={4}>
              <Button size="compact-xs" variant="subtle" onClick={() => setAnswering(answering === 'reply' ? null : 'reply')}>תגובה</Button>
              {!node.resolved && <Button size="compact-xs" variant="subtle" color="teal" leftSection={<IconCheck size={12} />} onClick={() => setAnswering(answering === 'resolve' ? null : 'resolve')}>טופל</Button>}
              {canEdit(e) && <Button size="compact-xs" variant="subtle" color="gray" leftSection={<IconPencil size={12} />} onClick={() => setEditing(e)}>עריכה</Button>}
              {canRemove(e, tree(node)) && <Button size="compact-xs" variant="subtle" color="red" leftSection={<IconTrash size={12} />} onClick={() => remove(e, tree(node))}>מחיקה</Button>}
            </Group>
          </>
        )}
        {answering && (
          <Composer taskId={task.id} placeholder={answering === 'resolve' ? 'מה נעשה (לא חובה)' : 'תגובה'} allowEmpty={answering === 'resolve'}
            submitLabel={answering === 'resolve' ? 'סימון כטופל' : 'שליחה'} color={answering === 'resolve' ? 'teal' : undefined}
            branchOption={answering === 'reply'} onCancel={() => setAnswering(null)} onSubmit={add} />
        )}
      </Paper>
      <Stack gap={6} mt={6}>
        {node.children.map((c) => <ThreadItem key={c.event.id} node={c} task={task} dir={dir} depth={depth + 1} branchesOf={branchesOf} />)}
        {(branchesOf.get(node.event.id) ?? []).map((b) => <ThreadItem key={b.event.id} node={b} task={task} dir={dir} depth={depth + 1} branchesOf={branchesOf} branch />)}
        {node.resolved && (
          <Box style={{ borderInlineStart: '2px solid var(--mantine-color-teal-4)', paddingInlineStart: 12, marginInlineStart: 6 }}>
            <Group gap={4}>
              <Text size="sm" c="teal"><IconCheck size={14} style={{ verticalAlign: 'middle' }} /> <b>טופל</b> · {name(node.resolved.created_by)} · {meta(node.resolved)}</Text>
              {canEdit(node.resolved) && editing?.id !== node.resolved.id && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setEditing(node.resolved)}>עריכה</Button>}
              {canRemove(node.resolved, [node.resolved]) && editing?.id !== node.resolved.id && <Button size="compact-xs" variant="subtle" color="red" onClick={() => remove(node.resolved!, [node.resolved!])}>מחיקה</Button>}
            </Group>
            {editing?.id === node.resolved.id ? (
              <Composer taskId={task.id} initialText={node.resolved.body ?? ''} initialFiles={node.resolved.files ?? []} allowEmpty submitLabel="שמירה"
                onCancel={() => setEditing(null)} onSubmit={(t, f) => save(node.resolved!, t, f)} />
            ) : (
              <>
                {node.resolved.body && <LinkedText text={node.resolved.body} />}
                <TaskFiles files={node.resolved.files ?? []} />
              </>
            )}
          </Box>
        )}
      </Stack>
    </Box>
  );
}

// Pictures of a task's replies: private bucket "tasks", "<task id>/<random>-<name>" (decision 143).
const safeFile = (n: string) => n.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-80) || 'image';
async function uploadTaskFiles(taskId: string, files: File[]): Promise<string[]> {
  const out: string[] = [];
  for (const f of files) {
    const path = `${taskId}/${crypto.randomUUID()}-${safeFile(f.name)}`;
    const up = await supabase.storage.from('tasks').upload(path, f, { contentType: f.type || undefined });
    if (up.error) throw new Error(`העלאת ${f.name} נכשלה: ${up.error.message}`);
    out.push(path);
  }
  return out;
}

function TaskFiles({ files, onRemove }: { files: string[]; onRemove?: (f: string) => void }) {
  const urls = useQuery({
    queryKey: ['task-files', files.join('|')], enabled: files.length > 0, staleTime: 50 * 60_000,
    queryFn: async () => new Map((must(await supabase.storage.from('tasks').createSignedUrls(files, 3600)) as { path: string | null; signedUrl: string }[]).map((x) => [x.path ?? '', x.signedUrl])),
  });
  if (!files.length) return null;
  return (
    <Group gap={6} mt={4}>
      {files.map((f) => (
        <Box key={f} pos="relative">
          <Anchor href={urls.data?.get(f)} target="_blank" rel="noopener noreferrer">
            {/\.(jpe?g|png|webp|gif|heic)$/i.test(f)
              ? <Image src={urls.data?.get(f)} w={96} h={72} fit="cover" radius="sm" alt={f.split('/').pop()} fallbackSrc="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
              : <Group gap={4} w={150} h={72} px={6} wrap="nowrap" style={{ border: '1px solid var(--mantine-color-gray-3)', borderRadius: 4 }}>
                  <IconFile size={20} style={{ flexShrink: 0 }} /><Text size="xs" lineClamp={3} style={{ wordBreak: 'break-all' }}>{f.split('/').pop()!.replace(/^[0-9a-f-]{36}-/, '')}</Text></Group>}
          </Anchor>
          {onRemove && <ActionIcon size="xs" color="red" variant="filled" pos="absolute" top={2} left={2} onClick={() => onRemove(f)} aria-label="הסרה"><IconX size={10} /></ActionIcon>}
        </Box>
      ))}
    </Group>
  );
}

// An AI summary of the task, made only when the button is pressed (decision 222): what it is,
// what was done, what is open; and a table when the task holds data that reads best as one.
function AiSummary({ taskId }: { taskId: string }) {
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ summary: string; table: { columns: string[]; rows: string[][] } | null } | null>(null);
  async function run() {
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('task-ai', { body: { task_id: taskId } });
      if (error) {
        let msg = error.message;
        try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* keep */ }
        throw new Error(msg);
      }
      setOut(data);
    } catch (e) { notifications.show({ color: 'red', title: 'הסיכום נכשל', message: (e as Error).message }); } finally { setBusy(false); }
  }
  return (
    <Paper withBorder p="sm" bg={out ? 'violet.0' : undefined}>
      <Group justify="space-between">
        <Text size="sm" fw={600} c="violet.8">סיכום AI</Text>
        <Button size="compact-xs" variant="light" color="violet" loading={busy} onClick={run}>{out ? 'סיכום מחדש' : 'סיכום AI של המשימה'}</Button>
      </Group>
      {out && <Stack gap="xs" mt="xs">
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{out.summary}</Text>
        {out.table && out.table.rows.length > 0 && (
          <Table.ScrollContainer minWidth={400}>
            <Table fz="xs" withTableBorder withColumnBorders verticalSpacing={3}>
              <Table.Thead><Table.Tr>{out.table.columns.map((c, i) => <Table.Th key={i}>{c}</Table.Th>)}</Table.Tr></Table.Thead>
              <Table.Tbody>{out.table.rows.map((r, i) => <Table.Tr key={i}>{r.map((c, j) => <Table.Td key={j}>{c}</Table.Td>)}</Table.Tr>)}</Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
        <AiFollowUp fn="task-ai" body={{ task_id: taskId }} />
        <Text size="10px" c="dimmed">נוצר ע"י AI מתוך המשימה והתגובות; לא נשמר. כדאי לבדוק מול המשימה.</Text>
      </Stack>}
    </Paper>
  );
}

// A picture pasted into a text (Ctrl+V of a screenshot or a copied image) is attached, not typed
// (decision 220); text pasted stays text.
function pasteFiles(add: (files: File[]) => void) {
  return (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter((f): f is File => !!f)
      .map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `תמונה-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}${i ? `-${i}` : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })));
    if (!files.length) return;
    e.preventDefault();
    add(files);
    notifications.show({ color: 'teal', message: files.length === 1 ? 'התמונה צורפה' : `${files.length} קבצים צורפו` });
  };
}

function AddImages({ files, onChange }: { files: File[]; onChange: (f: File[]) => void }) {
  return (
    <Group gap={4}>
      <FileButton multiple accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip" onChange={(f) => onChange([...files, ...f])}>
        {(props) => <Button {...props} size="compact-xs" variant="subtle" leftSection={<IconPhoto size={14} />}>הוספת תמונה או קובץ</Button>}
      </FileButton>
      {files.map((f, i) => (
        <Badge key={i} size="sm" variant="light" rightSection={<IconX size={10} style={{ cursor: 'pointer' }} onClick={() => onChange(files.filter((_, j) => j !== i))} />}>{f.name}</Badge>
      ))}
    </Group>
  );
}

// Writing or editing a reply: text, a link, pictures (decision 143).
function Composer({ taskId, initialText = '', initialFiles = [], placeholder, submitLabel, allowEmpty, color, branchOption, branchInitial, onCancel, onSubmit }: {
  taskId: string; initialText?: string; initialFiles?: string[]; placeholder?: string; submitLabel: string; allowEmpty?: boolean; color?: string;
  branchOption?: boolean; branchInitial?: boolean;
  onCancel: () => void; onSubmit: (text: string, files: string[], newBranch: boolean) => Promise<void>;
}) {
  const [text, setText] = useState(initialText);
  const [newBranch, setNewBranch] = useState(!!branchInitial);
  const [kept, setKept] = useState(initialFiles);
  const [fresh, setFresh] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const empty = !text.trim() && !kept.length && !fresh.length;
  async function go() {
    setBusy(true);
    try { await onSubmit(text.trim(), [...kept, ...await uploadTaskFiles(taskId, fresh)], newBranch); }
    catch (err) { notifications.show({ color: 'red', message: (err as Error).message }); }
    finally { setBusy(false); }
  }
  return (
    <Stack gap={4} mt={4}>
      <Textarea size="xs" autosize minRows={1} placeholder={placeholder} value={text} onChange={(x) => setText(x.currentTarget.value)} onPaste={pasteFiles((f) => setFresh((x) => [...x, ...f]))} />
      <TaskFiles files={kept} onRemove={(f) => setKept((k) => k.filter((x) => x !== f))} />
      <Group gap={4} justify="space-between">
        <Group gap={4}>
          <AddLink onAdd={(l) => setText((t) => append(t, l))} />
          <AddImages files={fresh} onChange={setFresh} />
          {branchOption && <Tooltip label="התגובה תיפתח כענף חדש בפני עצמו, והענף הזה נשאר פתוח">
            <Checkbox size="xs" ml={6} label={branchInitial !== undefined ? 'ענף נפרד' : 'ענף חדש'} checked={newBranch} onChange={(x) => setNewBranch(x.currentTarget.checked)} /></Tooltip>}
        </Group>
        <Group gap={4}>
          <Button size="compact-xs" variant="default" onClick={onCancel}>ביטול</Button>
          <Button size="compact-xs" color={color} onClick={go} loading={busy} disabled={!allowEmpty && empty}>{submitLabel}</Button>
        </Group>
      </Group>
    </Stack>
  );
}

/** "לקבוע ביומן" (decision 314): an event in the team calendar for the task, with the people on it,
 *  and the dates already set for it. The event comes into the agenda of everyone in it. */
function TaskSchedule({ taskId }: { taskId: string }) {
  const q = useTaskEvents(taskId);
  const navigate = useNavigate();
  const from = startOfDay(new Date());
  const occs = expand(q.data ?? [], addDays(from, -7), addDays(from, 60)).slice(0, 4);
  return (
    <Group gap="xs" align="center">
      <Text size="sm" fw={600} w={80}>ביומן:</Text>
      {occs.map((o) => (
        <Badge key={o.event.id + o.day} color={o.start < from ? 'gray' : 'blue'} variant="light" style={{ cursor: 'pointer', textTransform: 'none' }}
          onClick={() => navigate(`/calendar?e=${o.event.id}&d=${o.day}`)}>
          נקבע ל{DAY_HE[o.start.getDay()]} {o.start.getDate()}.{o.start.getMonth() + 1}{o.event.all_day ? '' : ` ${hhmm(o.start)}`}</Badge>
      ))}
      <Button size="compact-xs" variant="subtle" leftSection={<IconCalendarEvent size={12} />} onClick={() => navigate(`/calendar?task=${taskId}`)}>
        {occs.length ? 'לקבוע עוד מועד' : 'לקבוע ביומן'}</Button>
    </Group>
  );
}

/** An agenda line made into a task (decision 325). When the task is mine, the database has already
 *  pulled it into my agenda as a new line: what was mine on the old line (the hour, the length, the
 *  minutes worked, the notes, a pin) moves to it and the old line goes. Otherwise the old line itself
 *  becomes the task's line. */
async function linkLineToTask(line: AgendaItem, t: OfficeTask) {
  const mine = { due_at: line.due_at, fixed_time: line.fixed_time, estimate_minutes: line.estimate_minutes, worked_minutes: line.worked_minutes ?? 0,
    planned_at: line.planned_at ?? null, started_at: line.started_at, details: line.details ?? null };
  const pulled = must(await supabase.from('agenda_items').select('id').eq('source_kind', 'task').eq('source_id', t.id).neq('id', line.id)) as { id: string }[];
  if (pulled.length) {
    must(await supabase.from('agenda_items').update(mine).eq('id', pulled[0].id).select('id'));
    must(await supabase.from('agenda_items').delete().eq('id', line.id).select('id'));
  } else {
    must(await supabase.from('agenda_items').update({ source_kind: 'task', source_id: t.id, source_label: t.subject.slice(0, 300), source_path: `/tasks?task=${t.id}` })
      .eq('id', line.id).select('id'));
  }
}
