import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { linesFromRows, parseLibra } from './libra.ts';
import { groupLines, type PdfLine } from './pdflines.ts';
import { FormatError } from './types.ts';
import type { XlsValue } from './xls.ts';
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
    { date: '2026-03-03', amount: 100, description: '', payer: null, payerIban: null, details: null, ref: 'A', internal: false },
    { date: '2026-04-05', amount: 100, description: '', payer: null, payerIban: null, details: null, ref: 'B', internal: false },
  ];
  const r2 = reconcile(lines, [t('apr', '2026-04-01', 100), t('mar', '2026-03-03', 100)], { from: '2026-03-01', to: '2026-04-30' });
  assert.deepEqual(r2.exact.map((m) => [m.line.ref, m.transfer.id]), [['A', 'mar']]);
  assert.deepEqual(r2.ask.map((m) => [m.line.ref, m.transfer.id, m.days]), [['B', 'apr', 4]]);
});

const line = (date: string, amount: number, payer: string | null, ref: string) =>
  ({ date, amount, description: payer ? `Tranzactie Platitor: ${payer}` : 'Tranzactie', payer, payerIban: null, details: null, ref, internal: false });

test('reconcile: another amount near the date, missing, undeclared, and credits from others', () => {
  const lines = [
    line('2026-03-05', 100, 'EDEN INVESTMENTS IMPEX SRL', 'A'),   // declared, same day
    line('2026-04-06', 590, 'EDEN INVESTMENTS IMPEX SRL', 'B'),   // declared as 600 on 4.4: another amount
    line('2026-05-20', 777, 'EDEN INVESTMENTS IMPEX SRL', 'C'),   // nobody declared it
    line('2026-05-21', 777, 'POPESCU ION', 'D'),                  // a tenant, not Itai
  ];
  const period = { from: '2026-03-01', to: '2026-05-31' };
  const r = reconcile(lines, [
    t('mar', '2026-03-05', 100),
    t('apr', '2026-04-04', 600),
    t('may', '2026-05-05', 250),                     // nothing in the bank, 15 days from C
    t('feb', '2026-02-10', 300, { verified: true }), // outside the period: not counted
    t('mar2', '2026-03-20', 50, { verified: true }), // verified before: counted as arrived
  ], period);
  assert.deepEqual(r.exact.map((m) => m.transfer.id), ['mar']);
  assert.deepEqual(r.amountDiff.map((m) => [m.line.ref, m.transfer.id, m.days]), [['B', 'apr', 2]]);
  assert.deepEqual(r.systemOnly.map((x) => x.id), ['may']);
  assert.deepEqual(r.bankOnly.map((l) => l.ref), ['C']);
  assert.deepEqual(r.others.map((l) => l.ref), ['D']);
  assert.deepEqual(r.summary, { declared: 4, verifiedBefore: 1, arrived: 1, otherDate: 0, amountDiff: 1, missing: 1, undeclared: 1, complete: false });

  // Everything declared arrived: complete.
  const ok = reconcile(lines.slice(0, 1), [t('mar', '2026-03-05', 100)], period);
  assert.equal(ok.summary.complete, true);
});

// The same statement as Libra's .xls export (a RON account, a year with no transfer from a
// manager: the owner pays bills and fees, and exchanges euros from his EUR account).
const xlsFixture = () => JSON.parse(readFileSync(new URL('./fixtures/libra_ron_xls.json', import.meta.url), 'utf8')) as XlsValue[][];

test('Libra statement from the .xls export: header, movements, balances', () => {
  const s = parseLibra(linesFromRows(xlsFixture()));
  assert.equal(s.iban, 'RO00BREL0000000000000001');
  assert.equal(s.holder, 'TEST OWNER');
  assert.deepEqual([s.currency, s.from, s.to, s.opening, s.closing], ['RON', '2024-01-01', '2024-12-31', 2997.65, 5.08]);
  assert.equal(s.lines.length, 15);
  // Two movements on one day share one printed balance.
  assert.deepEqual(s.lines.filter((l) => l.date === '2024-06-06').map((l) => l.amount), [-920, -746.19]);
  const fx = s.lines.filter((l) => l.internal);
  assert.deepEqual(fx.map((l) => [l.date, l.amount]), [['2024-06-26', 4491.6], ['2024-11-19', 12800.08]]);
  const toItai = s.lines.find((l) => l.date === '2024-05-20')!;
  assert.equal(toItai.amount, -592);
  assert.match(toItai.details ?? '', /ctr\. 583/);
});

test('reconcile: a currency exchange is not a transfer, and a year without one is complete', () => {
  const s = parseLibra(linesFromRows(xlsFixture()));
  const r = reconcile(s.lines, [], s);
  assert.equal(r.bankOnly.length + r.others.length, 0);
  assert.deepEqual(r.summary, { declared: 0, verifiedBefore: 0, arrived: 0, otherDate: 0, amountDiff: 0, missing: 0, undeclared: 0, complete: true });
});

test('xls: a changed amount in the export reads nothing', () => {
  const rows = xlsFixture();
  const row = rows.find((r) => r.includes(592))!;
  row[row.indexOf(592)] = 529;
  assert.throws(() => parseLibra(linesFromRows(rows)), FormatError);
});

test('xls: a transfer whose details name the bank is still a movement, not the page footer', () => {
  const rows = xlsFixture();
  const row = rows.find((r) => r.includes(592))!;
  const i = row.findIndex((v) => typeof v === 'string' && /ctr\. 583/.test(v));
  row[i] = `${row[i]} Reprezentare in fata Libra Internet Bank S.A.`;
  const s = parseLibra(linesFromRows(rows));
  assert.equal(s.lines.length, 15);
  assert.match(s.lines.find((l) => l.date === '2024-05-20')!.description, /Libra Internet Bank/);
});
