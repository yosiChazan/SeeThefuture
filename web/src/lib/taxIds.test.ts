import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { duplicateCountry, formRows, sortTaxIds, taxIdChanges } from './taxIds.ts';

test('tax numbers: the form starts with the saved numbers and a row for each country with an apartment', () => {
  assert.deepEqual(formRows([{ country_code: 'GR', tax_id: '123' }], ['RO', 'GR']), [
    { country: 'RO', value: '' }, { country: 'GR', value: '123' }]);
});

test('tax numbers: new and changed ones are saved, cleared ones deleted', () => {
  const saved = [{ country_code: 'RO' as const, tax_id: '111' }, { country_code: 'UA' as const, tax_id: '222' }, { country_code: 'GE' as const, tax_id: '333' }];
  assert.deepEqual(taxIdChanges(saved, [
    { country: 'RO', value: ' 111 ' }, { country: 'UA', value: '999' }, { country: 'GE', value: '  ' }, { country: 'GR', value: '444' }, { country: null, value: '5' },
  ]), { upsert: [{ country_code: 'UA', tax_id: '999' }, { country_code: 'GR', tax_id: '444' }], remove: ['GE'] });
});

test('tax numbers: two rows of one country are caught, and the card lists them in country order', () => {
  assert.equal(duplicateCountry([{ country: 'RO' }, { country: null }, { country: 'RO' }]), true);
  assert.equal(duplicateCountry([{ country: 'RO' }, { country: null }, { country: null }]), false);
  assert.deepEqual(sortTaxIds([{ country_code: 'GR', tax_id: '1' }, { country_code: 'UA', tax_id: '2' }]).map((t) => t.country_code), ['UA', 'GR']);
});
