import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { expand, freeSlots, hhmm, layoutDay, onDay, startOfWeek, dayKey, type CalEvent } from './calendar.ts';

// Local times, whatever the machine's time zone.
const L = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi);
const ev = (id: string, start: Date, end: Date, o: Partial<CalEvent> = {}): CalEvent => ({
  id, title: id, details: null, kind: 'meeting', location: null, starts_at: start.toISOString(), ends_at: end.toISOString(),
  all_day: false, repeat: 'none', repeat_until: null, created_by: 'u1', people: [], skips: [], ...o,
});

test('a weekly event opens into its dates, without the skipped one and not after its last date', () => {
  const sync = ev('sync', L(2027, 1, 3, 9), L(2027, 1, 3, 9, 30), { repeat: 'weekly', repeat_until: '2027-01-24', skips: ['2027-01-10'] });
  const got = expand([sync], L(2027, 1, 1), L(2027, 2, 28)).map((o) => o.day);
  assert.deepEqual(got, ['2027-01-03', '2027-01-17', '2027-01-24']);
});

test('a repeating event that began long ago still shows in a later week, at the same hour', () => {
  const daily = ev('d', L(2025, 3, 1, 8), L(2025, 3, 1, 8, 15), { repeat: 'daily' });
  const got = expand([daily], L(2027, 1, 3), L(2027, 1, 5));
  assert.deepEqual(got.map((o) => o.day), ['2027-01-03', '2027-01-04']);
  assert.equal(hhmm(got[0].start), '08:00');
});

test('every two weeks and every month (no 31st in a short month)', () => {
  const bi = ev('b', L(2027, 1, 3, 10), L(2027, 1, 3, 11), { repeat: 'biweekly' });
  assert.deepEqual(expand([bi], L(2027, 1, 1), L(2027, 2, 1)).map((o) => o.day), ['2027-01-03', '2027-01-17', '2027-01-31']);
  const mo = ev('m', L(2027, 1, 31, 10), L(2027, 1, 31, 11), { repeat: 'monthly' });
  assert.deepEqual(expand([mo], L(2027, 1, 1), L(2027, 5, 1)).map((o) => o.day), ['2027-01-31', '2027-03-31']);
});

test('an event that started before the range but ends in it is shown', () => {
  const trip = ev('t', L(2027, 1, 1), L(2027, 1, 6), { all_day: true, kind: 'absence' });
  const got = expand([trip], L(2027, 1, 3), L(2027, 1, 10));
  assert.equal(got.length, 1);
  assert.ok(onDay(got[0], L(2027, 1, 5)) && !onDay(got[0], L(2027, 1, 6)));
});

test('overlapping events share the width; the next group starts fresh', () => {
  const occ = expand([
    ev('a', L(2027, 1, 3, 9), L(2027, 1, 3, 10)),
    ev('b', L(2027, 1, 3, 9, 30), L(2027, 1, 3, 11)),
    ev('c', L(2027, 1, 3, 10), L(2027, 1, 3, 10, 30)),
    ev('d', L(2027, 1, 3, 12), L(2027, 1, 3, 13)),
  ], L(2027, 1, 3), L(2027, 1, 4));
  const p = Object.fromEntries(layoutDay(occ).map((x) => [x.occ.event.id, [x.col, x.cols]]));
  assert.deepEqual(p, { a: [0, 2], b: [1, 2], c: [0, 2], d: [0, 1] });
});

test('free time common to the chosen people, in working hours, skipping weekends and absences', () => {
  const events = [
    ev('m1', L(2027, 1, 3, 10), L(2027, 1, 3, 11), { people: ['u1', 'u2'] }),
    ev('m2', L(2027, 1, 3, 13), L(2027, 1, 3, 15), { people: ['u2'] }),
    ev('other', L(2027, 1, 3, 15), L(2027, 1, 3, 17), { people: ['u3'] }),
    ev('off', L(2027, 1, 4), L(2027, 1, 5), { all_day: true, kind: 'absence', people: ['u1'] }),
  ];
  const days = [0, 1, 5].map((n) => new Date(2027, 0, 3 + n));   // Sunday, Monday (u1 away), Friday
  const occ = expand(events, L(2027, 1, 3), L(2027, 1, 9));
  const got = freeSlots(occ, ['u1', 'u2'], days, 60, { dayStart: 9, dayEnd: 18, workDays: [0, 1, 2, 3, 4] })
    .map((s) => `${dayKey(s.start)} ${hhmm(s.start)}-${hhmm(s.end)}`);
  assert.deepEqual(got, ['2027-01-03 09:00-10:00', '2027-01-03 11:00-13:00', '2027-01-03 15:00-18:00']);
});

test('no free time in the past; it starts at the next quarter hour', () => {
  const got = freeSlots([], ['u1'], [L(2027, 1, 3)], 30, { dayStart: 9, dayEnd: 18, workDays: [0], notBefore: L(2027, 1, 3, 16, 50) });
  assert.deepEqual(got.map((s) => `${hhmm(s.start)}-${hhmm(s.end)}`), ['17:00-18:00']);
});

test('the week starts on Sunday', () => {
  assert.equal(dayKey(startOfWeek(L(2027, 1, 6, 15))), '2027-01-03');
});

test('an hour with short items grows so each has a line, the same hour on every day; y and back', async () => {
  const { hourHeights, yAt, minutesAtY } = await import('./calendar.ts');
  const h = hourHeights([
    { start: L(2027, 1, 3, 9), end: L(2027, 1, 3, 9, 5) },        // 5 minutes: 9:00 grows to 12 lines
    { start: L(2027, 1, 4, 10, 50), end: L(2027, 1, 4, 11, 20) }, // 30 minutes over two hours, another day
    { start: L(2027, 1, 3, 12), end: L(2027, 1, 3, 14) },         // long: no change
  ], 7, 21, 44, 18);
  assert.deepEqual(h.slice(0, 8), [44, 44, 216, 44, 44, 44, 44, 44]);
  assert.equal(h[3], 44, 'a 30-minute item fits a normal hour');
  assert.equal(yAt(h, 7, L(2027, 1, 3, 9, 5)), 88 + 18);
  assert.equal(yAt(h, 7, L(2027, 1, 3, 10)), 88 + 216);
  assert.equal(minutesAtY(h, 88 + 18 * 3 + 1, 5), 2 * 60 + 15);
  assert.equal(minutesAtY(h, 88 + 216 + 22, 30), 3 * 60 + 30);
});
