import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { checkDigit, mrzName, parseMrz } from './mrz.ts';

const L1 = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<';
const L2 = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';

test('check digits (ICAO 9303 sample)', () => {
  assert.equal(checkDigit('L898902C3'), '6');
  assert.equal(checkDigit('740812'), '2');
});

test('the MRZ among the noise of a whole page', () => {
  const m = parseMrz(`REPUBLIC OF UTOPIA\nPASSPORT  Surname ERIKSSON\nrandom 12.08.1974 noise\n${L1}\n${L2}\n`);
  assert.deepEqual(m, { surname: 'ERIKSSON', given: 'ANNA MARIA', passport: 'L898902C3', nationality: 'UTO', birth: '740812', expiry: '120415', checked: true });
  assert.equal(mrzName(m!), 'Anna Maria Eriksson');
});

test('OCR confusions are repaired by the check digits', () => {
  // O for 0 in the number and in a date, 5 for S in the name, spaces inside the lines.
  const m = parseMrz('P<UTOERIK5SON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL8989O2C36UTO74O8122F1204159ZE184226B<<<<<10');
  assert.equal(m?.passport, 'L898902C3');
  assert.equal(m?.surname, 'ERIKSSON');
  assert.equal(m?.checked, true);
  const s = parseMrz('P < UTO ERIKSSON << ANNA < MARIA <<<<<<<<<\nL898902C3 6 UTO 7408122 F 1204159 ZE184226B<<<<<10');
  assert.equal(s?.passport, 'L898902C3');
});

test('a number the check digit does not confirm is still returned, marked unchecked', () => {
  const m = parseMrz(`${L1}\nL898902C35UTO7408122F1204159ZE184226B<<<<<10`);
  assert.equal(m?.checked, false);
});

test('no MRZ, no result', () => {
  assert.equal(parseMrz('Dina Krukovich (passport number: MC 3416811)'), null);
});

test('a stray character before line 2 (a phone photo)', () => {
  // Whole line: the last digit confirms the shift.
  const m = parseMrz('4P<ISRFRANKEL<<SHMUEL<<<<<<C<LLL<<<CLL\n435801147<7ISR8503127M3106154<<<<<<<<<<<<<<H2');
  assert.deepEqual([m?.passport, m && mrzName(m), m?.checked], ['35801147', 'Shmuel Frankel', true]);
  // Fillers lost at the end: read, but not confirmed.
  const s = parseMrz('P<ISRFRANKEL<<SHMUEL<<<<<<<<\n3 35801147<7ISRB503127M3106154<<<<<<<<<<<<<2');
  assert.deepEqual([s?.passport, s && mrzName(s), s?.checked], ['35801147', 'Shmuel Frankel', false]);
});

test('a misread P is forgiven when line 2 passes its check digits', () => {
  const m = parseMrz('1 D<ISRMENDELZON<<SHLOMO<ZALMAN<<<\nAZ97031081ISR8503127M3106154<<<<<<< 4');
  assert.deepEqual([m?.passport, m && mrzName(m), m?.checked], ['AZ9703108', 'Shlomo Zalman Mendelzon', true]);
});

test('a character the OCR doubled is left out', () => {
  const m = parseMrz('P<ISRMENDELZON<<SHLOMO<ZALMAN<<<<<<<<<<<<<<<\nAZ97031081ISR8503127M31606154<<<<<<<<<<<<<<04');
  assert.deepEqual([m?.passport, m?.expiry, m?.checked], ['AZ9703108', '310615', true]);
});
