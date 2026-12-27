import { ActionIcon, Alert, Badge, Box, Button, Checkbox, Group, Modal, MultiSelect, NumberInput, Paper, ScrollArea, SegmentedControl, Select, Stack, Text, TextInput, Textarea, Title, Tooltip } from '@mantine/core';
import { DateInput, TimeInput } from '@mantine/dates';
import { notifications } from '@mantine/notifications';
import { IconCalendarPlus, IconChevronLeft, IconChevronRight, IconMapPin, IconRepeat, IconUsersGroup } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMe } from '../components/ManualTopics';
import { useAccess } from '../lib/access';
import {
  addDays, DAY_HE, dayKey, expand, freeSlots, hhmm, KIND_COLOR, KIND_HE, layoutDay, onDay, peopleOf, REPEAT_HE, startOfDay, startOfWeek,
  type CalEvent, type CalKind, type CalRepeat, type Occurrence, type Slot,
} from '../lib/calendar';
import { must, supabase } from '../lib/supabase';

// The team calendar (decision 308): every employee's meetings, syncs and absences in one week
// view, and the hours when chosen employees are all free. Everyone on staff sees all of it;
// whoever wrote an event changes it.

interface Person { user_id: string; display_name: string; client_party_id: string | null }

function useStaff() {
  return useQuery({
    queryKey: ['task-people'],
    queryFn: async () => must(await supabase.rpc('task_people')) as Person[],
    select: (rows) => rows.filter((p) => !p.client_party_id),
  });
}

type Row = Omit<CalEvent, 'people' | 'skips'> & { calendar_event_people: { user_id: string }[]; calendar_event_skips: { occurs_on: string }[] };

function useEvents(from: Date, to: Date) {
  return useQuery({
    queryKey: ['calendar', from.toISOString(), to.toISOString()],
    queryFn: async () => {
      const rows = must(await supabase.from('calendar_events')
        .select('id, title, details, kind, location, starts_at, ends_at, all_day, repeat, repeat_until, created_by, calendar_event_people(user_id), calendar_event_skips(occurs_on)')
        .lt('starts_at', to.toISOString())
        .or(`ends_at.gt.${from.toISOString()},repeat.neq.none`)) as Row[];
      return rows.map(({ calendar_event_people, calendar_event_skips, ...e }) => ({
        ...e, people: calendar_event_people.map((p) => p.user_id), skips: calendar_event_skips.map((s) => s.occurs_on),
      })) as CalEvent[];
    },
  });
}

const HOUR_PX = 44;
// An hour range kept left to right inside Hebrew text (otherwise 09:00–09:30 shows as 09:30–09:00).
const timeRange = (a: Date, b: Date) => `\u2066${hhmm(a)}–${hhmm(b)}\u2069`;
const FIRST_HOUR = 7, LAST_HOUR = 21;

export function TeamCalendar() {
  const me = useMe();
  const staff = useStaff();
  const [params, setParams] = useSearchParams();
  const [week, setWeek] = useState(() => startOfWeek(params.get('d') ? new Date(params.get('d')!) : new Date()));
  const [filter, setFilter] = useState<string[]>([]);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [viewing, setViewing] = useState<Occurrence | null>(null);
  const [finding, setFinding] = useState(false);
  const weekEnd = addDays(week, 7);
  const q = useEvents(week, weekEnd);
  const names = useMemo(() => new Map((staff.data ?? []).map((p) => [p.user_id, p.display_name])), [staff.data]);

  const occs = useMemo(() => {
    const all = expand(q.data ?? [], week, weekEnd);
    return filter.length ? all.filter((o) => peopleOf(o.event).some((u) => filter.includes(u))) : all;
  }, [q.data, week, weekEnd.getTime(), filter]);   // eslint-disable-line react-hooks/exhaustive-deps

  // A link to one event (/calendar?e=<id>&d=<day>) opens it.
  useEffect(() => {
    const id = params.get('e');
    if (!id || !q.data) return;
    const o = expand(q.data, week, weekEnd).find((x) => x.event.id === id && (!params.get('d') || x.day === params.get('d')));
    if (o) setViewing(o);
    setParams({}, { replace: true });
  }, [q.data]);   // eslint-disable-line react-hooks/exhaustive-deps

  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const today = dayKey(new Date());
  const people = (staff.data ?? []).map((p) => ({ value: p.user_id, label: p.display_name }));

  return (
    <Stack maw={1400}>
      <Group justify="space-between">
        <Title order={2}>יומן צוות</Title>
        <Group gap="xs">
          <Button size="xs" variant="light" color="violet" leftSection={<IconUsersGroup size={16} />} onClick={() => setFinding(true)}>מציאת זמן משותף</Button>
          <Button size="xs" leftSection={<IconCalendarPlus size={16} />} onClick={() => setEditing(newDraft(me, nextHour()))}>אירוע חדש</Button>
        </Group>
      </Group>
      <Group justify="space-between" wrap="wrap">
        <Group gap={4}>
          <ActionIcon variant="default" onClick={() => setWeek(addDays(week, -7))} aria-label="שבוע קודם"><IconChevronRight size={16} /></ActionIcon>
          <Button size="xs" variant="default" onClick={() => setWeek(startOfWeek(new Date()))}>השבוע</Button>
          <ActionIcon variant="default" onClick={() => setWeek(addDays(week, 7))} aria-label="שבוע הבא"><IconChevronLeft size={16} /></ActionIcon>
          <Text fw={600} ms="sm">{week.toLocaleDateString('he-IL', { day: 'numeric', month: 'long' })} – {addDays(week, 6).toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: 'numeric' })}</Text>
        </Group>
        <Group gap="xs">
          <MultiSelect size="xs" w={320} placeholder="כל העובדים" data={people} value={filter} onChange={setFilter} clearable searchable />
          {me && !filter.includes(me) && <Button size="xs" variant="subtle" onClick={() => setFilter([me])}>רק שלי</Button>}
        </Group>
      </Group>
      {q.error && <Alert color="red">{(q.error as Error).message}</Alert>}

      <Paper withBorder p={0}>
        <ScrollArea>
          <Box miw={900}>
            {/* Day headers and the all-day row. */}
            <Box style={{ display: 'grid', gridTemplateColumns: `48px repeat(7, 1fr)`, borderBottom: '1px solid var(--mantine-color-gray-3)' }}>
              <Box />
              {days.map((d) => {
                const allDay = occs.filter((o) => (o.event.all_day || o.end.getTime() - o.start.getTime() >= 86400000) && onDay(o, d));
                return (
                  <Box key={dayKey(d)} p={4} style={{ borderInlineStart: '1px solid var(--mantine-color-gray-3)', background: dayKey(d) === today ? 'var(--mantine-color-blue-0)' : undefined }}>
                    <Text size="sm" fw={600} ta="center">{DAY_HE[d.getDay()]} {d.getDate()}.{d.getMonth() + 1}</Text>
                    <Stack gap={2} mt={2}>
                      {allDay.map((o) => (
                        <Badge key={o.event.id + o.day} color={KIND_COLOR[o.event.kind]} variant="light" radius="sm" fullWidth style={{ cursor: 'pointer', textTransform: 'none' }}
                          onClick={() => setViewing(o)}>{o.event.title}{o.event.kind === 'absence' ? ` · ${peopleOf(o.event).map((u) => names.get(u) ?? '').join(', ')}` : ''}</Badge>
                      ))}
                    </Stack>
                  </Box>
                );
              })}
            </Box>
            {/* The hours. */}
            <Box style={{ display: 'grid', gridTemplateColumns: `48px repeat(7, 1fr)` }}>
              <Box>
                {Array.from({ length: LAST_HOUR - FIRST_HOUR }, (_, i) => (
                  <Box key={i} h={HOUR_PX}><Text size="xs" c="dimmed" ta="center">{String(FIRST_HOUR + i).padStart(2, '0')}:00</Text></Box>
                ))}
              </Box>
              {days.map((d) => {
                const timed = occs.filter((o) => !o.event.all_day && o.end.getTime() - o.start.getTime() < 86400000 && onDay(o, d));
                return (
                  <Box key={dayKey(d)} pos="relative" h={HOUR_PX * (LAST_HOUR - FIRST_HOUR)}
                    style={{ borderInlineStart: '1px solid var(--mantine-color-gray-3)', background: dayKey(d) === today ? 'var(--mantine-color-blue-0)' : undefined,
                      backgroundImage: `repeating-linear-gradient(to bottom, var(--mantine-color-gray-2) 0, var(--mantine-color-gray-2) 1px, transparent 1px, transparent ${HOUR_PX}px)` }}
                    onDoubleClick={(ev) => {
                      const y = ev.clientY - (ev.currentTarget as HTMLElement).getBoundingClientRect().top;
                      const minutes = Math.floor(y / HOUR_PX * 2) * 30;
                      setEditing(newDraft(me, new Date(d.getFullYear(), d.getMonth(), d.getDate(), FIRST_HOUR, minutes)));
                    }}>
                    {layoutDay(timed).map(({ occ, col, cols }) => {
                      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), FIRST_HOUR).getTime();
                      const top = Math.max(0, (occ.start.getTime() - dayStart) / 3600000 * HOUR_PX);
                      const bottom = Math.min(HOUR_PX * (LAST_HOUR - FIRST_HOUR), (occ.end.getTime() - dayStart) / 3600000 * HOUR_PX);
                      const c = KIND_COLOR[occ.event.kind];
                      return (
                        <Box key={occ.event.id + occ.day} onClick={() => setViewing(occ)} title={occ.event.title}
                          style={{ position: 'absolute', top, height: Math.max(18, bottom - top - 2), insetInlineStart: `calc(${(col / cols) * 100}% + 2px)`, width: `calc(${100 / cols}% - 4px)`,
                            background: `var(--mantine-color-${c}-light)`, borderInlineStart: `3px solid var(--mantine-color-${c}-6)`, borderRadius: 4, padding: '1px 4px', overflow: 'hidden', cursor: 'pointer' }}>
                          {bottom - top < 36
                            ? <Text size="xs" lh={1.3} truncate><b>{occ.event.title}</b> {hhmm(occ.start)}</Text>
                            : <>
                                <Text size="xs" fw={600} lh={1.2} truncate>{occ.event.title}</Text>
                                <Text size="xs" c="dimmed" lh={1.2} truncate>{timeRange(occ.start, occ.end)} · {peopleOf(occ.event).map((u) => (names.get(u) ?? '').split(' ')[0]).join(', ')}</Text>
                              </>}
                        </Box>
                      );
                    })}
                  </Box>
                );
              })}
            </Box>
          </Box>
        </ScrollArea>
      </Paper>
      <Text size="xs" c="dimmed">לחיצה כפולה על שעה פנויה פותחת אירוע חדש בשעה הזאת. כל העובדים רואים את היומן; מי שכתב אירוע הוא שמשנה אותו.</Text>

      {editing && <EventForm draft={editing} people={people} onClose={() => setEditing(null)} />}
      {viewing && <EventView occ={viewing} names={names} me={me} onClose={() => setViewing(null)}
        onEdit={() => { setEditing(draftOf(viewing.event)); setViewing(null); }} />}
      {finding && <FindTime me={me} people={people} week={week} onClose={() => setFinding(false)}
        onPick={(slot, who, minutes) => { setFinding(false); setEditing({ ...newDraft(me, slot.start, minutes), people: who, kind: 'sync' }); }} />}
    </Stack>
  );
}

// ---- One event --------------------------------------------------------------------------------

interface Draft {
  id?: string; title: string; details: string; kind: CalKind; location: string;
  date: string; endDate: string; start: string; end: string; all_day: boolean;
  repeat: CalRepeat; repeat_until: string; people: string[];
}

const nextHour = () => { const d = new Date(); d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1); return d; };
function newDraft(me: string, start: Date, minutes = 60): Draft {
  const end = new Date(start.getTime() + minutes * 60000);
  return { title: '', details: '', kind: 'meeting', location: '', date: dayKey(start), endDate: dayKey(start), start: hhmm(start), end: hhmm(end),
    all_day: false, repeat: 'none', repeat_until: '', people: me ? [me] : [] };
}
function draftOf(e: CalEvent): Draft {
  const s = new Date(e.starts_at), en = new Date(e.ends_at);
  return { id: e.id, title: e.title, details: e.details ?? '', kind: e.kind, location: e.location ?? '', date: dayKey(s),
    endDate: dayKey(e.all_day ? addDays(en, -1) : en), start: hhmm(s), end: hhmm(en), all_day: e.all_day, repeat: e.repeat,
    repeat_until: e.repeat_until ?? '', people: e.people };
}
const at = (day: string, time: string) => dayjs(`${day}T${time || '00:00'}`).toDate();

function EventForm({ draft, people, onClose }: { draft: Draft; people: { value: string; label: string }[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState(draft);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const starts = d.all_day ? at(d.date, '00:00') : at(d.date, d.start);
  const ends = d.all_day ? addDays(at(d.endDate < d.date ? d.date : d.endDate, '00:00'), 1) : at(d.date, d.end);
  const valid = d.title.trim() && ends > starts;

  async function save() {
    setBusy(true);
    try {
      const fields = { title: d.title.trim(), details: d.details.trim() || null, kind: d.kind, location: d.location.trim() || null,
        starts_at: starts.toISOString(), ends_at: ends.toISOString(), all_day: d.all_day, repeat: d.repeat,
        repeat_until: d.repeat !== 'none' && d.repeat_until ? d.repeat_until : null };
      let id = d.id;
      if (id) must(await supabase.from('calendar_events').update(fields).eq('id', id).select('id').single());
      else id = (must(await supabase.from('calendar_events').insert(fields).select('id').single()) as { id: string }).id;
      // Who is in it: replace the list.
      must(await supabase.from('calendar_event_people').delete().eq('event_id', id).select('event_id'));
      if (d.people.length) must(await supabase.from('calendar_event_people').insert(d.people.map((u) => ({ event_id: id, user_id: u }))).select('event_id'));
      notifications.show({ color: 'teal', message: d.id ? 'נשמר' : 'נוסף ליומן' });
      qc.invalidateQueries({ queryKey: ['calendar'] });
      onClose();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
  }

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{d.id ? 'עריכת אירוע' : 'אירוע חדש'}</Text>} size="lg">
      <Stack gap="sm">
        <TextInput label="כותרת" value={d.title} onChange={(e) => set({ title: e.currentTarget.value })} data-autofocus required />
        <SegmentedControl value={d.kind} onChange={(k) => set({ kind: k as CalKind, all_day: k === 'absence' ? true : d.all_day })}
          data={(Object.keys(KIND_HE) as CalKind[]).map((k) => ({ value: k, label: KIND_HE[k] }))} />
        <Group align="end">
          <DateInput label={d.all_day ? 'מתאריך' : 'תאריך'} valueFormat="DD.MM.YYYY" value={d.date} w={150}
            onChange={(x) => x && set({ date: dayjs(x).format('YYYY-MM-DD'), endDate: d.endDate < dayjs(x).format('YYYY-MM-DD') ? dayjs(x).format('YYYY-MM-DD') : d.endDate })} />
          {d.all_day
            ? <DateInput label="עד תאריך" valueFormat="DD.MM.YYYY" value={d.endDate} minDate={d.date} w={150} onChange={(x) => x && set({ endDate: dayjs(x).format('YYYY-MM-DD') })} />
            : <>
                <TimeInput label="משעה" value={d.start} w={110} onChange={(e) => {
                  const v = e.currentTarget.value;
                  // Keep the length when the start moves.
                  const len = at(d.date, d.end).getTime() - at(d.date, d.start).getTime();
                  set({ start: v, end: v && len > 0 ? hhmm(new Date(at(d.date, v).getTime() + len)) : d.end });
                }} />
                <TimeInput label="עד שעה" value={d.end} w={110} onChange={(e) => set({ end: e.currentTarget.value })} />
              </>}
          <Checkbox label="כל היום" checked={d.all_day} onChange={(e) => set({ all_day: e.currentTarget.checked })} mb={8} />
        </Group>
        <Group align="end">
          <Select label="חוזר" w={150} value={d.repeat} onChange={(x) => set({ repeat: (x ?? 'none') as CalRepeat })} allowDeselect={false}
            data={(Object.keys(REPEAT_HE) as CalRepeat[]).map((r) => ({ value: r, label: REPEAT_HE[r] }))} />
          {d.repeat !== 'none' && <DateInput label="עד (לא חובה)" valueFormat="DD.MM.YYYY" value={d.repeat_until || null} minDate={d.date} w={150} clearable
            onChange={(x) => set({ repeat_until: x ? dayjs(x).format('YYYY-MM-DD') : '' })} />}
        </Group>
        <MultiSelect label={d.kind === 'absence' ? 'מי נעדר' : 'משתתפים'} data={people} value={d.people} onChange={(p) => set({ people: p })} searchable />
        <TextInput label="מקום או קישור לשיחה" value={d.location} onChange={(e) => set({ location: e.currentTarget.value })} />
        <Textarea label="פרטים" autosize minRows={2} value={d.details} onChange={(e) => set({ details: e.currentTarget.value })} />
        {!valid && d.title.trim() && <Text size="sm" c="red">שעת הסיום צריכה להיות אחרי שעת ההתחלה.</Text>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>ביטול</Button>
          <Button onClick={save} loading={busy} disabled={!valid}>שמירה</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function EventView({ occ, names, me, onClose, onEdit }: { occ: Occurrence; names: Map<string, string>; me: string; onClose: () => void; onEdit: () => void }) {
  const qc = useQueryClient();
  const access = useAccess();
  const e = occ.event;
  const mine = e.created_by === me || access.isAdmin;
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try { await f(); notifications.show({ color: 'teal', message: msg }); qc.invalidateQueries({ queryKey: ['calendar'] }); onClose(); }
    catch (x) { notifications.show({ color: 'red', message: (x as Error).message }); } finally { setBusy(false); }
  };
  const when = e.all_day
    ? (occ.end.getTime() - occ.start.getTime() > 86400000
        ? `${occ.start.toLocaleDateString('he-IL')} – ${addDays(occ.end, -1).toLocaleDateString('he-IL')}`
        : `${DAY_HE[occ.start.getDay()]} ${occ.start.toLocaleDateString('he-IL')}, כל היום`)
    : `${DAY_HE[occ.start.getDay()]} ${occ.start.toLocaleDateString('he-IL')}, ${timeRange(occ.start, occ.end)}`;
  const toAgenda = () => run(async () => must(await supabase.from('agenda_items').insert({
    title: e.title, details: e.details, due_at: occ.start.toISOString(), fixed_time: !e.all_day,
    estimate_minutes: e.all_day ? null : Math.min(1440, Math.round((occ.end.getTime() - occ.start.getTime()) / 60000)),
    source_label: 'יומן צוות', source_path: `/calendar?e=${e.id}&d=${occ.day}`,
  }).select('id')), 'נוסף לסדר היום');

  return (
    <Modal opened onClose={onClose} title={<Group gap={6}><Badge color={KIND_COLOR[e.kind]} variant="light">{KIND_HE[e.kind]}</Badge><Text fw={600}>{e.title}</Text></Group>} size="md">
      <Stack gap="xs">
        <Text size="sm">{when}</Text>
        {e.repeat !== 'none' && <Group gap={4}><IconRepeat size={14} /><Text size="sm">{REPEAT_HE[e.repeat]}{e.repeat_until ? ` עד ${dayjs(e.repeat_until).format('DD.MM.YYYY')}` : ''}</Text></Group>}
        {e.location && <Group gap={4} wrap="nowrap"><IconMapPin size={14} />
          {/^https?:\/\//.test(e.location) ? <Text size="sm" component="a" href={e.location} target="_blank" rel="noreferrer" c="blue">{e.location}</Text> : <Text size="sm">{e.location}</Text>}</Group>}
        <Group gap={4}>{peopleOf(e).map((u) => <Badge key={u} variant="default" radius="sm" style={{ textTransform: 'none' }}>{names.get(u) ?? 'משתמש'}</Badge>)}</Group>
        {e.details && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{e.details}</Text>}
        <Text size="xs" c="dimmed">נכתב על ידי {e.created_by ? names.get(e.created_by) ?? 'משתמש' : '—'}</Text>
        <Group justify="space-between" mt="sm">
          <Button size="xs" variant="light" color="violet" onClick={toAgenda} loading={busy}>הוסף לסדר היום שלי</Button>
          {mine && <Group gap="xs">
            {e.repeat !== 'none' && <Tooltip label="רק המועד הזה לא יתקיים"><Button size="xs" variant="default" disabled={busy}
              onClick={() => run(async () => must(await supabase.from('calendar_event_skips').insert({ event_id: e.id, occurs_on: occ.day }).select('event_id')), 'המועד בוטל')}>ביטול המועד הזה</Button></Tooltip>}
            <Button size="xs" variant="default" color="red" disabled={busy}
              onClick={() => { if (confirmDelete(e)) run(async () => must(await supabase.from('calendar_events').delete().eq('id', e.id).select('id')), 'נמחק'); }}>
              {e.repeat !== 'none' ? 'מחיקת כל הסדרה' : 'מחיקה'}</Button>
            <Button size="xs" onClick={onEdit}>עריכה</Button>
          </Group>}
        </Group>
      </Stack>
    </Modal>
  );
}
const confirmDelete = (e: CalEvent) => window.confirm(e.repeat !== 'none' ? `למחוק את "${e.title}" בכל המועדים?` : `למחוק את "${e.title}"?`);

// ---- Common free time -------------------------------------------------------------------------

function FindTime({ me, people, week, onClose, onPick }: {
  me: string; people: { value: string; label: string }[]; week: Date; onClose: () => void; onPick: (s: Slot, who: string[], minutes: number) => void;
}) {
  const [who, setWho] = useState<string[]>(me ? [me] : []);
  const [minutes, setMinutes] = useState('30');
  const [hours, setHours] = useState<[number, number]>([9, 18]);
  const [span, setSpan] = useState<'2' | '1'>('2');
  const from = startOfDay(new Date()) > week ? startOfDay(new Date()) : week;
  const to = addDays(week, 7 * Number(span));
  const q = useEvents(from, to);
  const days: Date[] = [];
  for (let d = from; d < to; d = addDays(d, 1)) days.push(d);
  const slots = q.data ? freeSlots(expand(q.data, from, to), who, days, Number(minutes), { dayStart: hours[0], dayEnd: hours[1], workDays: [0, 1, 2, 3, 4], notBefore: new Date() }) : [];
  const byDay = new Map<string, Slot[]>();
  for (const s of slots) byDay.set(dayKey(s.start), [...(byDay.get(dayKey(s.start)) ?? []), s]);

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>מציאת זמן משותף</Text>} size="lg">
      <Stack gap="sm">
        <MultiSelect label="מי צריך להיות" data={people} value={who} onChange={setWho} searchable />
        <Group align="end">
          <Select label="משך" w={120} value={minutes} onChange={(x) => setMinutes(x ?? '30')} allowDeselect={false}
            data={[['15', 'רבע שעה'], ['30', 'חצי שעה'], ['45', '45 דקות'], ['60', 'שעה'], ['90', 'שעה וחצי'], ['120', 'שעתיים']].map(([value, label]) => ({ value, label }))} />
          <NumberInput label="משעה" w={80} min={0} max={23} value={hours[0]} onChange={(x) => setHours([Number(x) || 0, hours[1]])} />
          <NumberInput label="עד שעה" w={80} min={1} max={24} value={hours[1]} onChange={(x) => setHours([hours[0], Number(x) || 24])} />
          <SegmentedControl value={span} onChange={(x) => setSpan(x as '1' | '2')} data={[{ value: '1', label: 'השבוע' }, { value: '2', label: 'שבועיים' }]} />
        </Group>
        <Text size="xs" c="dimmed">ימים א'–ה'. נחשב תפוס כל אירוע שאחד מהם משתתף בו, כולל היעדרות. סדר היום האישי לא נכלל (הוא פרטי).</Text>
        {who.length === 0 ? <Text size="sm" c="dimmed">בחרו עובדים.</Text>
          : q.isLoading ? <Text size="sm" c="dimmed">טוען…</Text>
          : !slots.length ? <Text size="sm">אין זמן פנוי משותף בטווח הזה.</Text>
          : <ScrollArea.Autosize mah={360}><Stack gap={6}>
              {[...byDay.entries()].map(([k, list]) => (
                <Group key={k} gap={6} align="start" wrap="nowrap">
                  <Text size="sm" fw={600} w={110}>{DAY_HE[list[0].start.getDay()]} {dayjs(k).format('D.M')}</Text>
                  <Group gap={4}>{list.map((s) => (
                    <Button key={s.start.toISOString()} size="compact-xs" variant="light" onClick={() => onPick(s, who, Number(minutes))}>
                      {timeRange(s.start, s.end)}</Button>
                  ))}</Group>
                </Group>
              ))}
            </Stack></ScrollArea.Autosize>}
        <Text size="xs" c="dimmed">לחיצה על זמן פותחת סנכרון חדש בתחילתו, עם העובדים שנבחרו.</Text>
      </Stack>
    </Modal>
  );
}
