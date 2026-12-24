import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importFormat, readImport } from '../src/lib/import-form.js';

test('a file named .json or typed as JSON is read as a JSON backup, anything else by its content', () => {
  assert.equal(importFormat({ name: 'Backup.JSON', type: '' }), 'json');
  assert.equal(importFormat({ name: 'backup', type: 'application/json' }), 'json');
  assert.equal(importFormat({ name: 'links.txt', type: 'text/plain' }), 'auto');
});

test('importing text adds its collections and counts their tabs', () => {
  const imported = readImport('https://a.test/ | A\nhttps://b.test/ | B\n\nhttps://c.test/ | C\n');
  assert.deepEqual(imported.collections.map((c) => c.tabs.map((t) => t.title)), [['A', 'B'], ['C']]);
  assert.deepEqual(imported.folders, []);
  assert.deepEqual(imported.counts, { tabs: 3, collections: 2, folders: 0 });
  assert.equal(imported.summary, 'Imported 3 tabs in 2 collections.');
});

test('importing a backup of folders alone adds the folders', () => {
  const backup = JSON.stringify({ v: 1, folders: [{ id: 'f1', name: 'Work', parentId: null, createdAt: 1, updatedAt: 1 }], collections: [] });
  const imported = readImport(backup, 'json');
  assert.deepEqual(imported.folders.map((f) => f.name), ['Work']);
  assert.deepEqual(imported.counts, { tabs: 0, collections: 0, folders: 1 });
  assert.equal(imported.summary, 'Imported 1 folder.');
});

test('importing a backup says how many tabs were left out', () => {
  const tabs = (...urls) => ({ v: 1, collections: [{ name: 'Mixed', tabs: urls.map((url) => ({ url })) }] });
  const summary = (backup) => readImport(JSON.stringify(backup), 'json').summary;
  assert.equal(summary(tabs('file:///docs/a.pdf', 'javascript:alert(1)')), 'Imported 1 tab in 1 collection. Left out 1 unsupported tab.');
  assert.equal(summary(tabs('https://a.test/', 'data:text/html,hi', 'blob:https://a.test/1')), 'Imported 1 tab in 1 collection. Left out 2 unsupported tabs.');
  assert.deepEqual(readImport(JSON.stringify(tabs('data:text/html,hi')), 'json'), { error: 'No tabs imported. Left out 1 unsupported tab.' });
});

test('an import that adds nothing says why', () => {
  assert.deepEqual(readImport('# Notes\njavascript:alert(1) | XSS\n'), { error: 'No valid links found to import.' });
  assert.deepEqual(readImport('{"v": 99, "collections": []}'), { error: 'This backup was created by a newer version of TabStore.' });
  assert.deepEqual(readImport('https://a.test/ | A', 'json'), { error: 'Invalid JSON backup.' });
});
