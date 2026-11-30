import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { buildingsIn, clientsIn, decide, folderList } from './folderMatch.ts';

// Made-up names; the shapes are those of the Greek Drive (decision 217).
const clients = [
  { id: 'c1', names: ["דנה ג'ייקוב", ''] }, { id: 'c2', names: ['הלל מטלין', 'HILLEL MATLIN'] },
  { id: 'c3', names: ['שמשון סגל', ''] }, { id: 'c4', names: ['אורי כהן', ''] }, { id: 'c5', names: ['רינה כהן', ''] },
];
const properties = [
  { id: 'p1', building: 'Boda', unit: '1A', owners: ['c1'] }, { id: 'p2', building: 'Boda', unit: '2A', owners: ['c3'] },
  { id: 'p3', building: 'Akadimos', unit: '2', owners: ['c2'] }, { id: 'p4', building: 'Soneriou', unit: 'A', owners: ['c4'] },
  { id: 'p5', building: 'Boda', unit: '3A', owners: ['c1'] },
];

test('names in folders: full, without the apostrophe, family name alone', () => {
  assert.deepEqual(clientsIn('לקוח דנה גייקוב', clients), [{ id: 'c1', full: true }]);
  assert.deepEqual(clientsIn('שני דירות שמשי סגל', clients), [{ id: 'c3', full: false }]);
  assert.equal(clientsIn('דירה כהן', clients).length, 2);   // two Cohens: ask
});

test('buildings: the same word or the same first five letters', () => {
  assert.deepEqual(buildingsIn('בנין BODA', ['Boda', 'Akadimos']), ['Boda']);
  assert.deepEqual(buildingsIn('מנחם SONERIU 2', ['Soneriou']), ['Soneriou']);
  assert.deepEqual(buildingsIn('AKADIMOS BUILDING', ['Boda', 'Akadimos']), ['Akadimos']);
});

test('a folder takes the nearest answer along its path', () => {
  assert.deepEqual(decide(['נכסים שנרכשו', 'AKADIMOS BUILDING', 'לקוח הלל מטלין', 'ארנונה'], clients, properties).target, { kind: 'property', id: 'p3' });
  // A client with two apartments in the building: their card, with both offered.
  const d = decide(['בנין BODA', 'דירה גייקוב'], clients, properties);
  assert.deepEqual(d.target, { kind: 'party', id: 'c1' });
  assert.deepEqual(d.options.map((o) => o.id).sort(), ['c1', 'p1', 'p5']);
  // The building alone: ask, offering its apartments.
  const b = decide(['בנין BODA', 'תמונות בניין'], clients, properties);
  assert.equal(b.target, null);
  assert.equal(b.options.length, 3);
  // The apartment named: that apartment.
  assert.deepEqual(decide(['בנין BODA', 'דירה 2A'], clients, properties).target, { kind: 'property', id: 'p2' });
  assert.equal(decide(['מיסים', '2019'], clients, properties).target, null);
});

test('folders with their counts', () => {
  const f = folderList(['a/b/x.pdf', 'a/b/y.pdf', 'a/z.pdf']);
  assert.deepEqual(f.map((n) => [n.path, n.own, n.total]), [['a', 1, 3], ['a/b', 2, 2]]);
});

test('the inbox id, and paths under a folder given to a card', async () => {
  const { inboxId, pathUnder } = await import('./folderMatch.ts');
  assert.equal(inboxId('GR'), '00000000-0000-4000-8000-000000004752');
  assert.equal(pathUnder('נכסים/AKADIMOS/לקוח X/ארנונה/a.pdf', 'נכסים/AKADIMOS/לקוח X'), 'לקוח X/ארנונה/a.pdf');
  assert.equal(pathUnder('a.pdf', 'x'), 'a.pdf');
});
