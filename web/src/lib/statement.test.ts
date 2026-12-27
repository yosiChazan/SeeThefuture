import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { buildStatement, combine, mergeFees } from './statement.ts';

test('a statement: opening, months, lines, closing; an account with nothing is left out', () => {
  const accounts = [{ id: 'a', title: 'קופה אצל גרשון', currency: 'UAH' }, { id: 'b', title: 'ריק', currency: 'USD' }];
  const e = (on: string, amount: number) => ({ account_id: 'a', amount, on, label: 'x', place: null });
  const [s, ...rest] = buildStatement(accounts, [e('2026-01-10', 1000), e('2026-02-01', 500), e('2026-02-15', -200), e('2026-03-01', 300), e('2026-04-01', 50)], '2026-02-01', '2026-03-31');
  assert.equal(rest.length, 0);
  assert.equal(s.opening, 1000);
  assert.deepEqual(s.months.map((m) => [m.month, m.income, m.expenses, m.balance]), [['2026-02', 500, -200, 1300], ['2026-03', 300, 0, 1600]]);
  assert.deepEqual(s.lines.map((l) => l.balance), [1500, 1300, 1600]);
  assert.equal(s.closing, 1600);
});

test('the manager\'s fee and the company\'s are one line (decision 255)', () => {
  const lines = mergeFees([
    { account_id: 'a', amount: 1000, on: '2026-11-05', label: 'שכירות', place: 'X 1' },
    { account_id: 'a', amount: -100, on: '2026-11-05', label: 'דמי ניהול', place: 'X 1', fee: true },
    { account_id: 'a', amount: -50, on: '2026-11-05', label: 'דמי ניהול', place: 'X 1', fee: true },
    { account_id: 'a', amount: -60, on: '2026-12-05', label: 'דמי ניהול', place: 'X 1', fee: true },
  ]);
  assert.deepEqual(lines.map((l) => [l.label, l.amount]), [['שכירות', 1000], ['דמי ניהול', -150], ['דמי ניהול', -60]]);
});

test('the fees of one month are one line, on the last of their days, and a period cuts a month (decision 306)', () => {
  const f = (on: string, amount: number) => ({ account_id: 'a', amount, on, label: 'דמי ניהול', place: 'X 1', fee: true });
  const lines = mergeFees([f('2026-11-01', -50), { account_id: 'a', amount: 1000, on: '2026-11-03', label: 'שכירות', place: 'X 1' }, f('2026-11-30', -100), f('2026-12-01', -50), f('2026-12-31', -100)]);
  assert.deepEqual(lines.map((l) => [l.on, l.label, l.amount]), [['2026-11-03', 'שכירות', 1000], ['2026-11-30', 'דמי ניהול', -150], ['2026-12-31', 'דמי ניהול', -150]]);
  const cut = mergeFees([f('2026-12-01', -50), f('2026-12-31', -100)], '2026-11-01', '2026-12-20');
  assert.deepEqual(cut.map((l) => [l.on, l.amount]), [['2026-12-01', -50], ['2026-12-31', -100]]);
});

test('all accounts by date, with every balance (decision 256)', () => {
  const st = buildStatement([{ id: 'a', title: 'A', currency: 'UAH' }, { id: 'b', title: 'B', currency: 'USD' }], [
    { account_id: 'a', amount: 100, on: '2026-01-01', label: 'פתיחה', place: null },
    { account_id: 'a', amount: 50, on: '2026-11-03', label: 'שכירות', place: null },
    { account_id: 'b', amount: 10, on: '2026-11-02', label: 'המרה', place: null },
    { account_id: 'a', amount: -20, on: '2026-11-05', label: 'דמי ניהול', place: null },
  ], '2026-11-01', '2026-11-30');
  const c = combine(st);
  assert.deepEqual(c.opening, [100, 0]);
  assert.deepEqual(c.lines.map((l) => [l.on, l.account, l.balances]), [['2026-11-02', 1, [100, 10]], ['2026-11-03', 0, [150, 10]], ['2026-11-05', 0, [130, 10]]]);
  assert.deepEqual(c.closing, [130, 10]);
});
