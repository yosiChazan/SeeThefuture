import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemCategories, keep, prompt, since } from './logic.ts';

const rows = [
  { id: 'r1', property_id: 'p1', occurred_on: '2027-01-10', description: 'Матрас', amount: '4500 UAH' },
  { id: 'r2', property_id: 'p2', occurred_on: '2027-01-12', description: 'Сантехник', amount: '800 UAH' },
];
const past = [
  { transaction_id: 't1', property_id: 'p1', occurred_on: '2026-02-14', description: 'мазрен / матрас', amount: '4200 UAH' },
  { transaction_id: 't2', property_id: 'p2', occurred_on: '2026-03-01', description: 'Матрас', amount: '4000 UAH' },
  { transaction_id: 't3', property_id: 'p1', occurred_on: '2027-02-01', description: 'Матрас', amount: '4000 UAH' },
];

test('only expense categories that can be an item are compared', () => {
  const s = itemCategories([{ code: 'repair', expense: true }, { code: 'rent', expense: false }, { code: 'utilities', expense: true },
    { code: 'other', expense: true }, { code: 'c_furniture', expense: true }, { code: 'transfer', expense: true }]);
  assert.deepEqual([...s].sort(), ['c_furniture', 'other', 'repair']);
});

test('history goes back 3 years from the earliest new row', () => {
  assert.equal(since(rows, '2027-03-01'), '2024-01-10');
  assert.equal(since([], '2027-03-01'), '2024-03-01');
});

test('the prompt shows each apartment with only its own earlier movements', () => {
  const p = prompt(rows, past);
  const [a, b] = p.split('</apartment>');
  assert.match(a, /\[r1\]/); assert.match(a, /\[t1\]/); assert.doesNotMatch(a, /\[t2\]|\[t3\]/);
  assert.match(b, /\[r2\]/); assert.match(b, /\[t2\]/);
});

test('an answer is kept only for an earlier movement of the same apartment', () => {
  const out = keep([
    { row_id: 'r1', transaction_id: 't1', item: 'מזרן' },
    { row_id: 'r1', transaction_id: 't1', item: 'מזרן' },   // twice
    { row_id: 'r1', transaction_id: 't2', item: 'מזרן' },   // other apartment
    { row_id: 'r1', transaction_id: 't3', item: 'מזרן' },   // later
    { row_id: 'rX', transaction_id: 't1', item: 'מזרן' },   // unknown row
    { row_id: 'r2', transaction_id: 't2', item: ' ' },      // no item
  ], rows, past);
  assert.deepEqual(out, [{ row_id: 'r1', transaction_id: 't1', item: 'מזרן' }]);
});
