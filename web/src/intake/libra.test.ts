import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseLibra } from './libra.ts';
import { groupLines, type PdfLine } from './pdflines.ts';
import { FormatError } from './types.ts';
import { reconcile, type Transfer } from './verify.ts';

// A real Libra statement of an owner's RON account (decision 293), as pdf.js reads it, with
// the owner's name, address, client code and both account numbers replaced.
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/libra_ron.json', import.meta.url), 'utf8')) as PdfLine[];

test('pdf lines: runs on one baseline are one line, left to right', () => {
  const lines = groupLines([[
    { str: '280.60', transform: [1, 0, 0, 1, 457, 567.36] },
    { str: 'Tranzactie Platitor: EDEN', transform: [1, 0, 0, 1, 81, 568.3] },
    { str: '09/06/2026', transform: [1, 0, 0, 1, 24, 567.36] },
    { str: 'IMPEX SRL', transform: [1, 0, 0, 1, 81, 558.29] },
    { str: ' ', transform: [1, 0, 0, 1, 90, 558.29] },
  ]]);
  assert.deepEqual(lines.map((l) => l.cells.map((c) => c.s)), [['09/06/2026', 'Tranzactie Platitor: EDEN', '280.60'], ['IMPEX SRL']]);
});

test('Libra statement: header, every movement, payer, details and reference', () => {
  const s = parseLibra(fixture());
  assert.equal(s.iban, 'RO00BREL0000000000000001');
  assert.equal(s.holder, 'TEST OWNER');
  assert.equal(s.currency, 'RON');
  assert.deepEqual([s.from, s.to, s.opening, s.closing], ['2026-06-01', '2026-09-23', 5742.66, 7185.46]);
  assert.equal(s.lines.length, 6);
  assert.deepEqual(s.lines.map((l) => [l.date, l.amount]), [
    ['2026-06-04', -5], ['2026-06-09', 280.6], ['2026-07-06', -5], ['2026-08-04', -5], ['2026-09-04', -5], ['2026-09-15', 1182.2],
  ]);
  const credit = s.lines[1];
  assert.equal(credit.payer, 'EDEN INVESTMENTS IMPEX SRL');
  assert.equal(credit.payerIban, 'RO00RZBR0000000000000002');
  assert.equal(credit.details, 'chirie Smardan18 - ap.53 ctr. 588 iun.2026');
  assert.equal(credit.ref, 'FT261601TNW2');
  // The bank's footer never ends up in a description.
  assert.ok(s.lines.every((l) => !/LIBRA INTERNET BANK|Pagina/.test(l.description)));
});

test('Libra statement: an amount that does not add up to the printed balance reads nothing', () => {
  const lines = fixture();
  const row = lines.find((l) => l.cells.some((c) => c.s === '280.60'))!;
  row.cells.find((c) => c.s === '280.60')!.s = '208.60';
  assert.throws(() => parseLibra(lines), FormatError);
});

test('Libra statement: another file is refused', () => {
  const lines = fixture().filter((l) => !l.cells.some((c) => c.s === 'EXTRAS CONT'));
  assert.throws(() => parseLibra(lines), FormatError);
  const noFinal = fixture().filter((l) => l.cells[0]?.s !== 'SOLD FINAL');
  assert.throws(() => parseLibra(noFinal), FormatError);
});

const t = (id: string, date: string, amount: number, extra: Partial<Transfer> = {}): Transfer =>
  ({ id, date, amount, description: null, bankRef: null, verified: false, ...extra });

test('reconcile: same day verifies, another day asks, the closest date wins', () => {
  const s = parseLibra(fixture());
  const r = reconcile(s.lines, [
    t('june', '2026-06-09', 280.6),            // same day
    t('sep-far', '2026-05-01', 1182.2),        // same amount, far
    t('sep-near', '2026-09-30', 1182.2),       // same amount, 15 days off: proposed
    t('other', '2026-07-10', 999),             // in the period, nothing in the bank
    t('old', '2025-01-10', 500),               // outside the period: not listed
  ], s);
  assert.deepEqual(r.exact.map((m) => m.transfer.id), ['june']);
  assert.deepEqual(r.ask.map((m) => [m.transfer.id, m.days]), [['sep-near', 15]]);
  assert.deepEqual(r.systemOnly.map((x) => x.id), ['other']);
  assert.equal(r.bankOnly.length, 0);
  // Debits are never matched.
  assert.ok([...r.exact, ...r.ask].every((m) => m.line.amount > 0));
});

test('reconcile: each transfer and each credit once; verified transfers and used references are skipped', () => {
  const s = parseLibra(fixture());
  // Only one transfer of 1,182.20 left, already verified by hand: the credit has no match.
  const r = reconcile(s.lines, [t('june', '2026-06-01', 280.6, { verified: true, bankRef: 'FT261601TNW2' }), t('hand', '2026-09-15', 1182.2, { verified: true })], s);
  assert.equal(r.already.length, 1);
  assert.equal(r.already[0].ref, 'FT261601TNW2');
  assert.deepEqual(r.bankOnly.map((l) => l.amount), [1182.2]);
  assert.equal(r.exact.length + r.ask.length, 0);

  // Two credits of the same amount and two transfers: each goes to its nearest.
  const lines = [
    { date: '2026-03-03', amount: 100, description: '', payer: null, payerIban: null, details: null, ref: 'A' },
    { date: '2026-04-05', amount: 100, description: '', payer: null, payerIban: null, details: null, ref: 'B' },
  ];
  const r2 = reconcile(lines, [t('apr', '2026-04-01', 100), t('mar', '2026-03-03', 100)], { from: '2026-03-01', to: '2026-04-30' });
  assert.deepEqual(r2.exact.map((m) => [m.line.ref, m.transfer.id]), [['A', 'mar']]);
  assert.deepEqual(r2.ask.map((m) => [m.line.ref, m.transfer.id, m.days]), [['B', 'apr', 4]]);
});
