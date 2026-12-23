import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteTabs, moveTabs, tabKey } from '../src/lib/collections.js';
import {
  DELETED,
  canonicalJson,
  copyRecord,
  decodeRecord,
  encodeRecord,
  folderPrefix,
  hasUnsyncedChange,
  isSynced,
  localHashes,
  localKey,
  plan,
  recordHash,
  recordKind,
  remoteEtags,
  remoteKey,
  resolution,
  resolve,
} from '../src/lib/sync-plan.js';

// Predictable ids: n1, n2, ...
const ids = () => {
  let n = 0;
  return () => `n${++n}`;
};

test('folderPrefix normalises slashes and empty values', () => {
  assert.equal(folderPrefix(''), '');
  assert.equal(folderPrefix('   '), '');
  assert.equal(folderPrefix(), '');
  assert.equal(folderPrefix('tabstore'), 'tabstore/');
  assert.equal(folderPrefix('/tabstore/'), 'tabstore/');
  assert.equal(folderPrefix('a/b/'), 'a/b/');
  assert.equal(folderPrefix('./tabstore/'), 'tabstore/');
  assert.equal(folderPrefix('a/./b/../c'), 'a/c/');
  assert.equal(folderPrefix('a//b/'), 'a//b/');
  assert.equal(folderPrefix('../..'), '');
});

test('remoteKey and localKey round-trip synced keys and ignore unrelated objects', () => {
  assert.equal(isSynced('list:abc'), true);
  assert.equal(isSynced('folder:abc'), true);
  assert.equal(isSynced('settings'), true);
  assert.equal(isSynced('syncConfig'), false);

  assert.equal(recordKind('list:abc'), 'collection');
  assert.equal(recordKind('folder:abc'), 'folder');
  assert.equal(recordKind('settings'), 'settings');
  assert.equal(recordKind('syncConfig'), undefined);

  assert.equal(remoteKey('list:abc'), 'collections/abc.json');
  assert.equal(remoteKey('list:abc', 'tabstore'), 'tabstore/collections/abc.json');
  assert.equal(localKey('collections/abc.json'), 'list:abc');
  assert.equal(localKey('tabstore/collections/abc.json', '/tabstore/'), 'list:abc');

  assert.equal(remoteKey('folder:abc'), 'folders/abc.json');
  assert.equal(remoteKey('folder:abc', 'tabstore'), 'tabstore/folders/abc.json');
  assert.equal(localKey('folders/abc.json'), 'folder:abc');
  assert.equal(localKey('tabstore/folders/abc.json', '/tabstore/'), 'folder:abc');

  assert.equal(remoteKey('settings'), 'settings.json');
  assert.equal(remoteKey('settings', 'tabstore'), 'tabstore/settings.json');
  assert.equal(localKey('settings.json'), 'settings');
  assert.equal(localKey('tabstore/settings.json', '/tabstore/'), 'settings');

  assert.equal(localKey('other/abc.json'), null);
  assert.equal(localKey('collections/sub/abc.json'), null);
  assert.equal(localKey('collections/abc.txt'), null);
  assert.equal(localKey('collections/.json'), null);
  assert.equal(localKey('collections/abc.json', 'tabstore'), null);
  assert.equal(localKey('folders/sub/abc.json'), null);
  assert.equal(localKey('folders/abc.txt'), null);
  assert.equal(localKey('folders/.json'), null);
  assert.equal(localKey('folders/abc.json', 'tabstore'), null);
  assert.equal(localKey('settings/abc.json'), null);
  assert.equal(localKey('settings.txt'), null);
  assert.equal(localKey('settings.json', 'tabstore'), null);
});

test('copyRecord copies collections, with new tab ids, and folders under a new key of the same kind', () => {
  const tabs = [{ id: 't1', url: 'https://a.test/', title: 'A' }, { id: 't2', url: 'https://b.test/', title: 'B' }];
  const collection = { id: 'c1', name: 'Reading', folderId: 'f1', createdAt: 1, updatedAt: 2, locked: true, tabs };
  assert.deepEqual(copyRecord('list:c1', collection, { now: 10, id: ids() }), {
    key: 'list:n1',
    record: { ...collection, id: 'n1', name: 'Reading (copy)', updatedAt: 10, tabs: [{ ...tabs[0], id: 'n2' }, { ...tabs[1], id: 'n3' }] },
  });
  assert.equal(copyRecord('list:c1', { ...collection, name: '' }).record.name, 'Conflict copy');

  const folder = { id: 'f1', name: 'Work', parentId: 'p1', createdAt: 1, updatedAt: 2 };
  assert.deepEqual(copyRecord('folder:f1', folder, { now: 20, id: ids() }), {
    key: 'folder:n1',
    record: { id: 'n1', name: 'Work (copy)', parentId: 'p1', createdAt: 1, updatedAt: 20 },
  });
  assert.equal(copyRecord('folder:f1', { ...folder, name: '' }).record.name, 'Conflict copy');

  assert.throws(() => copyRecord('syncConfig', {}), /Unknown synced key/);
  assert.throws(() => copyRecord('settings', {}), /Cannot copy synced key/);
});

test('canonicalJson produces identical output regardless of key order', () => {
  const a = { b: 1, a: [2, { d: 4, c: 3, skip: undefined }] };
  const b = { a: [2, { c: 3, d: 4 }], b: 1 };
  assert.equal(canonicalJson(a), canonicalJson(b));
});

test('encodeRecord and decodeRecord handle records, tombstones and newer versions', () => {
  const record = { id: '1', name: 'Work', tabs: [] };
  assert.deepEqual(decodeRecord(encodeRecord(record)), record);
  assert.equal(decodeRecord(encodeRecord(null)), null);
  assert.throws(() => decodeRecord(JSON.stringify({ v: 2, data: {} })), /newer version/);
  assert.throws(() => decodeRecord('null'), /newer version/);
});

test('plan handles new, unchanged, changed, deleted, missing-remote and paused records', () => {
  const steps = plan({
    local: new Map([
      ['list:new-local', 'h1'],
      ['list:same', 'h2'],
      ['list:edited-local', 'h3-new'],
      ['list:edited-remote', 'h4'],
      ['list:both-edited', 'h5-local'],
      ['list:remote-wiped', 'h6'],
      ['list:paused', 'h7-local'],
    ]),
    remote: new Map([
      ['list:new-remote', 'e-new'],
      ['list:same', 'e2'],
      ['list:edited-local', 'e3'],
      ['list:edited-remote', 'e4-new'],
      ['list:both-edited', 'e5-new'],
      ['list:deleted-local', 'e8'],
      ['list:paused', 'e7-new'],
    ]),
    state: {
      'list:same': { etag: 'e2', hash: 'h2' },
      'list:edited-local': { etag: 'e3', hash: 'h3' },
      'list:edited-remote': { etag: 'e4', hash: 'h4' },
      'list:both-edited': { etag: 'e5', hash: 'h5' },
      'list:remote-wiped': { etag: 'e6', hash: 'h6' },
      'list:deleted-local': { etag: 'e8', hash: 'h8' },
      'list:gone-both': { etag: 'e9', hash: 'h9' },
      'list:paused': { etag: 'e7', hash: 'h7' },
    },
    paused: new Set(['list:paused']),
  });

  const byKey = Object.fromEntries(steps.map((s) => [s.key, s]));
  assert.deepEqual(byKey['list:new-local'], { key: 'list:new-local', action: 'upload', etag: null });
  assert.deepEqual(byKey['list:new-remote'], { key: 'list:new-remote', action: 'fetch', etag: 'e-new' });
  assert.equal(byKey['list:same'], undefined);
  assert.deepEqual(byKey['list:edited-local'], { key: 'list:edited-local', action: 'upload', etag: 'e3' });
  assert.deepEqual(byKey['list:edited-remote'], { key: 'list:edited-remote', action: 'fetch', etag: 'e4-new' });
  assert.deepEqual(byKey['list:both-edited'], { key: 'list:both-edited', action: 'fetch', etag: 'e5-new' });
  assert.deepEqual(byKey['list:remote-wiped'], { key: 'list:remote-wiped', action: 'upload', etag: null });
  assert.deepEqual(byKey['list:deleted-local'], { key: 'list:deleted-local', action: 'delete', etag: 'e8' });
  assert.deepEqual(byKey['list:gone-both'], { key: 'list:gone-both', action: 'forget' });
  assert.equal(byKey['list:paused'], undefined);
});

test('resolve picks same, remote, local (edit beats delete) or conflict', () => {
  assert.equal(resolve({ localHash: 'h1', remoteHash: 'h1', syncedHash: 'h0' }), 'same');
  assert.equal(resolve({ localHash: DELETED, remoteHash: DELETED, syncedHash: 'h0' }), 'same');
  // Unchanged here since the last sync.
  assert.equal(resolve({ localHash: 'h1', remoteHash: 'h2', syncedHash: 'h1' }), 'remote');
  assert.equal(resolve({ localHash: 'h1', remoteHash: DELETED, syncedHash: 'h1' }), 'remote');
  assert.equal(resolve({ localHash: DELETED, remoteHash: 'h2' }), 'remote');
  // An edit beats a deletion on either side.
  assert.equal(resolve({ localHash: 'h1', remoteHash: DELETED, syncedHash: 'h0' }), 'local');
  assert.equal(resolve({ localHash: 'h1', remoteHash: DELETED }), 'local');
  assert.equal(resolve({ localHash: DELETED, remoteHash: 'h2', syncedHash: 'h0' }), 'remote');
  assert.equal(resolve({ localHash: 'h1', remoteHash: 'h2', syncedHash: 'h0' }), 'conflict');
  assert.equal(resolve({ localHash: 'h1', remoteHash: 'h2' }), 'conflict');
  // The bucket copy was rewritten with the contents this browser last synced: not a change.
  assert.equal(resolve({ localHash: 'h1', remoteHash: 'h0', syncedHash: 'h0' }), 'local');
  assert.equal(resolve({ localHash: DELETED, remoteHash: 'h0', syncedHash: 'h0' }), 'local');
});

test('resolution writes the copies the user kept of a paused record', () => {
  const conflict = { key: 'list:c', local: { id: 'c', name: 'Here', tabs: [] }, remote: { id: 'c', name: 'There', tabs: [] } };
  const current = { id: 'c', name: 'Here again', tabs: [] };
  const resolved = (choice, local) => resolution('list:c', choice, conflict, local, { now: 5, id: ids() });
  assert.deepEqual(resolved('local', current), {});
  assert.deepEqual(resolved('remote', current), { 'list:c': conflict.remote });
  assert.deepEqual(resolved('both', current), {
    'list:c': conflict.remote,
    'list:n1': { id: 'n1', name: 'Here again (copy)', tabs: [], updatedAt: 5 },
  });
  assert.throws(() => resolved('neither', current), /Unknown conflict resolution choice: neither/);
});

test('resolution keeps this browser’s copy from the conflict once it is deleted here', () => {
  const tab = (id) => ({ id, url: `https://${id}.test/`, title: id });
  const conflict = {
    key: 'list:c',
    local: { id: 'c', name: 'Here', locked: true, updatedAt: 2, tabs: [tab('t1'), tab('t2')] },
    remote: { id: 'c', name: 'There', updatedAt: 3, tabs: [tab('t1')] },
  };
  const resolved = (choice) => resolution('list:c', choice, conflict, undefined, { now: 5, id: ids() });
  // New tab ids: the old tabs may since have moved to another collection.
  assert.deepEqual(resolved('local'), { 'list:c': { ...conflict.local, tabs: [{ ...tab('t1'), id: 'n1' }, { ...tab('t2'), id: 'n2' }] } });
  assert.deepEqual(resolved('remote'), { 'list:c': conflict.remote });
  assert.equal(resolved('both')['list:n1'].name, 'Here (copy)');

  const folders = { key: 'folder:f', local: { id: 'f', name: 'Here', parentId: null }, remote: { id: 'f', name: 'There', parentId: null } };
  assert.deepEqual(resolution('folder:f', 'local', folders, undefined), { 'folder:f': folders.local });
});

test('deleting or moving a tab in one of the collections "Keep both" leaves doesn’t touch the other', () => {
  const tabs = ['t1', 't2'].map((id) => ({ id, url: `https://${id}.test/`, title: id }));
  const conflict = { key: 'list:c', local: { id: 'c', name: 'Here', tabs }, remote: { id: 'c', name: 'There', tabs } };
  const [there, copy] = Object.values(resolution('list:c', 'both', conflict, conflict.local, { id: ids() }));
  const target = { id: 'q', name: 'Target', tabs: [] };
  assert.equal(new Set([...there.tabs, ...copy.tabs].map((t) => t.id)).size, 4, 'no tab id is in both');

  const picked = new Set([tabKey(there.id, there.tabs[0].id)]);
  const deleted = deleteTabs([there, copy], picked);
  assert.deepEqual(deleted.changed.map((c) => [c.id, c.tabs.length]), [['c', 1]]);
  const moved = moveTabs([there, copy, target], picked, 'q');
  assert.deepEqual(moved.changed.map((c) => [c.id, c.tabs.length]), [['c', 1], ['q', 1]]);
});

test('hashes are of the canonical JSON, and listings and storage are keyed by storage key', async () => {
  const record = { b: 1, a: [2] };
  const hash = createHash('sha256').update('{"a":[2],"b":1}').digest('hex');
  assert.equal(await recordHash(record), hash);
  assert.equal(await recordHash(null), DELETED);
  assert.deepEqual(
    await localHashes({ 'list:a': record, syncConfig: {}, settings: { a: [2], b: 1 }, 'folder:f': { a: [2], b: 1 } }),
    new Map([['list:a', hash], ['settings', hash], ['folder:f', hash]]),
  );
  const listing = [
    { key: 'tabstore/collections/a.json', etag: 'e1' },
    { key: 'tabstore/encryption.json', etag: 'e2' },
    { key: 'tabstore/folders/f.json', etag: 'e3' },
    { key: 'tabstore/settings.json', etag: 'e4' },
  ];
  assert.deepEqual(remoteEtags(listing, 'tabstore/'), new Map([['list:a', 'e1'], ['folder:f', 'e3'], ['settings', 'e4']]));
});

test('hasUnsyncedChange ignores what a pass wrote itself and anything not synced', async () => {
  const record = { id: 'a', name: 'A' };
  const settings = { keepAfterRestore: true };
  const state = { 'list:a': { hash: await recordHash(record) }, 'list:gone': { hash: DELETED }, settings: { hash: await recordHash(settings) } };
  assert.equal(await hasUnsyncedChange({ 'list:a': { newValue: { name: 'A', id: 'a' } } }, state), false);
  assert.equal(await hasUnsyncedChange({ 'list:gone': { oldValue: record } }, state), false);
  assert.equal(await hasUnsyncedChange({ settings: { newValue: { keepAfterRestore: true } } }, state), false);
  assert.equal(await hasUnsyncedChange({ syncConfig: { newValue: {} }, syncState: { newValue: {} } }, state), false);
  assert.equal(await hasUnsyncedChange({ syncConfig: { newValue: {} }, 'list:a': { newValue: { ...record, name: 'B' } } }, state), true);
  assert.equal(await hasUnsyncedChange({ settings: { newValue: { keepAfterRestore: false } } }, state), true);
  assert.equal(await hasUnsyncedChange({ 'list:a': { oldValue: record } }, state), true);
  assert.equal(await hasUnsyncedChange({ 'folder:new': { newValue: { id: 'new' } } }), true);
});

test('plan uploads every record again when the encryption key changes', () => {
  const state = {
    'list:a': { etag: 'e1', hash: 'h1' },
    'list:gone': { etag: 'e2', hash: DELETED },
    'list:done': { etag: 'e3', hash: 'h3', keyId: 'k1' },
    'folder:f1': { etag: 'e4', hash: 'h4' },
    'folder:fgone': { etag: 'e5', hash: DELETED },
  };
  const local = new Map([['list:a', 'h1'], ['list:done', 'h3'], ['folder:f1', 'h4']]);
  const remote = new Map([['list:a', 'e1'], ['list:gone', 'e2'], ['list:done', 'e3'], ['folder:f1', 'e4'], ['folder:fgone', 'e5']]);
  assert.deepEqual(plan({ local, remote, state }), [{ key: 'list:done', action: 'upload', etag: 'e3' }]);
  assert.deepEqual(plan({ local, remote, state, keyId: 'k1' }), [
    { key: 'list:a', action: 'upload', etag: 'e1' },
    { key: 'folder:f1', action: 'upload', etag: 'e4' },
    { key: 'list:gone', action: 'delete', etag: 'e2' },
    { key: 'folder:fgone', action: 'delete', etag: 'e5' },
  ]);
});

test('plan handles folders alongside collections for uploads, fetches, tombstones and pauses', () => {
  const steps = plan({
    local: new Map([
      ['folder:new', 'fh1'],
      ['folder:edited', 'fh2-new'],
      ['folder:paused', 'fh3-local'],
    ]),
    remote: new Map([
      ['folder:remote-new', 'fe-new'],
      ['folder:edited', 'fe2'],
      ['folder:deleted', 'fe4'],
      ['folder:paused', 'fe3-new'],
    ]),
    state: {
      'folder:edited': { etag: 'fe2', hash: 'fh2' },
      'folder:deleted': { etag: 'fe4', hash: 'fh4' },
      'folder:paused': { etag: 'fe3', hash: 'fh3' },
      'folder:gone': { etag: 'fe5', hash: 'fh5' },
    },
    paused: new Set(['folder:paused']),
  });

  const byKey = Object.fromEntries(steps.map((s) => [s.key, s]));
  assert.deepEqual(byKey['folder:new'], { key: 'folder:new', action: 'upload', etag: null });
  assert.deepEqual(byKey['folder:remote-new'], { key: 'folder:remote-new', action: 'fetch', etag: 'fe-new' });
  assert.deepEqual(byKey['folder:edited'], { key: 'folder:edited', action: 'upload', etag: 'fe2' });
  assert.deepEqual(byKey['folder:deleted'], { key: 'folder:deleted', action: 'delete', etag: 'fe4' });
  assert.deepEqual(byKey['folder:gone'], { key: 'folder:gone', action: 'forget' });
  assert.equal(byKey['folder:paused'], undefined);
});
