// The team calendar's data, shared by the calendar page, the agenda and the tasks card
// (decisions 308 and 314): the events of a range, the staff, everyone's working hours, and the sync
// of the person's own events into their agenda.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { addDays, expand, peopleOf, startOfDay, type CalEvent } from './calendar';
import { must, supabase } from './supabase';
import type { WorkDay, WorkHour } from './workHours';

export interface Person { user_id: string; display_name: string; client_party_id: string | null }

export function useStaff() {
  return useQuery({
    queryKey: ['task-people'],
    queryFn: async () => must(await supabase.rpc('task_people')) as Person[],
    select: (rows) => rows.filter((p) => !p.client_party_id),
  });
}

type Row = Omit<CalEvent, 'people' | 'skips'> & { calendar_event_people: { user_id: string }[]; calendar_event_skips: { occurs_on: string }[] };
export const EVENT_COLS = 'id, title, details, kind, location, starts_at, ends_at, all_day, repeat, repeat_until, created_by, task_id, calendar_event_people(user_id), calendar_event_skips(occurs_on)';
export const toEvents = (rows: Row[]) => rows.map(({ calendar_event_people, calendar_event_skips, ...e }) => ({
  ...e, people: calendar_event_people.map((p) => p.user_id), skips: calendar_event_skips.map((s) => s.occurs_on),
})) as CalEvent[];

export function useEvents(from: Date, to: Date, opts: { refetchInterval?: number } = {}) {
  return useQuery({
    queryKey: ['calendar', from.toISOString(), to.toISOString()],
    refetchInterval: opts.refetchInterval,
    queryFn: async () => toEvents(must(await supabase.from('calendar_events').select(EVENT_COLS)
      .lt('starts_at', to.toISOString())
      .or(`ends_at.gt.${from.toISOString()},repeat.neq.none`)) as Row[]),
  });
}

/** Everyone's working hours (decision 314): the usual week and the single dates that differ. */
export function useWorkHours() {
  return useQuery({
    queryKey: ['work-hours'],
    queryFn: async () => {
      const [week, days] = await Promise.all([
        supabase.from('work_hours').select('user_id, weekday, starts, ends'),
        supabase.from('work_hours_days').select('user_id, day, starts, ends, note').gte('day', new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)),
      ]);
      return { week: must(week) as WorkHour[], days: must(days) as WorkDay[] };
    },
    staleTime: 60_000,
  });
}

/** The events of a task (set from the task with "לקבוע ביומן"). */
export function useTaskEvents(taskId: string | null) {
  return useQuery({
    queryKey: ['calendar', 'task', taskId],
    enabled: !!taskId,
    queryFn: async () => toEvents(must(await supabase.from('calendar_events').select(EVENT_COLS).eq('task_id', taskId!).order('starts_at')) as Row[]),
  });
}

const SYNC_DAYS = 7;
let lastSent = '';

/**
 * Calendar → agenda (decision 314): the person's own timed events of the coming week, opened into
 * their dates here (the same way the calendar shows them) and handed to the database, which adds,
 * moves and removes their calendar lines. Runs where the agenda is shown, again every minute and
 * whenever the calendar changes; nothing is sent when nothing changed.
 */
export function useCalendarToAgenda(me: string) {
  const qc = useQueryClient();
  const from = useMemo(() => startOfDay(new Date()), [new Date().toDateString()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const to = useMemo(() => addDays(from, SYNC_DAYS), [from]);
  const q = useEvents(from, to, { refetchInterval: 60_000 });
  useEffect(() => {
    if (!me || !q.data) return;
    const dates = expand(q.data, from, to)
      .filter((o) => !o.event.all_day && o.event.kind !== 'absence' && peopleOf(o.event).includes(me) && o.start >= from)
      .map((o) => ({ event_id: o.event.id, occurs_on: o.day, starts_at: o.start.toISOString(), ends_at: o.end.toISOString() }));
    const sig = JSON.stringify([me, from.toISOString(), dates, q.data.map((e) => [e.id, e.title, e.details])]);
    if (sig === lastSent) return;
    lastSent = sig;
    supabase.rpc('agenda_sync_calendar', { p_from: from.toISOString(), p_to: to.toISOString(), p_dates: dates }).then(({ data, error }) => {
      if (error) { lastSent = ''; console.warn('agenda calendar sync', error.message); return; }
      const r = data as { added: number; moved: number; removed: number } | null;
      if (r && (r.added || r.moved || r.removed)) qc.invalidateQueries({ queryKey: ['agenda'] });
    });
  }, [me, q.data, from, to, qc]);
  /** Today's absences the person is in ("היום: חופש"). */
  const today = useMemo(() => (q.data ? expand(q.data, from, addDays(from, 1)) : [])
    .filter((o) => o.event.kind === 'absence' && peopleOf(o.event).includes(me)).map((o) => o.event.title), [q.data, from, me]);
  return { absencesToday: today };
}
