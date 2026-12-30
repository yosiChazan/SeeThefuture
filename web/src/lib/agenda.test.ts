import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { agendaForAi, averageMinutes, continueLater, doneToday, fmtMinutes, looksLikeMeeting, rankAgenda, splitPauses, type AgendaItem } from './agenda.ts';

const NOW = new Date('2026-12-21T10:00:00+02:00');
const at = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();
const it = (id: string, o: Partial<AgendaItem> = {}): AgendaItem => ({
  id, title: id, due_at: null, fixed_time: false, estimate_minutes: null, priority: 'medium',
  source_kind: 'manual', started_at: null, done_at: null, created_at: at(-60), ...o,
});
const order = (items: AgendaItem[], avg = 30) => rankAgenda(items, NOW, avg).map((r) => r.item.id);

test('the average comes from started-and-done lines, then estimates, then 30 minutes', () => {
  const done = (id: string, m: number) => it(id, { started_at: at(-m - 100), done_at: at(-100) });
  assert.deepEqual(averageMinutes([done('a', 20), done('b', 40), done('c', 30)]), { minutes: 30, basis: 'history', count: 3 });
  // A line pressed by mistake (1 minute) or left open overnight (10 hours) does not count.
  assert.equal(averageMinutes([done('a', 20), done('b', 40), done('c', 30), done('d', 1), done('e', 600)]).minutes, 30);
  assert.deepEqual(averageMinutes([it('a', { estimate_minutes: 10 }), it('b', { estimate_minutes: 20 }), it('c', { estimate_minutes: 60 })]), { minutes: 30, basis: 'estimates', count: 3 });
  assert.deepEqual(averageMinutes([done('a', 20)]), { minutes: 30, basis: 'default', count: 0 });
});

test('a meeting rises as its hour comes closer, measured by the average line', () => {
  const meeting = (min: number) => it('meeting', { due_at: at(min), fixed_time: true, estimate_minutes: 60 });
  const lines = [it('high', { priority: 'high' }), it('medium'), it('low', { priority: 'low' })];
  // Tomorrow: under everything to do today.
  assert.deepEqual(order([meeting(24 * 60), ...lines]), ['high', 'medium', 'low', 'meeting']);
  // In 3 hours (more than twice the average ahead): still under the lines to do.
  assert.deepEqual(order([meeting(180), ...lines]), ['high', 'medium', 'low', 'meeting']);
  // In 70 minutes (inside twice the average): above the high-priority line.
  assert.deepEqual(order([meeting(70), ...lines]), ['meeting', 'high', 'medium', 'low']);
  const soon = rankAgenda([meeting(70)], NOW, 30)[0];
  assert.equal(soon.urgency, 'soon');
  // In 25 minutes, less than an average line: "now", do not start anything new.
  const now = rankAgenda([meeting(25)], NOW, 30)[0];
  assert.equal(now.urgency, 'now');
  assert.match(now.reason, /לא להתחיל משהו חדש/);
  // The closer, the higher.
  assert.ok(rankAgenda([meeting(10)], NOW, 30)[0].score > now.score);
  assert.ok(now.score > soon.score);
  // A longer average brings it to the top earlier.
  assert.equal(rankAgenda([meeting(50)], NOW, 30)[0].urgency, 'soon');
  assert.equal(rankAgenda([meeting(50)], NOW, 60)[0].urgency, 'now');
});

test('a running meeting stays on top; an old one only waits to be checked off', () => {
  const running = it('running', { due_at: at(-20), fixed_time: true, estimate_minutes: 60 });
  const old = it('old', { due_at: at(-180), fixed_time: true, estimate_minutes: 60 });
  const r = rankAgenda([running, old, it('high', { priority: 'high' })], NOW, 30);
  assert.deepEqual(r.map((x) => x.item.id), ['running', 'high', 'old']);
  assert.equal(r[0].reason, 'מתקיימת עכשיו');
  assert.match(r[2].reason, /לסמן שבוצעה/);
});

test('a deadline counts the line\'s own estimate; a missed one is on top', () => {
  const big = it('big', { due_at: at(100), estimate_minutes: 120 });
  const small = it('small', { due_at: at(100), estimate_minutes: 10 });
  const ranked = rankAgenda([small, big], NOW, 30);
  assert.deepEqual(ranked.map((x) => x.item.id), ['big', 'small']);
  assert.equal(ranked[0].urgency, 'now');
  assert.equal(rankAgenda([it('missed', { due_at: at(-5) })], NOW, 30)[0].urgency, 'overdue');
});

test('unscheduled lines: priority, then a started line, then the older one; done lines leave', () => {
  assert.deepEqual(order([it('new', { created_at: at(-5) }), it('old', { created_at: at(-3 * 24 * 60) }), it('started', { started_at: at(-10) }), it('done', { done_at: at(-1) })]),
    ['started', 'old', 'new']);
  assert.deepEqual(order([it('m'), it('h', { priority: 'high' })]), ['h', 'm']);
});

test('done today, minutes in words, and the text for the AI', () => {
  assert.deepEqual(doneToday([it('a', { done_at: at(-30) }), it('b', { done_at: at(-24 * 60) }), it('c', { done_at: at(-5) }), it('d')], NOW).map((x) => x.id), ['c', 'a']);
  assert.equal(fmtMinutes(25), '25 דק׳');
  assert.equal(fmtMinutes(60), 'שעה');
  assert.equal(fmtMinutes(90), '1 ש׳ ו-30 דק׳');
  assert.equal(fmtMinutes(120), '2 שעות');
  const text = agendaForAi(rankAgenda([it('x', { title: 'פגישה', due_at: at(20), fixed_time: true })], NOW, 30), NOW, 30);
  assert.match(text, /זמן ממוצע למשימה: 30/);
  assert.match(text, /\[x\] פגישה · פגישה\/שעה קבועה/);
});

test('continue later keeps the minutes worked, and the average counts the whole line', () => {
  const line = it('x', { started_at: at(-40), details: 'פרטים', worked_minutes: 20 });
  const p = continueLater(line, NOW, 'נשאר לשלוח את הקובץ', 'hour');
  assert.equal(p.worked_minutes, 60);
  assert.equal(p.started_at, null);
  assert.match(p.details, /^פרטים\n⏸ .*: נשאר לשלוח את הקובץ$/);
  assert.equal(p.due_at, at(60));
  assert.equal(p.fixed_time, false);
  const tomorrow = continueLater(line, NOW, '', 'tomorrow');
  assert.equal(new Date(tomorrow.due_at!).getHours(), 9);
  assert.equal(new Date(tomorrow.due_at!).getDate(), NOW.getDate() + 1);
  assert.ok(!('due_at' in continueLater(line, NOW, '', 'none')));
  // Done after two stretches: 25 minutes before, 10 now; three such lines average 35.
  const done = (id: string) => it(id, { worked_minutes: 25, started_at: at(-10), done_at: at(0) });
  assert.deepEqual(averageMinutes([done('a'), done('b'), done('c')]), { minutes: 35, basis: 'history', count: 3 });
  // A line continued later stays above a fresh one of the same priority.
  assert.deepEqual(order([it('fresh'), it('cont', { worked_minutes: 15 })]), ['cont', 'fresh']);
});

test('a meeting, a call or a visit is recognised as an appointment', () => {
  for (const t of ['פגישת הנהלה', 'פגישה עם דוד', 'שיחה עם גרשון', 'ישיבת צוות', 'Zoom with Itai']) assert.ok(looksLikeMeeting(t), t);
  for (const t of ['לשלוח דוח לאיתי', 'לבדוק העברות']) assert.ok(!looksLikeMeeting(t), t);
});

test('the last "continue later" note is found apart from the details', () => {
  assert.deepEqual(splitPauses('פרטים\n⏸ 21.12 11:40: נשאר הקובץ\nעוד שורה\n⏸ 22.12 09:00: חיכיתי לתשובה'),
    { text: 'פרטים\nעוד שורה', last: '⏸ 22.12 09:00: חיכיתי לתשובה', count: 2, earlier: ['⏸ 21.12 11:40: נשאר הקובץ'] });
  assert.deepEqual(splitPauses(null), { text: '', last: null, count: 0, earlier: [] });
  assert.deepEqual(splitPauses('⏸ a\n⏸ b\n⏸ c\n⏸ d').earlier, ['⏸ c', '⏸ b', '⏸ a'], 'the earlier notes, latest first');
});
