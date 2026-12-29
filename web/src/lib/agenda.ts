// The personal agenda (decision 294): which open line to do now. Pure functions, with tests.
//
// The average time a line takes is learned from the person's own lines that were started and
// checked off. A timed line (a meeting at an hour, or a deadline) rises as its hour comes closer:
// once the time left is shorter than what it takes to be ready, it is "now" and goes to the top.
// For a meeting, being ready means not starting a new line that would run into it, so the lead
// time is the average line; for a deadline it is the line's own estimate (or the average).

export type AgendaPriority = 'low' | 'medium' | 'high';
export type AgendaSource = 'manual' | 'task' | 'chat' | 'note' | 'calendar';
export interface AgendaItem {
  id: string;
  title: string;
  details?: string | null;
  due_at: string | null;
  fixed_time: boolean;
  estimate_minutes: number | null;
  priority: AgendaPriority;
  source_kind: AgendaSource;
  source_id?: string | null;
  source_label?: string | null;
  source_path?: string | null;
  started_at: string | null;
  done_at: string | null;
  created_at: string;
  /** Minutes already worked before the person stopped to continue later (decision 295). */
  worked_minutes?: number;
  /** A calendar line (decision 314): the date of the event it stands for (source_id is the event). */
  occurs_on?: string | null;
  /** The person moved the hour of a calendar line: the event no longer moves it. */
  time_set?: boolean;
  /** The hour the person pinned the line to in their day plan. */
  planned_at?: string | null;
}

export type Urgency = 'overdue' | 'now' | 'soon' | 'today' | 'later';
export interface Ranked { item: AgendaItem; score: number; urgency: Urgency; minutesLeft: number | null; reason: string }

export const DEFAULT_MINUTES = 30;
const MIN = 60_000;

/** The person's average minutes per line: started → done, over their last 50 such lines.
 *  Lines shorter than 2 minutes or longer than 8 hours are left out (pressed by mistake, or
 *  left open overnight). With fewer than 3 lines, their estimates; then 30 minutes. */
export function averageMinutes(items: AgendaItem[]): { minutes: number; basis: 'history' | 'estimates' | 'default'; count: number } {
  const timed = items
    .filter((i) => i.done_at && (i.started_at || (i.worked_minutes ?? 0) > 0))
    .map((i) => ({ at: Date.parse(i.done_at!), m: workedMinutes(i, new Date(i.done_at!)) }))
    .filter((x) => x.m >= 2 && x.m <= 480)
    .sort((a, b) => b.at - a.at)
    .slice(0, 50);
  if (timed.length >= 3) return { minutes: Math.round(mean(timed.map((x) => x.m))), basis: 'history', count: timed.length };
  const est = items.map((i) => i.estimate_minutes).filter((m): m is number => !!m && m > 0);
  if (est.length >= 3) return { minutes: Math.round(mean(est)), basis: 'estimates', count: est.length };
  return { minutes: DEFAULT_MINUTES, basis: 'default', count: 0 };
}

/** Lines measured before the day plan trusts the average (decision 315). */
export const PLAN_MIN_MEASURED = 25;
/** The person's own choices for the day plan (decision 323, in Settings). */
export interface PlanSettings {
  /** Minutes a line gets while there is no average to go by (or always, without use_average). */
  task_minutes: number;
  /** Move to the person's own average once enough lines were measured. */
  use_average: boolean;
  /** How many measured lines make an average. */
  min_measured: number;
}
export const DEFAULT_PLAN: PlanSettings = { task_minutes: 5, use_average: true, min_measured: PLAN_MIN_MEASURED };

/** Minutes per line for the day plan (decisions 315, 323): the set minutes (5), until enough of the
 *  person's lines were measured (started and checked off, 25); then their own average, so the plan
 *  learns whether they work faster or slower. */
export function planMinutes(items: AgendaItem[], set: PlanSettings = DEFAULT_PLAN): { minutes: number; measured: number; byAverage: boolean } {
  const a = averageMinutes(items);
  const measured = a.basis === 'history' ? a.count : 0;
  const byAverage = set.use_average && measured >= set.min_measured;
  return { minutes: byAverage ? a.minutes : set.task_minutes, measured, byAverage };
}

/** Minutes worked on a line so far: the stretches before (continued later) and the one running now. */
export function workedMinutes(i: AgendaItem, now: Date): number {
  const running = i.started_at ? Math.max(0, (now.getTime() - Date.parse(i.started_at)) / MIN) : 0;
  return (i.worked_minutes ?? 0) + running;
}

export type ContinueWhen = 'none' | 'hour' | 'tomorrow' | 'custom';
/** "Continue later" (decision 295): the minutes worked are kept, the running stretch stops, what is
 *  left is added to the details, and the line gets a new time to continue (a deadline, not a meeting). */
export function continueLater(i: AgendaItem, now: Date, note: string, when: ContinueWhen, custom?: string | null) {
  const stamp = now.toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const due = when === 'hour' ? new Date(now.getTime() + 60 * MIN)
    : when === 'tomorrow' ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0)
    : when === 'custom' && custom ? new Date(custom) : null;
  const line = `⏸ ${stamp}${note.trim() ? `: ${note.trim()}` : ''}`;
  return {
    worked_minutes: Math.round(workedMinutes(i, now)),
    started_at: null,
    details: (i.details ? `${i.details}\n${line}` : line).slice(-5000),
    ...(when === 'none' ? {} : { due_at: due && !isNaN(due.getTime()) ? due.toISOString() : null, fixed_time: false }),
  };
}

/** A line that is an appointment (decision 296): its hour is when it starts, not a deadline. */
export const looksLikeMeeting = (title: string) => /פגיש|ישיב|שיחה|שיחת|זום|zoom|meet|call|ראיון|ביקור/i.test(title);

/** The details split into the person's own text and the "continue later" notes (⏸ lines), so the
 *  last note can be shown small on the line (decision 300). */
export function splitPauses(details: string | null | undefined): { text: string; last: string | null; count: number; earlier: string[] } {
  const lines = (details ?? '').split('\n');
  const pauses = lines.filter((l) => l.startsWith('⏸'));
  return { text: lines.filter((l) => !l.startsWith('⏸')).join('\n').trim(), last: pauses.at(-1) ?? null, count: pauses.length,
    earlier: pauses.slice(0, -1).reverse() };   // the earlier notes, latest first (decision 326)
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const BASE: Record<AgendaPriority, number> = { high: 600, medium: 400, low: 200 };

export function fmtMinutes(m: number): string {
  const a = Math.round(Math.abs(m));
  if (a < 60) return `${a} דק׳`;
  const h = Math.floor(a / 60), r = a % 60;
  if (h >= 48) return `${Math.round(h / 24)} ימים`;
  return r ? `${h} ש׳ ו-${r} דק׳` : h === 1 ? 'שעה' : `${h} שעות`;
}

/** One open line's place: a score (higher first), how urgent it is, and why, in Hebrew. */
export function rankItem(item: AgendaItem, now: Date, avg: number): Ranked {
  const t = now.getTime();
  const started = item.started_at ? 150 : 0;
  // Unscheduled lines: by priority, a little higher the longer they wait (up to a week), and
  // higher once started (finish what was begun).
  if (!item.due_at) {
    const waitDays = Math.min(7, Math.max(0, (t - Date.parse(item.created_at)) / (24 * 60 * MIN)));
    const score = BASE[item.priority] + waitDays * 10 + started;
    const worked = item.worked_minutes ? `עבדת עליה ${fmtMinutes(item.worked_minutes)}` : '';
    return { item, score: score + (item.worked_minutes ? 100 : 0), urgency: 'today', minutesLeft: null, reason: item.started_at ? 'כבר התחלת' : worked };
  }
  const left = (Date.parse(item.due_at) - t) / MIN;
  const lead = item.fixed_time ? avg : item.estimate_minutes ?? avg;
  const slack = left - lead;
  const what = item.fixed_time ? 'הפגישה' : 'המועד';
  if (left <= 0) {
    // A deadline that passed is the most urgent. A meeting is on top while it runs (its own
    // length, or the average); once over it only waits to be checked off, below the high lines.
    const over = -left;
    const length = item.estimate_minutes ?? avg;
    if (item.fixed_time && over > length) {
      return { item, score: 550 + started, urgency: 'overdue', minutesLeft: left, reason: `הייתה לפני ${fmtMinutes(over)}: לסמן שבוצעה?` };
    }
    return { item, score: 1000 + Math.max(0, 50 - over / 10) + started, urgency: item.fixed_time ? 'now' : 'overdue', minutesLeft: left,
      reason: item.fixed_time ? 'מתקיימת עכשיו' : `המועד עבר לפני ${fmtMinutes(over)}` };
  }
  if (slack <= 0) {
    return { item, score: 900 + (lead - left) / Math.max(1, lead) * 90 + started, urgency: 'now', minutesLeft: left,
      reason: item.fixed_time
        ? `${what} בעוד ${fmtMinutes(left)}, פחות מהזמן הממוצע למשימה (${fmtMinutes(avg)}): לא להתחיל משהו חדש`
        : `נשארו ${fmtMinutes(left)} והמשימה לוקחת כ-${fmtMinutes(lead)}` };
  }
  const window = 2 * avg;
  if (slack <= window) {
    // Rises from just above a high-priority line to just below "now".
    return { item, score: 650 + (1 - slack / window) * 240 + started, urgency: 'soon', minutesLeft: left,
      reason: `${what} בעוד ${fmtMinutes(left)}` };
  }
  // Further away: below the lines to do today, rising slowly through the day before.
  const sameDay = new Date(item.due_at).toDateString() === now.toDateString();
  const score = (sameDay ? 150 : 50) + BASE[item.priority] / 10 + started - Math.min(90, left / 60);
  return { item, score, urgency: sameDay ? 'today' : 'later', minutesLeft: left, reason: `${what} בעוד ${fmtMinutes(left)}` };
}

/** The open lines, the one to do now first. Ties: the earlier hour, then the older line. */
export function rankAgenda(items: AgendaItem[], now: Date, avg = averageMinutes(items).minutes): Ranked[] {
  return items.filter((i) => !i.done_at).map((i) => rankItem(i, now, avg)).sort((a, b) =>
    b.score - a.score
    || (a.item.due_at ? Date.parse(a.item.due_at) : Infinity) - (b.item.due_at ? Date.parse(b.item.due_at) : Infinity)
    || Date.parse(a.item.created_at) - Date.parse(b.item.created_at));
}

/** Lines checked off today (local day), the latest first. */
export function doneToday(items: AgendaItem[], now: Date): AgendaItem[] {
  return items.filter((i) => i.done_at && new Date(i.done_at).toDateString() === now.toDateString())
    .sort((a, b) => Date.parse(b.done_at!) - Date.parse(a.done_at!));
}

/** The open lines as text for the AI (what to do now), with the app's own order and reasons. */
export function agendaForAi(ranked: Ranked[], now: Date, avg: number): string {
  const when = (s: string) => new Date(s).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const lines = ranked.map((r, i) => [
    `${i + 1}. [${r.item.id}] ${r.item.title}`,
    r.item.due_at ? (r.item.fixed_time ? `פגישה/שעה קבועה: ${when(r.item.due_at)}` : `עד: ${when(r.item.due_at)}`) : null,
    `עדיפות: ${r.item.priority}`,
    r.item.estimate_minutes ? `הערכה: ${r.item.estimate_minutes} דק׳` : null,
    r.item.started_at ? 'התחיל' : null,
    r.reason || null,
    r.item.details ? `פרטים: ${r.item.details.slice(0, 300)}` : null,
  ].filter(Boolean).join(' · '));
  return `עכשיו: ${when(now.toISOString())}\nזמן ממוצע למשימה: ${avg} דק׳\n\n${lines.join('\n') || '(אין שורות פתוחות)'}`;
}
