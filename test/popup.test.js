import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDate } from '../src/lib/format.js';
import { destinationLabel, saveChosenMessage, saveError, windowIdFrom } from '../src/lib/popup.js';

test('the popup lists the window named in its address, otherwise the current one', () => {
  assert.equal(windowIdFrom('?windowId=42'), 42);
  assert.equal(windowIdFrom('?windowId=1'), 1);
  for (const search of ['', '?windowId=', '?windowId=0', '?windowId=-3', '?windowId=1.5', '?windowId=abc']) {
    assert.equal(windowIdFrom(search), null, search);
  }
});

test('a collection is offered by its name, or when it was made, with its tab count', () => {
  const createdAt = Date.UTC(2024, 0, 2, 3, 4);
  assert.equal(destinationLabel({ name: 'Reading', createdAt, tabs: [{}] }), 'Reading (1 tab)');
  assert.equal(destinationLabel({ name: '', createdAt, tabs: [{}, {}] }), `${formatDate(createdAt)} (2 tabs)`);
});

test('the chosen tabs go into a new collection, or into the one picked', () => {
  const chosen = { windowId: 7, selected: new Set([3, 1]), destination: '', name: 'Research', closeTabs: false };
  assert.deepEqual(saveChosenMessage(chosen), {
    type: 'save-chosen',
    windowId: 7,
    tabIds: [3, 1],
    collectionId: null,
    name: 'Research',
    closeTabs: false,
  });
  assert.equal(saveChosenMessage({ ...chosen, destination: 'abc' }).collectionId, 'abc');
});

test('a save that fails says why, or that it could not save', () => {
  assert.equal(saveError({ ok: true, id: 'abc' }), '');
  assert.equal(saveError({ ok: false, error: 'Locked.' }), 'Locked.');
  assert.equal(saveError({ ok: false, id: null }), 'Could not save tabs.');
  assert.equal(saveError(undefined), 'Could not save tabs.');
});
