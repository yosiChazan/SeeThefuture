import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { planMinutes, type AgendaItem } from './agenda.ts';
import { expand, freeSlots, type CalEvent } from './calendar.ts';
import { notToday, planDays, remainingMinutes } from './dayPlan.ts';
import { commonWindow, workWindow, type WorkDay, type WorkHour } from './workHours.ts';

const L = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi);
const hm = (d: Date) => `${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
const line = (id: string, o: Partial<AgendaItem> = {}): AgendaItem => ({
  id, title: id, due_at: null, fixed_time: false, estimate_minutes: null, priority: 'medium', source_kind: 'manual',
  started_at: null, done_at: null, created_at: L(2027, 1, 3, 8).toISOString(), ...o,
});
// Sunday 3.1.2027 and Monday 4.1.2027, 9:00–18:00.
const win = (d: number, from = 9, to = 18) => ({ start: L(2027, 1, d, from), end: L(2027, 1, d, to) });

test('working hours: the week, a single date that differs, and the default for someone who set none', () => {
  const week: WorkHour[] = [{ user_id: 'a', weekday: 0, starts: '08:00:00', ends: '16:00:00' }, { user_id: 'a', weekday: 5, starts: '09:00', ends: '13:00' }];
  const days: WorkDay[] = [{ user_id: 'a', day: '2027-01-08', starts: null, ends: null, note: 'חופש' }];
  assert.equal(hm(workWindow('a', L(2027, 1, 3), week, days)!.start), '3 8:00');
  assert.equal(workWindow('a', L(2027, 1, 4), week, days), null, 'Monday is not in their week');
  assert.equal(workWindow('a', L(2027, 1, 8), week, days), null, 'a day off');
  assert.equal(hm(workWindow('b', L(2027, 1, 4), week, days)!.end), '4 18:00', 'Sunday–Thursday 9–18 by default');
  assert.equal(workWindow('b', L(2027, 1, 9), week, days), null);
  const both = commonWindow(['a', 'b'], L(2027, 1, 3), week, days)!;
  assert.equal(`${hm(both.start)}-${hm(both.end)}`, '3 9:00-3 16:00', 'where both work');
});

test('the common free time keeps to everyone\'s working hours', () => {
  const ev: CalEvent = { id: 'e', title: 'e', details: null, kind: 'meeting', location: null, starts_at: L(2027, 1, 3, 10).toISOString(), ends_at: L(2027, 1, 3, 11).toISOString(),
    all_day: false, repeat: 'none', repeat_until: null, created_by: 'a', people: ['a'], skips: [] };
  const week: WorkHour[] = [{ user_id: 'a', weekday: 0, starts: '09:00', ends: '12:00' }];
  const slots = freeSlots(expand([ev], L(2027, 1, 3), L(2027, 1, 5)), ['a'], [L(2027, 1, 3), L(2027, 1, 4)], 30,
    { dayStart: 0, dayEnd: 24, workDays: [], windowOf: (d) => commonWindow(['a'], d, week, []) });
  assert.deepEqual(slots.map((s) => `${hm(s.start)}-${hm(s.end)}`), ['3 9:00-3 10:00', '3 11:00-3 12:00']);
});

test('the plan keeps meetings and pinned lines, and fills the free time in the agenda\'s order', () => {
  const now = L(2027, 1, 3, 9);
  const items = [
    line('meeting', { due_at: L(2027, 1, 3, 11).toISOString(), fixed_time: true, estimate_minutes: 60 }),
    line('pinned', { planned_at: L(2027, 1, 3, 14).toISOString(), estimate_minutes: 30 }),
    line('urgent', { priority: 'high', estimate_minutes: 90 }),
    line('normal', { estimate_minutes: 60 }),
    line('done', { done_at: now.toISOString() }),
    line('cal', { source_kind: 'calendar', due_at: L(2027, 1, 3, 16).toISOString(), fixed_time: true, estimate_minutes: 60 }),
  ];
  const busy = [{ start: L(2027, 1, 3, 16), end: L(2027, 1, 3, 17) }];   // the team event behind "cal"
  const plan = planDays(items, busy, [win(3)], now, 30);
  assert.deepEqual(plan.blocks.map((b) => `${b.item.id} ${hm(b.start)}-${hm(b.end)} ${b.kind}`), [
    'urgent 3 9:00-3 10:30 planned',
    'normal 3 10:30-3 11:00 planned',
    'meeting 3 11:00-3 12:00 fixed',
    'normal 3 12:00-3 12:30 planned',
    'pinned 3 14:00-3 14:30 pinned',
  ]);
  assert.deepEqual(plan.unplaced, []);
});

test('what does not fit today goes to the next working day, and is counted as not today', () => {
  const now = L(2027, 1, 3, 16);
  const items = [line('a', { estimate_minutes: 90 }), line('b', { estimate_minutes: 120 })];
  const plan = planDays(items, [], [win(3), win(4)], now, 30);
  assert.deepEqual(plan.blocks.map((b) => `${b.item.id} ${hm(b.start)}-${hm(b.end)}`), ['a 3 16:00-3 17:30', 'b 3 17:30-3 18:00', 'b 4 9:00-4 10:30']);
  assert.deepEqual(notToday(plan, items, now).map((i) => i.id), []);
  const late = planDays(items, [], [win(3), win(4)], L(2027, 1, 3, 17, 50), 30);
  assert.deepEqual(notToday(late, items, L(2027, 1, 3, 17, 50)).map((i) => i.id), ['b'], 'the last 10 minutes start the first line');
});

test('lines with no length of their own get 5 minutes each, one after the other', () => {
  const now = L(2027, 1, 3, 9);
  const plan = planDays([line('a'), line('b'), line('c', { estimate_minutes: 20 })], [], [win(3)], now, 45);
  assert.deepEqual(plan.blocks.map((b) => `${b.item.id} ${hm(b.start)}-${hm(b.end)}`), ['a 3 9:00-3 9:05', 'b 3 9:05-3 9:10', 'c 3 9:10-3 9:30']);
});

test('a line worked on before needs only what is left', () => {
  assert.equal(remainingMinutes(line('x', { estimate_minutes: 60, worked_minutes: 40 })), 20);
  assert.equal(remainingMinutes(line('x', { estimate_minutes: 60, worked_minutes: 58 })), 5);
  assert.equal(remainingMinutes(line('x')), 5, 'a line with no length of its own gets 5 minutes');
});

test('5 minutes a line until 25 lines were measured, then the person\'s own average', () => {
  const measured = (n: number, m: number) => Array.from({ length: n }, (_, k) => line(`d${k}`, {
    started_at: L(2027, 1, 2, 9).toISOString(), done_at: new Date(L(2027, 1, 2, 9).getTime() + m * 60000).toISOString() }));
  assert.deepEqual(planMinutes(measured(24, 12)), { minutes: 5, measured: 24, byAverage: false });
  assert.deepEqual(planMinutes(measured(25, 12)), { minutes: 12, measured: 25, byAverage: true });
  assert.deepEqual(planMinutes(measured(25, 12), { task_minutes: 10, use_average: false, min_measured: 25 }), { minutes: 10, measured: 25, byAverage: false }, 'the set minutes, always');
  assert.deepEqual(planMinutes(measured(10, 12), { task_minutes: 10, use_average: true, min_measured: 10 }), { minutes: 12, measured: 10, byAverage: true }, 'an average from fewer lines');
  assert.equal(remainingMinutes(line('x'), 12), 10, 'to the nearest 5 minutes');
  const plan = planDays([line('a'), line('b')], [], [win(3)], L(2027, 1, 3, 9), 12, 20);
  assert.deepEqual(plan.blocks.map((b) => `${b.item.id} ${hm(b.start)}-${hm(b.end)}`), ['a 3 9:00-3 9:20', 'b 3 9:20-3 9:40']);
});
