import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mentions, searchWords } from './items.ts';

test('a Hebrew item name finds it in every language', () => {
  const s = searchWords('מזרן');
  assert.equal(s.item, 'מזרן');
  for (const d of ['Матрас ортопедический', 'saltea noua', 'New mattress', 'מזרן לחדר שינה', 'Матрац']) assert.ok(mentions(d, s.words), d);
  assert.ok(!mentions('Сантехник, замена смесителя', s.words));
});

test('the item is found from a word in another language, and from a plural', () => {
  assert.equal(searchWords('матрас').item, 'מזרן');
  assert.equal(searchWords('מזרנים').item, 'מזרן');
  assert.equal(searchWords('boiler').item, 'דוד מים');
  assert.equal(searchWords('бойлер').item, 'דוד מים');
});

test('a word that is no known item is searched as written', () => {
  assert.deepEqual(searchWords('ремонт'), { item: null, words: ['ремонт'] });
  assert.deepEqual(searchWords(' '), { item: null, words: [] });
});
