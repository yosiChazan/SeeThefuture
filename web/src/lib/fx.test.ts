import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { convert, parseAmount } from './fx.ts';

test('amounts are read from marked text, with the currency written beside them', () => {
  assert.deepEqual(parseAmount('1,234.50 ₪'), { amount: 1234.5, currency: 'ILS' });
  assert.deepEqual(parseAmount('€ 300'), { amount: 300, currency: 'EUR' });
  assert.deepEqual(parseAmount('12 500,75 lei'), { amount: 12500.75, currency: 'RON' });
  assert.deepEqual(parseAmount('1.234,5 €'), { amount: 1234.5, currency: 'EUR' });
  assert.deepEqual(parseAmount('-40$'), { amount: -40, currency: 'USD' });
  assert.deepEqual(parseAmount('\u20681,000\u2069 ₴'), { amount: 1000, currency: 'UAH' });
  assert.deepEqual(parseAmount('2500 דולר'), { amount: 2500, currency: 'USD' });
  assert.deepEqual(parseAmount('750'), { amount: 750, currency: null });
  assert.deepEqual(parseAmount('3,5'), { amount: 3.5, currency: null });
  assert.deepEqual(parseAmount('₾ 1,200'), { amount: 1200, currency: 'GEL' });
});

test('text that is not one amount is not read', () => {
  assert.equal(parseAmount('דירה 48'), null);
  assert.equal(parseAmount('12 ו-14'), null);
  assert.equal(parseAmount('31.12.2026'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('שלום'), null);
});

test('conversion goes through the hryvnia', () => {
  const rates = { USD: 40, EUR: 44, ILS: 11 };
  assert.equal(convert(100, 'USD', 'UAH', rates), 4000);
  assert.equal(convert(4000, 'UAH', 'USD', rates), 100);
  assert.equal(convert(110, 'EUR', 'ILS', rates), 440);
  assert.equal(convert(1, 'USD', 'RON', rates), null);
});
