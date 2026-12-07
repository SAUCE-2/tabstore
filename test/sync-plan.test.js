import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DELETED,
  canonicalJson,
  copyRecord,
  decodeRecord,
  encodeRecord,
  folderPrefix,
  isSynced,
  localKey,
  plan,
  recordKind,
  remoteKey,
  resolve,
} from '../src/lib/sync-plan.js';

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
  assert.equal(isSynced('settings'), false);

  assert.equal(recordKind('list:abc'), 'collection');
  assert.equal(recordKind('folder:abc'), 'folder');
  assert.equal(recordKind('settings'), null);

  assert.equal(remoteKey('list:abc'), 'collections/abc.json');
  assert.equal(remoteKey('list:abc', 'tabstore'), 'tabstore/collections/abc.json');
  assert.equal(localKey('collections/abc.json'), 'list:abc');
  assert.equal(localKey('tabstore/collections/abc.json', '/tabstore/'), 'list:abc');

  assert.equal(remoteKey('folder:abc'), 'folders/abc.json');
  assert.equal(remoteKey('folder:abc', 'tabstore'), 'tabstore/folders/abc.json');
  assert.equal(localKey('folders/abc.json'), 'folder:abc');
  assert.equal(localKey('tabstore/folders/abc.json', '/tabstore/'), 'folder:abc');

  assert.equal(localKey('other/abc.json'), null);
  assert.equal(localKey('collections/sub/abc.json'), null);
  assert.equal(localKey('collections/abc.txt'), null);
  assert.equal(localKey('collections/.json'), null);
  assert.equal(localKey('collections/abc.json', 'tabstore'), null);
  assert.equal(localKey('folders/sub/abc.json'), null);
  assert.equal(localKey('folders/abc.txt'), null);
  assert.equal(localKey('folders/.json'), null);
  assert.equal(localKey('folders/abc.json', 'tabstore'), null);
});

test('copyRecord copies collections and folders under a new key of the same kind', () => {
  const collection = { id: 'c1', name: 'Reading', folderId: 'f1', createdAt: 1, updatedAt: 2, tabs: [{ id: 't1', url: 'https://a.test/', title: 'A' }] };
  assert.deepEqual(copyRecord('list:c1', collection, 'c2', 10), {
    key: 'list:c2',
    record: { ...collection, id: 'c2', name: 'Reading (copy)', updatedAt: 10 },
  });
  assert.equal(copyRecord('list:c1', { ...collection, name: '' }, 'c2', 10).record.name, 'Conflict copy');

  const folder = { id: 'f1', name: 'Work', parentId: 'p1', createdAt: 1, updatedAt: 2 };
  assert.deepEqual(copyRecord('folder:f1', folder, 'f2', 20), {
    key: 'folder:f2',
    record: { id: 'f2', name: 'Work (copy)', parentId: 'p1', createdAt: 1, updatedAt: 20 },
  });
  assert.equal(copyRecord('folder:f1', { ...folder, name: '' }, 'f2', 20).record.name, 'Conflict copy');

  assert.throws(() => copyRecord('settings', {}, 'x'), /Unknown synced key/);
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
  assert.equal(resolve({ localChanged: true, localHash: 'h1', remoteHash: 'h1' }), 'same');
  assert.equal(resolve({ localChanged: true, localHash: DELETED, remoteHash: DELETED }), 'same');
  assert.equal(resolve({ localChanged: false, localHash: 'h1', remoteHash: 'h2' }), 'remote');
  assert.equal(resolve({ localChanged: false, localHash: 'h1', remoteHash: DELETED }), 'remote');
  assert.equal(resolve({ localChanged: true, localHash: 'h1', remoteHash: DELETED }), 'local');
  assert.equal(resolve({ localChanged: true, localHash: DELETED, remoteHash: 'h2' }), 'remote');
  assert.equal(resolve({ localChanged: true, localHash: 'h1', remoteHash: 'h2' }), 'conflict');
  assert.equal(resolve({ localChanged: true, localHash: 'h1', remoteHash: 'h2', syncedHash: 'h0' }), 'conflict');
  // The bucket copy was rewritten with the contents this browser last synced: not a change.
  assert.equal(resolve({ localChanged: true, localHash: 'h1', remoteHash: 'h0', syncedHash: 'h0' }), 'local');
  assert.equal(resolve({ localChanged: true, localHash: DELETED, remoteHash: 'h0', syncedHash: 'h0' }), 'local');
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
