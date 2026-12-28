// Working hours (decision 314): each employee's usual week and the single dates that differ. All
// staff see them; the common free time and the day plan keep to them. Pure functions, local time.

import { dayKey } from './calendar.ts';

export interface WorkHour { user_id: string; weekday: number; starts: string; ends: string }
export interface WorkDay { user_id: string; day: string; starts: string | null; ends: string | null; note: string | null }
export interface Window { start: Date; end: Date; note?: string | null }

/** Someone who has not set their hours yet: Sunday to Thursday, 9:00 to 18:00. */
export const DEFAULT_WEEK: { weekday: number; starts: string; ends: string }[] =
  [0, 1, 2, 3, 4].map((weekday) => ({ weekday, starts: '09:00', ends: '18:00' }));

const at = (day: Date, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m || 0);
};

/** The person's working hours on that day, or null when they do not work then. A single date wins
 *  over the week; a person with no week at all has the default week. */
export function workWindow(user: string, day: Date, week: WorkHour[], days: WorkDay[]): Window | null {
  const k = dayKey(day);
  const one = days.find((d) => d.user_id === user && d.day === k);
  if (one) return one.starts && one.ends ? { start: at(day, one.starts), end: at(day, one.ends), note: one.note } : null;
  const mine = week.filter((w) => w.user_id === user);
  const row = (mine.length ? mine : DEFAULT_WEEK).find((w) => w.weekday === day.getDay());
  return row ? { start: at(day, row.starts), end: at(day, row.ends) } : null;
}

/** What is off that day, for a note: "חופש" or the note of a day with no hours. */
export function dayOffNote(user: string, day: Date, days: WorkDay[]): string | null {
  const one = days.find((d) => d.user_id === user && d.day === dayKey(day));
  return one && !one.starts ? one.note || 'לא עובד' : null;
}

/** The hours everyone in `users` works that day (where they all overlap), or null. */
export function commonWindow(users: string[], day: Date, week: WorkHour[], days: WorkDay[]): Window | null {
  let start = -Infinity, end = Infinity;
  for (const u of users) {
    const w = workWindow(u, day, week, days);
    if (!w) return null;
    start = Math.max(start, w.start.getTime()); end = Math.min(end, w.end.getTime());
  }
  return users.length && end > start ? { start: new Date(start), end: new Date(end) } : null;
}

/** "9:00–18:00" (left to right inside Hebrew text). */
export const windowText = (w: Window) => {
  const t = (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `\u2066${t(w.start)}–${t(w.end)}\u2069`;
};
