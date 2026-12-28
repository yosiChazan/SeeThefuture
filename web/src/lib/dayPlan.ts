// The day plan (decision 314): the calendar fills the person's free working hours with their open
// agenda lines, in the agenda's own order. Meetings stay where they are (team events, and lines with
// a fixed hour); a line the person pinned to an hour stays there; the rest go one after the other
// into the free time from now on, a long line going on after a meeting. What does not fit waits for
// the next working day. Private: only the person sees it. Pure functions, with tests.

import { rankAgenda, type AgendaItem } from './agenda.ts';

export interface Busy { start: Date; end: Date }
export interface PlanBlock { item: AgendaItem; start: Date; end: Date; kind: 'fixed' | 'pinned' | 'planned' }
export interface DayPlan { blocks: PlanBlock[]; unplaced: AgendaItem[] }

const MIN = 60_000;
const STEP = 5 * MIN;
/** No piece of planned work shorter than this. */
export const MIN_PIECE = 5;

/** Minutes the plan gives a line: what is left of the length the person gave it, or `perLine`
 *  (5 minutes, or the person's own average once 25 lines were measured: planMinutes). */
export function remainingMinutes(i: AgendaItem, perLine = 5): number {
  if (!i.estimate_minutes) return Math.max(MIN_PIECE, Math.round(perLine / 5) * 5);
  const left = i.estimate_minutes - (i.worked_minutes ?? 0);
  return Math.max(MIN_PIECE, Math.ceil(left / 5) * 5);
}

/**
 * Plan the open lines into the working windows (one per day, in order), around what is busy (the
 * team events the person is in). Calendar lines are the events themselves and are not planned.
 */
export function planDays(items: AgendaItem[], busy: Busy[], windows: Busy[], now: Date, avg: number, perLine = 5): DayPlan {
  const open = items.filter((i) => !i.done_at && i.source_kind !== 'calendar');
  const blocks: PlanBlock[] = [];
  const taken: Busy[] = [...busy];
  const len = (i: AgendaItem) => (i.estimate_minutes ?? avg) * MIN;

  for (const i of open) {
    if (i.fixed_time && i.due_at) {
      const start = new Date(i.due_at);
      const b = { item: i, start, end: new Date(start.getTime() + len(i)), kind: 'fixed' as const };
      blocks.push(b); taken.push(b);
    } else if (i.planned_at) {
      const start = new Date(i.planned_at);
      const b = { item: i, start, end: new Date(start.getTime() + remainingMinutes(i, perLine) * MIN), kind: 'pinned' as const };
      blocks.push(b); taken.push(b);
    }
  }

  // The free stretches, from now on, inside the windows.
  const free: Busy[] = [];
  const from = Math.ceil(now.getTime() / STEP) * STEP;
  const sortedTaken = taken.map((b) => ({ s: b.start.getTime(), e: b.end.getTime() })).sort((a, b) => a.s - b.s);
  for (const w of windows) {
    let cursor = Math.max(w.start.getTime(), from);
    const end = w.end.getTime();
    if (cursor >= end) continue;
    for (const t of sortedTaken) {
      if (t.e <= cursor) continue;
      if (t.s >= end) break;
      if (t.s > cursor) free.push({ start: new Date(cursor), end: new Date(t.s) });
      cursor = Math.max(cursor, t.e);
    }
    if (end > cursor) free.push({ start: new Date(cursor), end: new Date(end) });
  }

  const rest = rankAgenda(open.filter((i) => !(i.fixed_time && i.due_at) && !i.planned_at), now, avg).map((r) => r.item);
  const unplaced: AgendaItem[] = [];
  let g = 0;
  for (const i of rest) {
    let need = remainingMinutes(i, perLine) * MIN;
    const pieces: PlanBlock[] = [];
    while (need > 0 && g < free.length) {
      const gap = free[g];
      const room = gap.end.getTime() - gap.start.getTime();
      if (room < MIN_PIECE * MIN) { g++; continue; }
      const piece = Math.min(need, room);
      pieces.push({ item: i, start: gap.start, end: new Date(gap.start.getTime() + piece), kind: 'planned' });
      need -= piece;
      free[g] = { start: new Date(gap.start.getTime() + piece), end: gap.end };
      if (free[g].end.getTime() - free[g].start.getTime() < MIN_PIECE * MIN) g++;
    }
    if (pieces.length) blocks.push(...pieces);
    if (need > 0) unplaced.push(i);
  }
  return { blocks: blocks.sort((a, b) => a.start.getTime() - b.start.getTime()), unplaced };
}

/** Lines that have nothing planned today (none of their pieces start today): "לא נכנסו היום". */
export function notToday(plan: DayPlan, items: AgendaItem[], now: Date): AgendaItem[] {
  const today = now.toDateString();
  const inToday = new Set(plan.blocks.filter((b) => b.start.toDateString() === today).map((b) => b.item.id));
  return items.filter((i) => !i.done_at && i.source_kind !== 'calendar' && !inToday.has(i.id)
    && !(i.due_at && i.fixed_time && new Date(i.due_at).toDateString() !== today)
    && !(i.planned_at && new Date(i.planned_at).toDateString() !== today));
}
