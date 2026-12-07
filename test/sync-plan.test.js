import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DELETED,
  canonicalJson,
  decodeRecord,
  encodeRecord,
  folderPrefix,
  isSynced,
  localKey,
  plan,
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
  assert.equal(isSynced('settings'), false);

  assert.equal(remoteKey('list:abc'), 'collections/abc.json');
  assert.equal(remoteKey('list:abc', 'tabstore'), 'tabstore/collections/abc.json');
  assert.equal(localKey('collections/abc.json'), 'list:abc');
  assert.equal(localKey('tabstore/collections/abc.json', '/tabstore/'), 'list:abc');

  assert.equal(localKey('other/abc.json'), null);
  assert.equal(localKey('collections/sub/abc.json'), null);
  assert.equal(localKey('collections/abc.txt'), null);
  assert.equal(localKey('collections/.json'), null);
  assert.equal(localKey('collections/abc.json', 'tabstore'), null);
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
  assert.deepEqual(byKey['list:new-remote'], { key: 'list:new-remote', action: 'fetch', etag: 'e-new', localChanged: false });
  assert.equal(byKey['list:same'], undefined);
  assert.deepEqual(byKey['list:edited-local'], { key: 'list:edited-local', action: 'upload', etag: 'e3' });
  assert.deepEqual(byKey['list:edited-remote'], { key: 'list:edited-remote', action: 'fetch', etag: 'e4-new', localChanged: false });
  assert.deepEqual(byKey['list:both-edited'], { key: 'list:both-edited', action: 'fetch', etag: 'e5-new', localChanged: true });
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
  };
  const local = new Map([['list:a', 'h1'], ['list:done', 'h3']]);
  const remote = new Map([['list:a', 'e1'], ['list:gone', 'e2'], ['list:done', 'e3']]);
  assert.deepEqual(plan({ local, remote, state }), [{ key: 'list:done', action: 'upload', etag: 'e3' }]);
  assert.deepEqual(plan({ local, remote, state, keyId: 'k1' }), [
    { key: 'list:a', action: 'upload', etag: 'e1' },
    { key: 'list:gone', action: 'delete', etag: 'e2' },
  ]);
});
