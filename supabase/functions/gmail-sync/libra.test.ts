import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromPayers, parseAmount, parseLibraCredit } from './libra.ts';

// The layout of a real notice; every name, account and reference is made up.
const html = `<table><tr><td><b>In atentia:</b>POPESCU ION Stimate client, Aveti o <b>incasare noua</b> in contul dumneavoastra deschis la
 Libra Internet Bank, in valoare de 2215.36 RON, primita in data de 04/12/2026. <b>Descriere Incasare:</b><b> Transfer Referinta:FT26338AB1C2</b>
 Detalii:Tranzactie Platitor: EDEN INVESTMENTS IMPEX SRL RO00RZBR0000000000000000 Detalii: chirie Exemplu 1 - ap.7 ctr. 624 dec.2026
 Pentru detalii va rugam sa accesati serviciul de Internet Banking.&nbsp;Va multumim!</td></tr></table>`;

test('a Libra credit notice is read', () => {
  assert.deepEqual(parseLibraCredit(html), {
    holder: 'POPESCU ION', amount: 2215.36, currency: 'RON', receivedOn: '2026-12-04',
    payer: 'EDEN INVESTMENTS IMPEX SRL', details: 'chirie Exemplu 1 - ap.7 ctr. 624 dec.2026', reference: 'FT26338AB1C2',
  });
});

test('the payer decides whether it is the manager', () => {
  const c = parseLibraCredit(html)!;
  assert.equal(fromPayers(c, ['EDEN INVESTMENTS', 'LIAD']), true);
  assert.equal(fromPayers({ ...c, payer: 'IONESCU MARIA' }, ['EDEN INVESTMENTS', 'LIAD']), false);
});

test('other mails are not credits', () => {
  assert.equal(parseLibraCredit('Te anuntam ca ordinul de plata a fost procesat cu succes.'), null);
});

test('amounts in either notation', () => {
  assert.equal(parseAmount('4547.16'), 4547.16);
  assert.equal(parseAmount('4,547.16'), 4547.16);
  assert.equal(parseAmount('4.547,16'), 4547.16);
  assert.equal(parseAmount('12.00'), 12);
});
