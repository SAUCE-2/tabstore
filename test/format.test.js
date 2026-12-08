import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectionLabel, failure, formatDate, info, plural } from '../src/lib/format.js';

test('plural counts one thing in the singular and any other number in the plural', () => {
  assert.equal(plural(0, 'tab'), '0 tabs');
  assert.equal(plural(1, 'tab'), '1 tab');
  assert.equal(plural(2, 'sync conflict'), '2 sync conflicts');
});

test('formatDate shows the day and the minute, not the second', () => {
  const text = formatDate(Date.UTC(2023, 10, 14, 12, 34, 56));
  assert.match(text, /2023/);
  assert.doesNotMatch(text, /56/);
});

test('a collection is labelled by its name, or by when it was made when it has none', () => {
  const createdAt = Date.UTC(2024, 0, 2, 3, 4);
  assert.equal(collectionLabel({ name: 'Reading', createdAt }), 'Reading');
  assert.equal(collectionLabel({ name: '', createdAt }), formatDate(createdAt));
});

test('a status line is either information or a failure', () => {
  assert.deepEqual(info('Saved.'), { text: 'Saved.', isError: false });
  assert.deepEqual(failure('Forbidden'), { text: 'Forbidden', isError: true });
});
