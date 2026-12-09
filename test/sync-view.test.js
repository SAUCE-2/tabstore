import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conflictSides, syncBanner } from '../src/lib/sync-view.js';

test('the banner shows paused conflicts first, then the last sync error', () => {
  const idle = { state: 'idle', error: null };
  assert.equal(syncBanner([], idle), null);
  assert.equal(syncBanner([], { state: 'error', error: '' }), null);
  assert.equal(syncBanner([], { state: 'syncing', error: 'Old' }), null);
  assert.deepEqual(syncBanner([], { state: 'error', error: 'The bucket doesn’t exist' }), { kind: 'error', text: 'Sync error: The bucket doesn’t exist' });
  assert.deepEqual(syncBanner([{ key: 'list:a' }], { state: 'error', error: 'x' }), { kind: 'conflicts', text: '1 collection paused with a sync conflict.' });
  assert.equal(syncBanner([{ key: 'folder:a' }, { key: 'folder:b' }], idle).text, '2 folders paused with a sync conflict.');
  assert.equal(syncBanner([{ key: 'list:a' }, { key: 'list:b' }, { key: 'folder:c' }], idle).text, '2 collections and 1 folder paused with a sync conflict.');
  assert.equal(syncBanner([{ key: 'settings' }], idle).text, 'Settings paused with a sync conflict.');
  assert.equal(syncBanner([{ key: 'list:a' }, { key: 'settings' }], idle).text, '1 collection and settings paused with a sync conflict.');
  assert.equal(syncBanner([{ key: 'list:a' }, { key: 'folder:b' }, { key: 'settings' }], idle).text, '1 collection, 1 folder and settings paused with a sync conflict.');
});

test('a paused folder shows its name and where it is on both sides', () => {
  const folders = [
    { id: 'p', name: 'Work', parentId: null },
    { id: 'q', name: 'Projects', parentId: 'p' },
  ];
  const sides = conflictSides({ key: 'folder:f', local: { id: 'f', name: 'Notes A', parentId: 'q' }, remote: { id: 'f', name: '', parentId: 'gone' } }, folders);
  assert.deepEqual(sides, {
    local: { title: 'Notes A · Folder', location: 'Work / Projects', tabs: null },
    remote: { title: 'Deleted · Folder', location: 'Top level', tabs: null },
  });
});

test('a paused collection shows its tabs, and where it is only when the copies are in different folders', () => {
  const folders = [{ id: 'p', name: 'Work', parentId: null }];
  const tabs = [{ id: 't1', url: 'https://example.com/', title: 'Example' }];
  const here = { id: 'c', name: 'Reading', folderId: 'p', tabs };
  const there = { id: 'c', name: '', createdAt: Date.UTC(2026, 0, 2, 3, 4), tabs: [...tabs, ...tabs] };
  const moved = conflictSides({ key: 'list:c', local: here, remote: there }, folders);
  assert.deepEqual(moved.local, { title: 'Reading · 1 tab', location: 'Work', tabs });
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(there.createdAt);
  assert.deepEqual(moved.remote, { title: `${date} · 2 tabs`, location: 'Top level', tabs: there.tabs });

  const together = conflictSides({ key: 'list:c', local: here, remote: { ...there, folderId: 'p' } }, folders);
  assert.equal(together.local.location, null);
  assert.equal(together.remote.location, null);
  const bothTopLevel = conflictSides({ key: 'list:c', local: { ...here, folderId: null }, remote: there }, folders);
  assert.equal(bothTopLevel.local.location, null);
  assert.equal(bothTopLevel.remote.location, null);
  // Whatever else another writer left in the bucket still shows.
  assert.deepEqual(conflictSides({ key: 'list:c', local: here, remote: 'damaged' }, folders).remote, { title: 'Deleted · 0 tabs', location: 'Top level', tabs: [] });
});

test('a paused settings conflict shows only the options that differ on each side', () => {
  const sides = conflictSides(
    {
      key: 'settings',
      local: { keepAfterRestore: true, toolbarAction: 'popup', excludedSites: ['a.test', 'b.test'] },
      remote: { keepAfterRestore: false, toolbarAction: 'smart', excludedSites: [], copyFormat: 'markdown' },
    },
    [],
  );
  assert.deepEqual(sides, {
    local: {
      title: 'Settings',
      location: null,
      tabs: null,
      details: [
        { label: 'Toolbar button', value: 'Choose tabs and collection in a popup' },
        { label: 'Keep collections after restoring', value: 'On' },
        { label: 'Copy format', value: 'URL | Title' },
        { label: 'Sites never saved', value: 'a.test, b.test' },
      ],
    },
    remote: {
      title: 'Settings',
      location: null,
      tabs: null,
      details: [
        { label: 'Toolbar button', value: 'Save selected tabs, or all tabs in this window' },
        { label: 'Keep collections after restoring', value: 'Off' },
        { label: 'Copy format', value: 'Markdown' },
        { label: 'Sites never saved', value: 'None' },
      ],
    },
  });
  // Damaged or partial payloads still normalise without throwing.
  assert.deepEqual(conflictSides({ key: 'settings', local: { useActionPopup: true }, remote: 'damaged' }, []).local.details, [
    { label: 'Toolbar button', value: 'Choose tabs and collection in a popup' },
  ]);
});
