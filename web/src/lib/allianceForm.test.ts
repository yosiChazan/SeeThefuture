import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { fillAccessXml, parseVisitor } from './allianceForm.ts';

test('a visitor from a message (decision 273)', () => {
  assert.deepEqual(parseVisitor('Dina Krukovich (passport number: MC 3416811)'), { name: 'Dina Krukovich', passport: 'MC 3416811' });
  assert.deepEqual(parseVisitor('John Smith, passport 123456789, +972 50 123 4567, john@x.com'),
    { name: 'John Smith', passport: '123456789', phone: '+972 50 123 4567', email: 'john@x.com' });
});

test('the form is filled in order; an empty value keeps its blank', () => {
  const xml = '<w:body><w:p><w:r><w:t>I (Owner), ____ passport №____; phone№____ Mail:____ being the owner of the apartment №____ give my consent to Mr./Mrs.____ passport №____; phone№____ Mail:____</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>Grant the access to the apartment keys for a period of ____</w:t></w:r></w:p><w:p><w:r><w:t>Date</w:t></w:r><w:r><w:t>:</w:t></w:r></w:p></w:body>';
  const out = fillAccessXml(xml, { owner: { name: 'Shmuel F', passport: 'P1', phone: '050', email: '' }, apartment: '1205',
    visitor: { name: 'Dina K', passport: 'MC 1' }, period: '10-12.12.2026', date: '10.12.2026' });
  assert.match(out, /I \(Owner\),  Shmuel F  passport № P1 ; phone№ 050  Mail:____ being the owner of the apartment № 1205 /);
  assert.match(out, /Mr\.\/Mrs\. Dina K  passport № MC 1 <\/w:t>/);   // no phone or mail for the visitor
  assert.doesNotMatch(out, /MC 1 [^<]*phone/);
  assert.match(out, /for a period of  10-12\.12\.2026 /);
  assert.match(out, /<w:t>: 10\.12\.2026<\/w:t>/);
});
