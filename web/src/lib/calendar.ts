// The team calendar (decision 308): repeating events opened into their dates, laid out side by
// side in a day, and the hours when chosen employees are all free. Pure functions over local
// time (the browser's), so a weekly 9:00 sync stays at 9:00 across a clock change.

export type CalKind = 'meeting' | 'sync' | 'absence' | 'other';
export type CalRepeat = 'none' | 'daily' | 'weekly' | 'biweekly' | 'monthly';

export interface CalEvent {
  id: string;
  title: string;
  details: string | null;
  kind: CalKind;
  location: string | null;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  repeat: CalRepeat;
  repeat_until: string | null;   // YYYY-MM-DD
  created_by: string | null;
  task_id?: string | null;       // the task it was set for (decision 314)
  people: string[];              // user ids
  skips: string[];               // YYYY-MM-DD of dates that do not happen
}

export interface Occurrence {
  event: CalEvent;
  start: Date;
  end: Date;
  /** The local date it starts on (YYYY-MM-DD), which also names it for a skip. */
  day: string;
}

export const KIND_HE: Record<CalKind, string> = { meeting: 'פגישה', sync: 'סנכרון', absence: 'היעדרות', other: 'אחר' };
export const KIND_COLOR: Record<CalKind, string> = { meeting: 'blue', sync: 'violet', absence: 'orange', other: 'gray' };
export const REPEAT_HE: Record<CalRepeat, string> = { none: 'לא חוזר', daily: 'כל יום', weekly: 'כל שבוע', biweekly: 'כל שבועיים', monthly: 'כל חודש' };
export const DAY_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());
/** Sunday of the week that holds d (the Israeli week). */
export const startOfWeek = (d: Date) => addDays(startOfDay(d), -d.getDay());
export const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const parseDay = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

/** The n-th date of a repeating event, in local time; null when that month has no such day. */
function nth(start: Date, repeat: CalRepeat, n: number): Date | null {
  const y = start.getFullYear(), m = start.getMonth(), d = start.getDate(), h = start.getHours(), mi = start.getMinutes();
  switch (repeat) {
    case 'none': return n === 0 ? start : null;
    case 'daily': return new Date(y, m, d + n, h, mi);
    case 'weekly': return new Date(y, m, d + 7 * n, h, mi);
    case 'biweekly': return new Date(y, m, d + 14 * n, h, mi);
    case 'monthly': {
      const x = new Date(y, m + n, d, h, mi);
      return x.getDate() === d ? x : null;   // the 31st does not happen in a 30-day month
    }
  }
}

/** Every date of the events that overlaps [from, to), in order of start. */
export function expand(events: CalEvent[], from: Date, to: Date): Occurrence[] {
  const out: Occurrence[] = [];
  for (const e of events) {
    const start = new Date(e.starts_at), end = new Date(e.ends_at);
    const length = end.getTime() - start.getTime();
    const until = e.repeat_until ? addDays(parseDay(e.repeat_until), 1) : null;
    const skips = new Set(e.skips);
    if (e.repeat === 'none') {
      if (start < to && end > from) out.push({ event: e, start, end, day: dayKey(start) });
      continue;
    }
    // Jump close to the range instead of walking from a start long ago.
    const step = e.repeat === 'daily' ? 1 : e.repeat === 'weekly' ? 7 : e.repeat === 'biweekly' ? 14 : 0;
    let n = 0;
    if (step) n = Math.max(0, Math.floor((from.getTime() - length - start.getTime()) / (step * 86400000)) - 1);
    else n = Math.max(0, (from.getFullYear() - start.getFullYear()) * 12 + from.getMonth() - start.getMonth() - 2);
    for (let guard = 0; guard < 5000; guard++, n++) {
      const s = nth(start, e.repeat, n);
      if (s === null) continue;
      if (s >= to || (until && s >= until)) break;
      const occEnd = new Date(s.getTime() + length);
      const day = dayKey(s);
      if (occEnd > from && !skips.has(day)) out.push({ event: e, start: s, end: occEnd, day });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime() || a.end.getTime() - b.end.getTime());
}

/** Is the occurrence on this local day (for an all-day one: any of its days)? */
export function onDay(o: Occurrence, day: Date): boolean {
  const s = startOfDay(day), e = addDays(s, 1);
  return o.start < e && o.end > s;
}

export interface Placed { occ: Occurrence; col: number; cols: number }

/** Timed occurrences of one day side by side: each group that overlaps shares the width. */
export function layoutDay(occs: Occurrence[]): Placed[] {
  const sorted = [...occs].sort((a, b) => a.start.getTime() - b.start.getTime() || b.end.getTime() - a.end.getTime());
  const out: Placed[] = [];
  let group: Placed[] = [], colEnds: number[] = [], groupEnd = -Infinity;
  const close = () => { for (const p of group) p.cols = colEnds.length; group = []; colEnds = []; };
  for (const o of sorted) {
    if (o.start.getTime() >= groupEnd) { close(); groupEnd = -Infinity; }
    let col = colEnds.findIndex((end) => end <= o.start.getTime());
    if (col < 0) { col = colEnds.length; colEnds.push(0); }
    colEnds[col] = o.end.getTime();
    const p = { occ: o, col, cols: 1 };
    group.push(p); out.push(p);
    groupEnd = Math.max(groupEnd, o.end.getTime());
  }
  close();
  return out;
}

/** Who is in it: its people, or its author when it has none. */
export const peopleOf = (e: CalEvent) => e.people.length ? e.people : e.created_by ? [e.created_by] : [];

export interface Slot { start: Date; end: Date }

export interface FreeOptions {
  /** First and last hour of the working day, e.g. 9 and 18. */
  dayStart: number;
  dayEnd: number;
  /** Working weekdays, 0 = Sunday. */
  workDays: number[];
  /** Nothing before this moment (no slot in the past). */
  notBefore?: Date;
  /** The hours all of them work that day (decision 314), instead of dayStart, dayEnd and workDays. */
  windowOf?: (day: Date) => { start: Date; end: Date } | null;
}

/**
 * The stretches of at least `minutes`, within working hours on the given days, when none of
 * `users` is in any event (an event counts for its people and for whoever wrote it when it has
 * no people). An absence fills the whole day.
 */
export function freeSlots(occs: Occurrence[], users: string[], days: Date[], minutes: number, opt: FreeOptions): Slot[] {
  const who = new Set(users);
  const busy = occs.filter((o) => peopleOf(o.event).some((u) => who.has(u)))
    .map((o) => ({ start: o.start.getTime(), end: o.end.getTime() }))
    .sort((a, b) => a.start - b.start);
  const out: Slot[] = [];
  for (const day of days) {
    const d0 = startOfDay(day);
    let cursor: number, dayEnd: number;
    if (opt.windowOf) {
      const w = opt.windowOf(d0);
      if (!w) continue;
      cursor = w.start.getTime(); dayEnd = w.end.getTime();
    } else {
      if (!opt.workDays.includes(day.getDay())) continue;
      cursor = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate(), opt.dayStart).getTime();
      dayEnd = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate(), opt.dayEnd).getTime();
    }
    if (opt.notBefore) {
      // From the next quarter hour after now.
      const q = 15 * 60000;
      cursor = Math.max(cursor, Math.ceil(opt.notBefore.getTime() / q) * q);
    }
    for (const b of busy) {
      if (b.end <= cursor) continue;
      if (b.start >= dayEnd) break;
      if (b.start - cursor >= minutes * 60000) out.push({ start: new Date(cursor), end: new Date(b.start) });
      cursor = Math.max(cursor, b.end);
    }
    if (dayEnd - cursor >= minutes * 60000) out.push({ start: new Date(cursor), end: new Date(dayEnd) });
  }
  return out;
}


// ---- Flexible hour heights (decision 322) ----------------------------------------------------
// An hour that holds short items grows, so that each of them has at least one readable line: an
// item of m minutes needs rowPx for its m, so its hour is rowPx × 60 / m high (a 5-minute task makes
// its hour 12 lines high). The same height for that hour on every day of the week, so rows line up.

/** The height of each hour from firstHour to lastHour, for the spans shown (any day of the week). */
export function hourHeights(spans: { start: Date; end: Date }[], firstHour: number, lastHour: number, base: number, rowPx: number): number[] {
  const h = Array.from({ length: lastHour - firstHour }, () => base);
  for (const s of spans) {
    const minutes = (s.end.getTime() - s.start.getTime()) / 60000;
    if (minutes <= 0 || minutes >= 60) continue;
    const need = Math.ceil(rowPx * 60 / minutes);
    const day0 = new Date(s.start.getFullYear(), s.start.getMonth(), s.start.getDate(), firstHour).getTime();
    const from = Math.floor((s.start.getTime() - day0) / 3600000), to = Math.ceil((s.end.getTime() - day0) / 3600000);
    for (let i = Math.max(0, from); i < Math.min(h.length, to); i++) h[i] = Math.max(h[i], need);
  }
  return h;
}

/** Pixels from the top of the day (firstHour) to the moment t, with these hour heights. */
export function yAt(heights: number[], firstHour: number, t: Date): number {
  const m = (t.getHours() - firstHour) * 60 + t.getMinutes() + t.getSeconds() / 60;
  if (m <= 0) return 0;
  let y = 0;
  for (let i = 0; i < heights.length; i++) {
    if (m < (i + 1) * 60) return y + (m - i * 60) / 60 * heights[i];
    y += heights[i];
  }
  return y;
}

/** The minutes after firstHour at y pixels from the top, down to `step` minutes. */
export function minutesAtY(heights: number[], y: number, step: number): number {
  let top = 0;
  for (let i = 0; i < heights.length; i++) {
    if (y < top + heights[i]) return Math.max(0, Math.floor((i * 60 + (y - top) / heights[i] * 60) / step) * step);
    top += heights[i];
  }
  return heights.length * 60;
}
