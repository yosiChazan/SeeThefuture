import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { censorEntries, isMerged } from './censor.ts';
import type { EntryRow } from './queries';

const row = (id: string, account: string, on: string, category: string, amount: number, property = 'p1', memo: string | null = 'x'): EntryRow => ({
  id, amount, currency: 'UAH', memo, account_id: account,
  property: { id: property, unit_no: '1', building: null },
  transaction: { id: `t${id}`, occurred_on: on, category, description: '10% ויטאלי', status: 'posted', import_batch_id: 'b' },
});

test('censored ledger: the manager\'s and the office\'s fees are one line, other lines stay', () => {
  const out = censorEntries([
    row('1', 'a', '2026-02-01', 'rent', 1000),
    row('2', 'a', '2026-02-01', 'mgmt_fee', -100),
    row('3', 'a', '2026-02-01', 'office_fee', -50),
    row('4', 'a', '2026-02-01', 'mgmt_fee', -70, 'p2'),   // another apartment: its own line
    row('5', 'a', '2026-03-01', 'mgmt_fee', -100),        // another month
    row('6', 'b', '2026-02-01', 'office_fee', -50),       // another account
  ]);
  assert.deepEqual(out.map((e) => [e.transaction.category, e.amount, e.memo, e.transaction.description]), [
    ['rent', 1000, 'x', '10% ויטאלי'],
    ['fee', -150, null, null],
    ['fee', -70, null, null],
    ['fee', -50, null, null],
    ['fee', -100, null, null],
  ]);
  assert.deepEqual(out.map(isMerged), [false, true, true, true, true]);
  // The sum is the same as before.
  assert.equal(out.reduce((s, e) => s + e.amount, 0), 1000 - 100 - 50 - 70 - 100 - 50);
});

test('censored ledger: the office\'s fee on the 1st and the manager\'s at the month\'s end are one line (decision 306)', () => {
  const out = censorEntries([
    row('1', 'a', '2026-11-01', 'office_fee', -50),
    row('2', 'a', '2026-11-05', 'rent', 1000),
    row('3', 'a', '2026-11-30', 'mgmt_fee', -100),
    row('4', 'a', '2026-12-01', 'office_fee', -50),
  ]);
  assert.deepEqual(out.map((e) => [e.transaction.occurred_on, e.transaction.category, e.amount]), [
    ['2026-11-05', 'rent', 1000], ['2026-11-30', 'fee', -150], ['2026-12-01', 'fee', -50],
  ]);
});

test('censored ledger: a range that starts mid-month keeps the fees before it apart (decision 307)', () => {
  const out = censorEntries([row('1', 'a', '2026-11-01', 'office_fee', -50), row('2', 'a', '2026-11-30', 'mgmt_fee', -100)], undefined, '2026-11-15');
  assert.deepEqual(out.map((e) => [e.transaction.occurred_on, e.amount]), [['2026-11-01', -50], ['2026-11-30', -100]]);
});

test('censored ledger: only the accounts kept', () => {
  const out = censorEntries([row('1', 'a', '2026-02-01', 'rent', 1000), row('2', 'office', '2026-02-01', 'mgmt_fee', 100)], (id) => id === 'a');
  assert.deepEqual(out.map((e) => e.id), ['1']);
});
