import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askWhich, chooseApartment, chooseClient, history, idsOf, isHistory, payload, splitCode, type Apartment } from './logic.ts';

const apt = (i: number, city = 'בוקרשט', code: string | null = null): Apartment => ({
  property_id: `p${i}`, short_code: code, label: `Calea Victoriei ${i}, דירה ${i} · ${city}`, city, party_id: 'c1', party_name: 'אהרון לוי', country_code: 'RO',
});

test('an apartment code is the first word: letters, then digits', () => {
  assert.deepEqual(splitCode('B17 נשבר הדוד'), { code: 'B17', rest: 'נשבר הדוד' });
  assert.deepEqual(splitCode('b17: נשבר'), { code: 'B17', rest: 'נשבר' });
  assert.deepEqual(splitCode('B17'), { code: 'B17', rest: '' });
  assert.equal(splitCode('B17X נשבר'), null);
  assert.equal(splitCode('נשבר הדוד ב-B17'), null);
  assert.equal(splitCode('2024 היה טוב'), null);
});

test('history is asked by the word alone', () => {
  assert.ok(isHistory('היסטוריה'));
  assert.ok(isHistory(' היסטוריה? '));
  assert.ok(!isHistory('היסטוריה של לוי'));
});

test('the first question: same as before only when there was one, my apartments only for a manager', () => {
  assert.deepEqual(idsOf(askWhich(null, false)), ['search', 'cancel']);
  assert.deepEqual(idsOf(askWhich(apt(1), true)), ['same', 'mine', 'search']);
});

test('up to 10 apartments are one list; more go by city first; one city: 9 and a search', () => {
  const few = chooseApartment([apt(1), apt(2)], 'x', { party_id: 'c1' });
  assert.deepEqual(idsOf(few), ['p:p1', 'p:p2', 'g:c1']);
  const many = [...Array(8)].map((_, i) => apt(i, 'בוקרשט')).concat([...Array(5)].map((_, i) => apt(20 + i, 'קונסטנצה')));
  assert.deepEqual(idsOf(chooseApartment(many, 'x')), ['city:בוקרשט', 'city:קונסטנצה']);
  const oneCity = [...Array(15)].map((_, i) => apt(i));
  const ids = idsOf(chooseApartment(oneCity, 'x', { party_id: 'c1' }));
  assert.equal(ids.length, 10);
  assert.deepEqual(ids.slice(-2), ['g:c1', 'search']);
});

test('clients: none, too many, or a list', () => {
  assert.equal(chooseClient([], 'לוי').kind, 'text');
  assert.equal(chooseClient([...Array(11)].map((_, i) => ({ party_id: `c${i}`, name: 'לוי', apartments: 1 })), 'לוי').kind, 'text');
  assert.deepEqual(idsOf(chooseClient([{ party_id: 'c1', name: 'אהרון לוי', apartments: 2 }], 'לוי')), ['c:c1']);
});

test('WhatsApp limits: titles are cut to 20 and 24 characters', () => {
  const long = { ...apt(1), short_code: null, label: 'שם ארוך מאוד של בניין שלא נגמר לעולם, דירה 1 · בוקרשט' };
  const p = payload('972500000001', chooseApartment([long], 'x')) as any;
  assert.ok(p.interactive.action.sections[0].rows[0].title.length <= 24);
  const b = payload('972500000001', askWhich(apt(1), true)) as any;
  assert.ok(b.interactive.action.buttons.every((x: any) => x.reply.title.length <= 20));
});

test('history sends the lines as written, by apartment, oldest first', () => {
  const o = history('אהרון לוי', 30, [
    { created_at: '2026-12-27T07:12:00Z', author_name: 'מיכאל', body: 'נשבר הדוד', media_kind: null, property_id: 'p1', short_code: 'B17', label: 'Calea Victoriei 12, דירה 4' },
    { created_at: '2026-12-03T16:47:00Z', author_name: 'רון', body: 'השוכר רוצה להאריך', media_kind: null, property_id: 'p1', short_code: 'B17', label: 'Calea Victoriei 12, דירה 4' },
    { created_at: '2026-12-20T14:30:00Z', author_name: 'דנה', body: null, media_kind: 'image', property_id: null },
  ], 'https://x/team-log');
  assert.equal(o.kind, 'text');
  const t = (o as any).text as string;
  assert.ok(t.indexOf('3.12 רון') < t.indexOf('27.12 מיכאל'));
  assert.ok(t.includes('*כללי*') && t.includes('20.12 דנה: [תמונה]'));
  assert.ok(t.startsWith('אהרון לוי · חודש אחרון · 3 הודעות'));
});
