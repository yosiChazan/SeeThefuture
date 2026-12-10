import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { findIdNumbers, findPassportNumbers, mrzCheckDigit, validIsraeliId } from './idnumber.ts';

// Made-up numbers that pass the check digit; none is a real person's.
test('Israeli ID check digit', () => {
  assert.ok(validIsraeliId('123456782'));
  assert.ok(validIsraeliId('000000018'));
  assert.ok(validIsraeliId('18'.padStart(9, '0')));
  assert.ok(!validIsraeliId('123456789'));
  assert.ok(!validIsraeliId('000000000'));
  assert.ok(!validIsraeliId('12345678901'));
});

test('ID card text: the labelled number, split or whole', () => {
  const card = 'מדינת ישראל\nתעודת זהות\nמס\' זהות 1 2345678 2\nשם משפחה ישראלי\nתאריך 12.03.1980';
  assert.deepEqual(findIdNumbers(card).map((c) => [c.id, c.how]), [['123456782', 'label']]);
  const invalid = 'מס\' זהות 123456789';
  assert.deepEqual(findIdNumbers(invalid), []);
});

test('passport MRZ: the personal number, not the passport number', () => {
  // Passport number 123456782 passes the check digit too: it must not be taken as the ID.
  const mrz = [
    'P<ISRISRAELI<<YOSEF<<<<<<<<<<<<<<<<<<<<<<<<<',
    '1234567820ISR8003125M3001017000000018<<<<<06',
  ].join('\n');
  const found = findIdNumbers(mrz);
  assert.equal(found[0].id, '000000018');
  assert.equal(found[0].how, 'mrz');
});

test('OCR noise in the MRZ: O for 0, spaces', () => {
  const mrz = 'P<ISRISRAELI<<YOSEF\n1234567820 ISR8003125M300101 7OOOOOOO18<<<<<06';
  assert.equal(findIdNumbers(mrz)[0]?.id, '000000018');
});

test('bare nine digits rank below labelled ones', () => {
  const text = 'Ref 123456782\nIdentity No. 000000026';
  assert.deepEqual(findIdNumbers(text).map((c) => c.id), ['000000026', '123456782']);
});

// ICAO 9303's own specimen passport (Anna Maria Eriksson, Utopia): number L898902C3, check digit 6.
const SPECIMEN = [
  'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<',
  'L898902C36UTO7408122F1204159ZE184226B<<<<<10',
].join('\n');

test('MRZ check digit (ICAO 9303 specimen)', () => {
  assert.equal(mrzCheckDigit('L898902C3'), 6);
  assert.equal(mrzCheckDigit('740812'), 2);
  assert.equal(mrzCheckDigit('120415'), 9);
});

test('passport number from the MRZ, checked', () => {
  assert.deepEqual(findPassportNumbers(SPECIMEN)[0], { passport: 'L898902C3', how: 'mrz', score: 100 });
  // An Israeli passport: eight digits, padded with <; the ID number in the personal field is not it.
  const il = 'P<ISRISRAELI<<YOSEF<<<<<<<<<<<<<<<<<<<<<<<<<\n31195855<1ISR8003125M3001017000000018<<<<<06';
  assert.equal(mrzCheckDigit('31195855<'), 1);
  assert.deepEqual(findPassportNumbers(il).map((c) => [c.passport, c.how]), [['31195855', 'mrz']]);
});

test('passport MRZ with OCR noise: O for 0, a space', () => {
  const noisy = 'P<ISRISRAELI<<YOSEF\n3119585 5<1ISR8OO3125M3001017000000018<<<<<06';
  assert.equal(findPassportNumbers(noisy)[0]?.passport, '31195855');
  // A misread digit fails the check: still offered, but below a labelled number.
  const bad = '31195856<1ISR8003125M3001017000000018<<<<<06\nPassport No. 31195855';
  assert.deepEqual(findPassportNumbers(bad).map((c) => c.passport), ['31195855', '31195856']);
});

test('passport number next to a label', () => {
  assert.equal(findPassportNumbers('Dina Krukovich (passport number: MC 3416811)')[0]?.passport, 'MC3416811');
  assert.equal(findPassportNumbers("מס' דרכון 31195855")[0]?.passport, '31195855');
  assert.equal(findPassportNumbers('Passport No. L898902C3')[0]?.passport, 'L898902C3');
  assert.deepEqual(findPassportNumbers('Identity No. 000000026'), []);
});

test('passport MRZ as tesseract read a photo of the specimen: UT0 for UTO', () => {
  const read = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UT07408122F12041597E184226B<<<<<10\nPassport No. L898902C3';
  assert.deepEqual(findPassportNumbers(read)[0], { passport: 'L898902C3', how: 'mrz', score: 140 });
});
