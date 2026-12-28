import { ActionIcon, Alert, Badge, Box, Button, Checkbox, Group, Modal, MultiSelect, Paper, ScrollArea, SegmentedControl, Select, Stack, Switch, Table, Text, TextInput, Textarea, Title, Tooltip } from '@mantine/core';
import { DateInput, TimeInput } from '@mantine/dates';
import { notifications } from '@mantine/notifications';
import { IconCalendarPlus, IconChevronLeft, IconChevronRight, IconClock, IconListCheck, IconMapPin, IconRepeat, IconUsersGroup } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAgenda } from '../components/Agenda';
import { useMe } from '../components/ManualTopics';
import { useAccess } from '../lib/access';
import { averageMinutes, planMinutes, type AgendaItem } from '../lib/agenda';
import { useCalendarToAgenda, useEvents, useStaff, useWorkHours } from '../lib/calendarData';
import { notToday, planDays, type PlanBlock } from '../lib/dayPlan';
import { commonWindow, dayOffNote, DEFAULT_WEEK, workWindow, windowText, type WorkDay, type WorkHour } from '../lib/workHours';
import {
  addDays, DAY_HE, dayKey, expand, freeSlots, hhmm, KIND_COLOR, KIND_HE, layoutDay, onDay, peopleOf, REPEAT_HE, startOfDay, startOfWeek,
  type CalEvent, type CalKind, type CalRepeat, type Occurrence, type Slot,
} from '../lib/calendar';
import { must, supabase } from '../lib/supabase';

// The team calendar (decision 308): every employee's meetings, syncs and absences in one week
// view, and the hours when chosen employees are all free. Everyone on staff sees all of it;
// whoever wrote an event changes it.

const HOUR_PX = 44;
// An hour range kept left to right inside Hebrew text (otherwise 09:00–09:30 shows as 09:30–09:00).
const timeRange = (a: Date, b: Date) => `\u2066${hhmm(a)}–${hhmm(b)}\u2069`;
const FIRST_HOUR = 7, LAST_HOUR = 21;

export function TeamCalendar() {
  const me = useMe();
  const staff = useStaff();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [week, setWeek] = useState(() => startOfWeek(params.get('d') ? new Date(params.get('d')!) : new Date()));
  const [filter, setFilter] = useState<string[]>([]);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [viewing, setViewing] = useState<Occurrence | null>(null);
  const [finding, setFinding] = useState(false);
  const [hoursOpen, setHoursOpen] = useState(false);
  // The day plan from my agenda (decision 314), on by default; only I see it.
  const [showPlan, setShowPlan] = useState(() => localStorage.getItem('calendar-plan') !== 'off');
  const weekEnd = addDays(week, 7);
  const q = useEvents(week, weekEnd);
  const hours = useWorkHours();
  const agenda = useAgenda();
  useCalendarToAgenda(me);
  const names = useMemo(() => new Map((staff.data ?? []).map((p) => [p.user_id, p.display_name])), [staff.data]);
  const week_ = hours.data?.week ?? [], days_ = hours.data?.days ?? [];

  const allOccs = useMemo(() => expand(q.data ?? [], week, weekEnd), [q.data, week, weekEnd.getTime()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const occs = useMemo(() => filter.length ? allOccs.filter((o) => peopleOf(o.event).some((u) => filter.includes(u))) : allOccs, [allOccs, filter]);

  // Whose working hours the grid shows: the one employee picked, or me.
  const focus = filter.length === 1 ? filter[0] : me;
  const planOn = showPlan && focus === me && !!me;
  const plan = useMemo(() => {
    if (!planOn || !agenda.data) return null;
    const now = new Date();
    const mine = allOccs.filter((o) => peopleOf(o.event).includes(me));
    const busy = mine.map((o) => ({ start: o.start, end: o.end }));
    const windows = [];
    for (let d = startOfDay(now) > week ? startOfDay(now) : week; d < weekEnd; d = addDays(d, 1)) {
      const w = workWindow(me, d, week_, days_);
      if (w) windows.push(w);
    }
    const p = planDays(agenda.data, busy, windows, now, averageMinutes(agenda.data).minutes, planMinutes(agenda.data).minutes);
    return { ...p, notToday: notToday(p, agenda.data, now) };
  }, [planOn, agenda.data, allOccs, me, week, weekEnd.getTime(), week_, days_]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Links: one event (/calendar?e=<id>&d=<day>), a new event for a task (?task=<id>) or for an
  // agenda line (?line=<id>).
  useEffect(() => {
    const id = params.get('e');
    if (!id || !q.data) return;
    const o = expand(q.data, week, weekEnd).find((x) => x.event.id === id && (!params.get('d') || x.day === params.get('d')));
    if (o) setViewing(o);
    setParams({}, { replace: true });
  }, [q.data]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const task = params.get('task'), line = params.get('line');
    if (!me || (!task && !line)) return;
    setParams({}, { replace: true });
    (async () => {
      try {
        if (task) {
          const t = must(await supabase.from('office_tasks').select('id, subject, office_task_assignees(user_id)').eq('id', task).single()) as
            { id: string; subject: string; office_task_assignees: { user_id: string | null }[] };
          const who = t.office_task_assignees.map((a) => a.user_id).filter((u): u is string => !!u);
          setEditing({ ...newDraft(me, nextHour()), title: t.subject.slice(0, 300), task_id: t.id, people: who.length ? [...new Set([me, ...who])] : [me] });
        } else if (line) {
          const i = must(await supabase.from('agenda_items').select('id, title, details, due_at, estimate_minutes').eq('id', line).single()) as AgendaItem;
          const start = i.due_at ? new Date(i.due_at) : nextHour();
          setEditing({ ...newDraft(me, start, i.estimate_minutes ?? 60), title: i.title.slice(0, 300), details: i.details ?? '', line_id: i.id });
        }
      } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
    })();
  }, [me, params]);   // eslint-disable-line react-hooks/exhaustive-deps

  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const today = dayKey(new Date());
  const people = (staff.data ?? []).map((p) => ({ value: p.user_id, label: p.display_name }));
  const togglePlan = (on: boolean) => { setShowPlan(on); localStorage.setItem('calendar-plan', on ? 'on' : 'off'); };

  // Dragging a planned line to another hour pins it there (and a meeting line moves its hour).
  async function dropAt(itemId: string, kind: PlanBlock['kind'], at: Date) {
    const fields = kind === 'fixed' ? { due_at: at.toISOString() } : { planned_at: at.toISOString() };
    const { error } = await supabase.from('agenda_items').update(fields).eq('id', itemId);
    if (error) notifications.show({ color: 'red', message: error.message });
    await qc.invalidateQueries({ queryKey: ['agenda'] });
  }
  const timeAt = (ev: React.MouseEvent | React.DragEvent, d: Date, step: number) => {
    const y = ev.clientY - (ev.currentTarget as HTMLElement).getBoundingClientRect().top;
    const minutes = Math.max(0, Math.floor(y / HOUR_PX * (60 / step)) * step);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), FIRST_HOUR, minutes);
  };

  return (
    <Stack maw={1400}>
      <Group justify="space-between">
        <Title order={2}>יומן צוות</Title>
        <Group gap="xs">
          <Button size="xs" variant="default" leftSection={<IconClock size={16} />} onClick={() => setHoursOpen(true)}>שעות העבודה שלי</Button>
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
          <Tooltip label="המשימות מסדר היום שלך משובצות בזמן הפנוי בשעות העבודה. רק אתה רואה אותן.">
            <Switch size="xs" label="סדר היום שלי ביומן" checked={showPlan} onChange={(e) => togglePlan(e.currentTarget.checked)} disabled={focus !== me} />
          </Tooltip>
          <MultiSelect size="xs" w={320} placeholder="כל העובדים" data={people} value={filter} onChange={setFilter} clearable searchable />
          {me && !filter.includes(me) && <Button size="xs" variant="subtle" onClick={() => setFilter([me])}>רק שלי</Button>}
        </Group>
      </Group>
      {q.error && <Alert color="red">{(q.error as Error).message}</Alert>}
      {plan && plan.notToday.length > 0 && dayKey(week) <= today && today < dayKey(weekEnd) && (
        <Alert color="violet" p="xs" icon={<IconListCheck size={16} />}>
          <Text size="sm">לא נכנסו היום: {plan.notToday.length} ({plan.notToday.slice(0, 4).map((i) => i.title).join(', ')}{plan.notToday.length > 4 ? '…' : ''}). הן משובצות בימים הבאים, או שאין להן מקום השבוע.</Text>
        </Alert>
      )}

      <Paper withBorder p={0}>
        <ScrollArea>
          <Box miw={900}>
            {/* Day headers, the working hours of the one shown, and the all-day row. */}
            <Box style={{ display: 'grid', gridTemplateColumns: `48px repeat(7, 1fr)`, borderBottom: '1px solid var(--mantine-color-gray-3)' }}>
              <Box />
              {days.map((d) => {
                const allDay = occs.filter((o) => (o.event.all_day || o.end.getTime() - o.start.getTime() >= 86400000) && onDay(o, d));
                const w = focus ? workWindow(focus, d, week_, days_) : null;
                const off = focus ? dayOffNote(focus, d, days_) : null;
                return (
                  <Box key={dayKey(d)} p={4} style={{ borderInlineStart: '1px solid var(--mantine-color-gray-3)', background: dayKey(d) === today ? 'var(--mantine-color-blue-0)' : undefined }}>
                    <Text size="sm" fw={600} ta="center">{DAY_HE[d.getDay()]} {d.getDate()}.{d.getMonth() + 1}</Text>
                    {focus && <Text size="xs" c="dimmed" ta="center">{w ? windowText(w) : off ?? 'לא עובד'}</Text>}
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
                const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), FIRST_HOUR).getTime();
                const y = (t: number) => Math.min(HOUR_PX * (LAST_HOUR - FIRST_HOUR), Math.max(0, (t - dayStart) / 3600000 * HOUR_PX));
                const w = focus ? workWindow(focus, d, week_, days_) : null;
                const mine = (plan?.blocks ?? []).filter((b) => b.start.toDateString() === d.toDateString());
                // The plan's blocks are laid out with the events, as pretend events. Back-to-back short
                // lines (5 minutes each, decision 315) share one box, one row per line.
                const groups: PlanBlock[][] = [];
                for (const b of mine) {
                  const last = groups.at(-1);
                  if (last && b.kind !== 'fixed' && last[0].kind !== 'fixed' && b.start.getTime() <= last.at(-1)!.end.getTime()
                    && last.at(-1)!.end.getTime() - last[0].start.getTime() < 45 * 60000) last.push(b);
                  else groups.push([b]);
                }
                const planOccs: Occurrence[] = groups.map((g) => ({ start: g[0].start, end: g.at(-1)!.end, day: dayKey(d),
                  event: { id: `plan:${g[0].item.id}:${g[0].start.getTime()}`, title: g.length > 1 ? `${g.length} משימות` : g[0].item.title, details: null, kind: 'other', location: null,
                    starts_at: g[0].start.toISOString(), ends_at: g.at(-1)!.end.toISOString(), all_day: false, repeat: 'none', repeat_until: null, created_by: me, people: [me], skips: [] } }));
                const blockOf = new Map(groups.map((g, i) => [planOccs[i].event.id, g]));
                return (
                  <Box key={dayKey(d)} pos="relative" h={HOUR_PX * (LAST_HOUR - FIRST_HOUR)}
                    style={{ borderInlineStart: '1px solid var(--mantine-color-gray-3)', background: dayKey(d) === today ? 'var(--mantine-color-blue-0)' : undefined,
                      backgroundImage: `repeating-linear-gradient(to bottom, var(--mantine-color-gray-2) 0, var(--mantine-color-gray-2) 1px, transparent 1px, transparent ${HOUR_PX}px)` }}
                    onDoubleClick={(ev) => setEditing(newDraft(me, timeAt(ev, d, 30)))}
                    onDragOver={(ev) => { if (ev.dataTransfer.types.includes('text/agenda')) ev.preventDefault(); }}
                    onDrop={(ev) => {
                      const raw = ev.dataTransfer.getData('text/agenda');
                      if (!raw) return;
                      ev.preventDefault();
                      const { id, kind, offset } = JSON.parse(raw) as { id: string; kind: PlanBlock['kind']; offset: number };
                      const at = timeAt({ ...ev, clientY: ev.clientY - offset } as React.DragEvent, d, 15);
                      void dropAt(id, kind, at);
                    }}>
                    {/* Outside the working hours of the one shown: shaded. */}
                    {focus && (w ? <>
                      <Box style={{ position: 'absolute', insetInline: 0, top: 0, height: y(w.start.getTime()), background: 'var(--mantine-color-gray-1)', opacity: 0.7, pointerEvents: 'none' }} />
                      <Box style={{ position: 'absolute', insetInline: 0, top: y(w.end.getTime()), bottom: 0, background: 'var(--mantine-color-gray-1)', opacity: 0.7, pointerEvents: 'none' }} />
                    </> : <Box style={{ position: 'absolute', inset: 0, background: 'var(--mantine-color-gray-1)', opacity: 0.7, pointerEvents: 'none' }} />)}
                    {layoutDay([...timed, ...planOccs]).map(({ occ, col, cols }) => {
                      const top = y(occ.start.getTime());
                      const bottom = y(occ.end.getTime());
                      const box = { position: 'absolute' as const, top, height: Math.max(18, bottom - top - 2), insetInlineStart: `calc(${(col / cols) * 100}% + 2px)`, width: `calc(${100 / cols}% - 4px)`,
                        borderRadius: 4, padding: '1px 4px', overflow: 'hidden', cursor: 'pointer' };
                      const g = blockOf.get(occ.event.id);
                      if (g) {
                        // One row per line; each row is dragged on its own.
                        const drag = (b: PlanBlock) => (ev: React.DragEvent) => ev.dataTransfer.setData('text/agenda', JSON.stringify({ id: b.item.id, kind: b.kind,
                          offset: ev.clientY - (ev.currentTarget as HTMLElement).getBoundingClientRect().top }));
                        const label = (b: PlanBlock) => `${hhmm(b.start)} ${b.kind === 'pinned' ? '📌 ' : ''}${b.item.title}`;
                        return (
                          <Tooltip key={occ.event.id} multiline maw={320} openDelay={400}
                            label={<>{g.map((b) => <div key={b.item.id + b.start.getTime()}>{label(b)}</div>)}<div style={{ opacity: 0.7, marginTop: 4 }}>מסדר היום שלך. גרירה לשעה אחרת נועצת את המשימה שם.</div></>}>
                            <Box onClick={() => navigate('/agenda')}
                              style={{ ...box, height: Math.max(18, bottom - top - 2, Math.min(g.length, 4) * 15), zIndex: 1,
                                background: 'var(--mantine-color-violet-0)', border: '1px dashed var(--mantine-color-violet-4)' }}>
                              {g.map((b) => (
                                <Text key={b.item.id + b.start.getTime()} draggable onDragStart={drag(b)} size="xs" lh="15px" c="violet.9" truncate style={{ cursor: 'grab' }}>
                                  {g.length > 1 ? label(b) : `${b.kind === 'pinned' ? '📌 ' : ''}${b.item.title}`}</Text>
                              ))}
                              {g.length === 1 && bottom - top >= 36 && <Text size="xs" c="dimmed" lh={1.2} truncate>{timeRange(occ.start, occ.end)} · מסדר היום</Text>}
                            </Box>
                          </Tooltip>
                        );
                      }
                      const c = KIND_COLOR[occ.event.kind];
                      return (
                        <Box key={occ.event.id + occ.day} onClick={() => setViewing(occ)} title={occ.event.title}
                          style={{ ...box, background: `var(--mantine-color-${c}-light)`, borderInlineStart: `3px solid var(--mantine-color-${c}-6)` }}>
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
      <Text size="xs" c="dimmed">
        לחיצה כפולה על שעה פנויה פותחת אירוע חדש בשעה הזאת. כל העובדים רואים את היומן ואת שעות העבודה; מי שכתב אירוע הוא שמשנה אותו.
        {planOn ? ' המשבצות המקווקוות הן סדר היום שלך: רק אתה רואה אותן.' : ''}
      </Text>

      {editing && <EventForm draft={editing} people={people} onClose={() => setEditing(null)} />}
      {viewing && <EventView occ={viewing} names={names} me={me} onClose={() => setViewing(null)}
        onEdit={() => { setEditing(draftOf(viewing.event)); setViewing(null); }} />}
      {finding && <FindTime me={me} people={people} week={week} hours={{ week: week_, days: days_ }} onClose={() => setFinding(false)}
        onPick={(slot, who, minutes) => { setFinding(false); setEditing({ ...newDraft(me, slot.start, minutes), people: who, kind: 'sync' }); }} />}
      {hoursOpen && <WorkHoursForm me={me} week={week_} days={days_} onClose={() => setHoursOpen(false)} />}
    </Stack>
  );
}

// ---- One event --------------------------------------------------------------------------------

interface Draft {
  id?: string; title: string; details: string; kind: CalKind; location: string;
  date: string; endDate: string; start: string; end: string; all_day: boolean;
  repeat: CalRepeat; repeat_until: string; people: string[];
  /** The task it is set for ("לקבוע ביומן" on a task), and the agenda line it is made from. */
  task_id?: string | null; line_id?: string;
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
    repeat_until: e.repeat_until ?? '', people: e.people, task_id: e.task_id ?? null };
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
        repeat_until: d.repeat !== 'none' && d.repeat_until ? d.repeat_until : null,
        ...(d.task_id !== undefined ? { task_id: d.task_id } : {}) };
      let id = d.id;
      if (id) must(await supabase.from('calendar_events').update(fields).eq('id', id).select('id').single());
      else id = (must(await supabase.from('calendar_events').insert(fields).select('id').single()) as { id: string }).id;
      // Who is in it: replace the list.
      must(await supabase.from('calendar_event_people').delete().eq('event_id', id).select('event_id'));
      if (d.people.length) must(await supabase.from('calendar_event_people').insert(d.people.map((u) => ({ event_id: id, user_id: u }))).select('event_id'));
      // Made from an agenda line: the line becomes the event's line, so it is not there twice.
      if (d.line_id && !d.id) {
        must(await supabase.from('agenda_items').update({ source_kind: 'calendar', source_id: id, occurs_on: d.date, fixed_time: !d.all_day,
          due_at: starts.toISOString(), source_label: d.title.trim().slice(0, 300), source_path: `/calendar?e=${id}&d=${d.date}` }).eq('id', d.line_id).select('id'));
        qc.invalidateQueries({ queryKey: ['agenda'] });
      }
      notifications.show({ color: 'teal', message: d.id ? 'נשמר' : 'נוסף ליומן' });
      qc.invalidateQueries({ queryKey: ['calendar'] });
      onClose();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
  }

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{d.id ? 'עריכת אירוע' : 'אירוע חדש'}</Text>} size="lg">
      <Stack gap="sm">
        {d.task_id && <Alert color="grape" p="xs"><Text size="xs">נקבע למשימה: האירוע יופיע בכרטיס המשימה, ובסדר היום של כל המשתתפים.</Text></Alert>}
        {d.line_id && <Alert color="violet" p="xs"><Text size="xs">מסדר היום שלך: אחרי השמירה השורה תהיה מקושרת לאירוע, וכל העובדים יראו אותו ביומן.</Text></Alert>}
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
  const navigate = useNavigate();
  const mine = e.created_by === me || access.isAdmin;
  const inIt = peopleOf(e).includes(me);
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
        {e.task_id && <Text size="sm" c="grape" style={{ cursor: 'pointer', textDecoration: 'underline dotted' }} onClick={() => navigate(`/tasks?task=${e.task_id}`)}>נקבע למשימה · לפתיחת המשימה</Text>}
        <Text size="xs" c="dimmed">נכתב על ידי {e.created_by ? names.get(e.created_by) ?? 'משתמש' : '—'}</Text>
        <Group justify="space-between" mt="sm">
          {inIt && !e.all_day && e.kind !== 'absence'
            ? <Text size="xs" c="dimmed">מופיע לבד בסדר היום של המשתתפים</Text>
            : <Button size="xs" variant="light" color="violet" onClick={toAgenda} loading={busy}>הוסף לסדר היום שלי</Button>}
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

function FindTime({ me, people, week, hours: wh, onClose, onPick }: {
  me: string; people: { value: string; label: string }[]; week: Date; hours: { week: WorkHour[]; days: WorkDay[] }; onClose: () => void; onPick: (s: Slot, who: string[], minutes: number) => void;
}) {
  const [who, setWho] = useState<string[]>(me ? [me] : []);
  const [minutes, setMinutes] = useState('30');
  const [span, setSpan] = useState<'2' | '1'>('2');
  const from = startOfDay(new Date()) > week ? startOfDay(new Date()) : week;
  const to = addDays(week, 7 * Number(span));
  const q = useEvents(from, to);
  const days: Date[] = [];
  for (let d = from; d < to; d = addDays(d, 1)) days.push(d);
  const slots = q.data ? freeSlots(expand(q.data, from, to), who, days, Number(minutes), { dayStart: 9, dayEnd: 18, workDays: [0, 1, 2, 3, 4], notBefore: new Date(), windowOf: (d) => commonWindow(who, d, wh.week, wh.days) }) : [];
  const byDay = new Map<string, Slot[]>();
  for (const s of slots) byDay.set(dayKey(s.start), [...(byDay.get(dayKey(s.start)) ?? []), s]);

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>מציאת זמן משותף</Text>} size="lg">
      <Stack gap="sm">
        <MultiSelect label="מי צריך להיות" data={people} value={who} onChange={setWho} searchable />
        <Group align="end">
          <Select label="משך" w={120} value={minutes} onChange={(x) => setMinutes(x ?? '30')} allowDeselect={false}
            data={[['15', 'רבע שעה'], ['30', 'חצי שעה'], ['45', '45 דקות'], ['60', 'שעה'], ['90', 'שעה וחצי'], ['120', 'שעתיים']].map(([value, label]) => ({ value, label }))} />
          <SegmentedControl value={span} onChange={(x) => setSpan(x as '1' | '2')} data={[{ value: '1', label: 'השבוע' }, { value: '2', label: 'שבועיים' }]} />
        </Group>
        <Text size="xs" c="dimmed">רק בשעות שכולם עובדים בהן (לפי "שעות העבודה" של כל אחד; מי שלא הגדיר: א'–ה' 9:00–18:00). נחשב תפוס כל אירוע שאחד מהם משתתף בו, כולל היעדרות. סדר היום האישי לא נכלל, כי הוא פרטי.</Text>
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

// ---- Working hours ----------------------------------------------------------------------------

const hm5 = (t: string) => t.slice(0, 5);

/** My usual week and the single dates that differ (decision 314). Everyone on staff sees them. */
function WorkHoursForm({ me, week, days, onClose }: { me: string; week: WorkHour[]; days: WorkDay[]; onClose: () => void }) {
  const qc = useQueryClient();
  const mine = week.filter((w) => w.user_id === me);
  const [rows, setRows] = useState(() => DAY_HE.map((_, wd) => {
    const r = (mine.length ? mine : DEFAULT_WEEK.map((x) => ({ ...x, user_id: me }))).find((w) => w.weekday === wd);
    return { on: !!r, starts: r ? hm5(r.starts) : '09:00', ends: r ? hm5(r.ends) : '18:00' };
  }));
  const [extra, setExtra] = useState({ day: '', off: true, starts: '09:00', ends: '13:00', note: '' });
  const [busy, setBusy] = useState(false);
  const myDays = days.filter((d) => d.user_id === me && d.day >= dayKey(new Date())).sort((a, b) => a.day.localeCompare(b.day));
  const valid = rows.every((r) => !r.on || (r.starts && r.ends && r.ends > r.starts));
  const refresh = () => qc.invalidateQueries({ queryKey: ['work-hours'] });

  async function save() {
    setBusy(true);
    try {
      must(await supabase.from('work_hours').delete().eq('user_id', me).select('weekday'));
      const on = rows.map((r, weekday) => ({ ...r, weekday })).filter((r) => r.on);
      if (on.length) must(await supabase.from('work_hours').insert(on.map((r) => ({ user_id: me, weekday: r.weekday, starts: r.starts, ends: r.ends }))).select('weekday'));
      await refresh();
      notifications.show({ color: 'teal', message: 'שעות העבודה נשמרו' });
      onClose();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
  }
  async function addDay() {
    try {
      must(await supabase.from('work_hours_days').upsert({ user_id: me, day: extra.day, starts: extra.off ? null : extra.starts, ends: extra.off ? null : extra.ends,
        note: extra.note.trim() || null }).select('day'));
      setExtra({ ...extra, day: '', note: '' });
      await refresh();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
  }
  async function removeDay(day: string) {
    const { error } = await supabase.from('work_hours_days').delete().eq('user_id', me).eq('day', day);
    if (error) notifications.show({ color: 'red', message: error.message });
    await refresh();
  }

  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>שעות העבודה שלי</Text>} size="md">
      <Stack gap="sm">
        <Text size="xs" c="dimmed">כל העובדים רואים את שעות העבודה שלך ביומן, ומציאת זמן משותף מציעה רק שעות שכולם עובדים בהן. היומן משבץ לך את המשימות מסדר היום בתוך השעות האלה.</Text>
        <Table withRowBorders={false} verticalSpacing={2}>
          <Table.Tbody>
            {rows.map((r, wd) => (
              <Table.Tr key={wd}>
                <Table.Td w={110}><Checkbox label={DAY_HE[wd]} checked={r.on} onChange={(e) => { const on = e.currentTarget.checked; setRows(rows.map((x, i) => i === wd ? { ...x, on } : x)); }} /></Table.Td>
                <Table.Td>{r.on && <Group gap={6}>
                  <TimeInput size="xs" w={100} value={r.starts} onChange={(e) => { const v = e.currentTarget.value; setRows(rows.map((x, i) => i === wd ? { ...x, starts: v } : x)); }} />
                  <Text size="xs">עד</Text>
                  <TimeInput size="xs" w={100} value={r.ends} onChange={(e) => { const v = e.currentTarget.value; setRows(rows.map((x, i) => i === wd ? { ...x, ends: v } : x)); }} />
                </Group>}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        {!valid && <Text size="sm" c="red">בכל יום, שעת הסיום צריכה להיות אחרי שעת ההתחלה.</Text>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>סגירה</Button>
          <Button onClick={save} loading={busy} disabled={!valid}>שמירת השבוע</Button>
        </Group>

        <Text fw={600} size="sm" mt="sm">יום אחד שונה (חופש, יום קצר)</Text>
        <Group align="end" gap="xs" wrap="wrap">
          <DateInput size="xs" label="תאריך" valueFormat="DD.MM.YYYY" w={130} value={extra.day || null} minDate={new Date()}
            onChange={(x) => setExtra({ ...extra, day: x ? dayjs(x).format('YYYY-MM-DD') : '' })} />
          <SegmentedControl size="xs" value={extra.off ? 'off' : 'hours'} onChange={(v) => setExtra({ ...extra, off: v === 'off' })}
            data={[{ value: 'off', label: 'לא עובד' }, { value: 'hours', label: 'שעות אחרות' }]} />
          {!extra.off && <>
            <TimeInput size="xs" w={90} value={extra.starts} onChange={(e) => setExtra({ ...extra, starts: e.currentTarget.value })} />
            <TimeInput size="xs" w={90} value={extra.ends} onChange={(e) => setExtra({ ...extra, ends: e.currentTarget.value })} />
          </>}
          <TextInput size="xs" w={130} placeholder="הערה (לא חובה)" value={extra.note} onChange={(e) => setExtra({ ...extra, note: e.currentTarget.value })} />
          <Button size="xs" variant="light" onClick={addDay} disabled={!extra.day || (!extra.off && !(extra.ends > extra.starts))}>הוספה</Button>
        </Group>
        {myDays.length > 0 && <Stack gap={2}>
          {myDays.map((d) => (
            <Group key={d.day} gap="xs">
              <Text size="sm" w={150}>{DAY_HE[new Date(d.day + 'T00:00').getDay()]} {dayjs(d.day).format('DD.MM.YYYY')}</Text>
              <Text size="sm" style={{ flex: 1 }}>{d.starts && d.ends ? `\u2066${hm5(d.starts)}–${hm5(d.ends)}\u2069` : 'לא עובד'}{d.note ? ` · ${d.note}` : ''}</Text>
              <Button size="compact-xs" variant="subtle" color="red" onClick={() => removeDay(d.day)}>הסרה</Button>
            </Group>
          ))}
        </Stack>}
      </Stack>
    </Modal>
  );
}
