import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { matchClient, nameFromFile, parseAnswer, TAX_FILE, taxIdWarning, validAfm } from './taxFromDocs.ts';

test('tax documents are found by their file name', () => {
  assert.ok(TAX_FILE.test('DANI LEVIN TAX.pdf'));
  assert.ok(TAX_FILE.test('Levin_Tax Declaration FY2023.pdf'));
  assert.ok(TAX_FILE.test('nif-cohen.jpg'));
  assert.ok(!TAX_FILE.test('contract taxi.pdf'));
  assert.ok(!TAX_FILE.test('Syntax notes.pdf'));
});

test('the person\'s name is what is left of the file name', () => {
  assert.equal(nameFromFile('DANI LEVIN INCOME TAX NOTE.pdf'), 'DANI LEVIN');
  assert.equal(nameFromFile('Levin Dani_Tax Declaration FY2023.pdf'), 'Levin Dani');
});

test('a file is matched to one client, by close spelling, or not at all', () => {
  const clients = [
    { id: 'a', names: ['דני לוין', 'Dani Levin'], countries: ['GR' as const] },
    { id: 'b', names: ['Rina Levin'], countries: ['RO' as const] },
    { id: 'c', names: ['Moshe Kahan'], countries: ['GR' as const] },
  ];
  assert.equal(matchClient(['DANY LEVINE'], 'GR', clients).id, 'a');
  assert.equal(matchClient(['LEVIN'], 'UA', clients).id, null);   // two clients named Levin, neither in Ukraine
  assert.equal(matchClient(['LEVIN'], 'RO', clients).id, 'b');    // the one with an apartment in Romania
  assert.equal(matchClient(['Yossi Avraham'], 'GR', clients).id, null);
});

test('the Greek AFM check digit', () => {
  assert.equal(validAfm('090000045'), true);
  assert.equal(validAfm('090000046'), false);
  assert.equal(taxIdWarning('GR', '090 000 045'), null);
  assert.notEqual(taxIdWarning('UA', '12345'), null);
});

test('the AI answer is read from its JSON, wrapped or not', () => {
  assert.deepEqual(parseAnswer('```json\n{"tax_id": "090 000 045", "country": "GR", "holder": "DANI LEVIN"}\n```'), { tax_id: '090000045', country: 'GR', holder: 'DANI LEVIN' });
  assert.deepEqual(parseAnswer('{"tax_id": null, "country": null, "holder": null}'), { tax_id: null, country: null, holder: null });
  assert.equal(parseAnswer('לא נמצא מספר'), null);
});
