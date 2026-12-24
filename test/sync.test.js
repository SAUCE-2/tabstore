// The sync engine (sync.js) in Node, against in-memory browser storage and the S3 mock. The other
// browser is played by writing to the bucket directly. test/browser/sync.test.js runs real browsers.
import { execFileSync } from 'node:child_process';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { md5, startS3Mock } from './s3-mock.js';
import { createMarker, openRecord, sealRecord, unlockMarker } from '../src/lib/encryption.js';
import { lookupFavicon } from '../src/lib/favicons.js';
import { encodeRecord } from '../src/lib/sync-plan.js';

// Every storage write and request goes through io(), which can cut the run off at the nth one,
// before or after it takes effect, as a browser that closes halfway would.
const cut = { at: 0, after: false, seen: 0 };
async function io(run) {
  const n = ++cut.seen;
  if (n === cut.at && !cut.after) throw new Error('Cut off');
  const result = await run();
  if (n === cut.at) throw new Error('Cut off');
  return result;
}

function storageArea() {
  let items = {};
  return {
    items: () => items,
    reset: (next = {}) => (items = structuredClone(next)),
    get: async (keys) => structuredClone(Object.fromEntries((keys == null ? Object.keys(items) : [keys].flat()).filter((k) => k in items).map((k) => [k, items[k]]))),
    set: (values) => io(async () => Object.assign(items, structuredClone(values))),
    remove: (keys) => io(async () => [keys].flat().forEach((k) => delete items[k])),
  };
}

const local = storageArea();
const session = storageArea();
const alarms = new Map();
const listeners = {};
const listener = (name) => ({ addListener: (fn) => (listeners[name] = fn) });
const permission = { granted: true, error: null, calls: [] };
const ask = async (method, perms) => {
  permission.calls.push([method, perms]);
  if (permission.error) throw permission.error;
  return permission.granted;
};
globalThis.browser = {
  storage: { local, session, onChanged: listener('changed') },
  alarms: {
    onAlarm: listener('alarm'),
    get: async (name) => alarms.get(name),
    create: async (name, info) => alarms.set(name, { name, ...info }),
    clear: async (name) => alarms.delete(name),
  },
  permissions: {
    contains: (perms) => ask('contains', perms),
    request: (perms) => ask('request', perms),
    onRemoved: listener('removed'),
  },
  runtime: { onStartup: listener('startup') },
};

// Requests as "METHOD name", and a hook that runs before each reaches the bucket, where the other
// browser can get in first.
const requests = [];
let beforeRequest = () => {};
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) =>
  io(async () => {
    const name = decodeURIComponent(new URL(url).pathname).split('/').slice(2).join('/');
    requests.push(`${init.method} ${name}`);
    await beforeRequest(init.method, name);
    return realFetch(url, init);
  });

const sync = await import('../src/lib/sync.js');
const s3 = await startS3Mock();
after(() => s3.close());

beforeEach(async () => {
  Object.assign(cut, { at: 0, after: false });
  Object.assign(permission, { granted: true, error: null, calls: [] });
  beforeRequest = () => {};
  local.reset();
  session.reset();
  s3.objects.clear();
  await sync.saveSyncConfig(s3.config);
  requests.length = 0;
});

// Resolves once every sync pass started so far is done: passes hold this lock.
const passesDone = () => navigator.locks.request('tabstore-sync', () => {});
const lists = () => requests.filter((r) => r === 'GET ').length;

const collection = (id, name = id) => ({ id, name, createdAt: 1, updatedAt: 1, tabs: [{ id: 't1', url: `https://example.com/${id}`, title: name }] });
const folder = (id, name = id) => ({ id, name, parentId: null, createdAt: 1, updatedAt: 1 });
const objectName = (key) => (key === 'settings' ? 'tabstore/settings.json' : `tabstore/${key.startsWith('folder:') ? 'folders' : 'collections'}/${key.split(':')[1]}.json`);
const MARKER = 'tabstore/encryption.json';
// Another browser writing a record (null: a tombstone) to the bucket.
function putRemote(key, record, body = encodeRecord(record)) {
  s3.objects.set(objectName(key), { body, etag: md5(body) });
}
const remoteBody = (key) => s3.objects.get(objectName(key))?.body;
const remoteRecord = (key) => remoteBody(key) && JSON.parse(remoteBody(key));
const conflicts = () => local.items().syncConflicts ?? {};

// Resolves the conflict paused on `key` now, as the dialogue does with the one it shows.
const resolve = (key, choice) => sync.resolveConflict(conflicts()[key], choice);

// Another browser on the same bucket, with storage.local of its own.
function otherBrowser() {
  let items = { syncConfig: local.items().syncConfig };
  return async (run) => {
    const here = local.items();
    local.reset(items);
    try {
      return await run();
    } finally {
      items = local.items();
      local.reset(here);
    }
  };
}

async function snapshot() {
  const items = structuredClone(local.items());
  delete items.syncStatus;
  for (const conflict of Object.values(items.syncConflicts ?? {})) {
    delete conflict.id;
    delete conflict.detectedAt;
  }
  return { items, bucket: Object.fromEntries([...s3.objects].map(([k, { body }]) => [k, body])) };
}

// Synced records, then edits, deletions and additions on both sides since.
async function changedOnBothSides() {
  const synced = ['keep', 'edit-here', 'edit-there', 'delete-here', 'delete-there', 'conflict', 'wiped-there', 'wiped-both'];
  await local.set(Object.fromEntries(synced.map((id) => [`list:${id}`, collection(id)])));
  await local.set({ 'folder:f1': folder('f1', 'Work') });
  assert.equal((await sync.syncNow()).ok, true);

  await local.set({ 'list:edit-here': collection('edit-here', 'Edited here'), 'list:conflict': collection('conflict', 'Here'), 'list:new-here': collection('new-here') });
  await local.remove(['list:delete-here', 'list:wiped-both']);
  putRemote('list:edit-there', collection('edit-there', 'Edited there'));
  putRemote('list:delete-there', null);
  putRemote('list:conflict', collection('conflict', 'There'));
  putRemote('list:new-there', collection('new-there'));
  s3.objects.delete(objectName('list:wiped-there'));
  s3.objects.delete(objectName('list:wiped-both'));
}

// A record synced, then edited differently here ('Here') and in the other browser ('There').
async function conflictOn(key) {
  const make = key.startsWith('folder:') ? folder : collection;
  const id = key.split(':')[1];
  await local.set({ [key]: make(id) });
  assert.equal((await sync.syncNow()).ok, true);
  await local.set({ [key]: make(id, 'Here') });
  putRemote(key, make(id, 'There'));
  assert.equal((await sync.syncNow()).ok, true);
  assert.ok(conflicts()[key], `${key} is paused`);
}

test('a pass applies changes from both sides, and a second pass changes nothing', async () => {
  await changedOnBothSides();
  const result = await sync.syncNow();
  assert.equal(result.ok, true);
  assert.deepEqual(await sync.getSyncStatus(), { state: 'idle', lastSyncAt: result.lastSyncAt, error: null });

  const { items } = await snapshot();
  assert.equal(items['list:edit-there'].name, 'Edited there');
  assert.equal(items['list:conflict'].name, 'Here');
  assert.deepEqual(items['list:new-there'], collection('new-there'));
  assert.equal(items['list:delete-there'], undefined);
  assert.deepEqual(Object.keys(items.syncConflicts), ['list:conflict']);
  assert.deepEqual(items.syncConflicts['list:conflict'], {
    key: 'list:conflict',
    local: collection('conflict', 'Here'),
    remote: collection('conflict', 'There'),
    remoteEtag: s3.objects.get(objectName('list:conflict')).etag,
    remoteKeyId: null,
  });
  assert.equal(items.syncState['list:wiped-both'], undefined);
  assert.equal(remoteRecord('list:edit-here').data.name, 'Edited here');
  assert.equal(remoteRecord('list:conflict').data.name, 'There');
  assert.deepEqual(remoteRecord('list:new-here').data, collection('new-here'));
  assert.deepEqual(remoteRecord('list:wiped-there').data, collection('wiped-there'));
  assert.deepEqual(remoteRecord('list:delete-here'), { v: 1, deleted: true });
  assert.equal(remoteRecord('list:wiped-both'), undefined);

  const before = await snapshot();
  const seen = cut.seen;
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(await snapshot(), before);
  // The list, and the syncing and idle statuses.
  assert.equal(cut.seen - seen, 3);
});

test('a pass cut off at any write or request ends, once run again, where an uninterrupted pass ends', async () => {
  await changedOnBothSides();
  const start = { items: structuredClone(local.items()), bucket: new Map(s3.objects) };
  const restore = () => {
    local.reset(start.items);
    s3.objects.clear();
    for (const [k, v] of start.bucket) s3.objects.set(k, v);
  };
  const seen = cut.seen;
  await sync.syncNow();
  const calls = cut.seen - seen;
  const expected = await snapshot();

  for (let at = 1; at <= calls; at++) {
    for (const afterIt of [false, true]) {
      restore();
      Object.assign(cut, { at: cut.seen + at, after: afterIt });
      await sync.syncNow().catch(() => {});
      cut.at = 0;
      assert.equal((await sync.syncNow()).ok, true);
      assert.deepEqual(await snapshot(), expected, `cut off ${afterIt ? 'after' : 'before'} call ${at} of ${calls}`);
    }
  }
});

test('a write that loses a race goes round again, and the pass gives up after three rounds', async () => {
  await local.set({ 'list:a': collection('a') });
  assert.equal((await sync.syncNow()).ok, true);
  await local.set({ 'list:a': collection('a', 'Edited') });
  // Just before this browser writes, the other one rewrites the record with the same contents in
  // other bytes, as re-encrypting does.
  let rewrites = 0;
  beforeRequest = (method, name) => {
    if (method === 'PUT' && name === objectName('list:a')) putRemote('list:a', null, JSON.stringify({ data: collection('a'), v: 1 }, null, ++rewrites));
  };
  requests.length = 0;
  assert.deepEqual(await sync.syncNow(), { ok: false, error: 'Sync conflicted with another browser repeatedly. Try again.' });
  assert.equal(lists(), 3);
  assert.equal(local.items()['list:a'].name, 'Edited');
  assert.equal((await sync.getSyncStatus()).state, 'error');

  const always = beforeRequest;
  beforeRequest = (method, name) => {
    always(method, name);
    if (method === 'PUT') beforeRequest = () => {};
  };
  requests.length = 0;
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(lists(), 2);
  assert.equal(remoteRecord('list:a').data.name, 'Edited');
});

test('a record that vanishes before it is fetched is uploaded again on the next round', async () => {
  await local.set({ 'list:a': collection('a') });
  assert.equal((await sync.syncNow()).ok, true);
  putRemote('list:a', collection('a', 'There'));
  beforeRequest = (method, name) => {
    if (method === 'GET' && name === objectName('list:a')) s3.objects.delete(name);
  };
  requests.length = 0;
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(lists(), 2);
  assert.deepEqual(remoteRecord('list:a').data, collection('a'));
});

test('a paused record waits for the user to keep this browser’s copy, the other, or both', async () => {
  await conflictOn('list:a');
  await local.set({ 'list:a': collection('a', 'Here again') });
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(remoteRecord('list:a').data.name, 'There', 'a paused record is not uploaded');

  assert.equal((await resolve('list:a', 'local')).ok, true);
  assert.equal(remoteRecord('list:a').data.name, 'Here again');
  assert.deepEqual(conflicts(), {});

  await conflictOn('list:b');
  assert.equal((await resolve('list:b', 'remote')).ok, true);
  assert.equal(local.items()['list:b'].name, 'There');
  assert.equal(remoteRecord('list:b').data.name, 'There');

  await conflictOn('folder:f');
  await local.remove('folder:f');
  assert.equal((await resolve('folder:f', 'both')).ok, true);
  const copies = Object.entries(local.items()).filter(([k, v]) => k.startsWith('folder:') && v.name === 'Here (copy)');
  assert.equal(copies.length, 1, 'this browser’s copy is kept from the conflict once deleted here');
  const [copyKey, copy] = copies[0];
  assert.equal(local.items()['folder:f'].name, 'There');
  assert.deepEqual(remoteRecord(copyKey).data, copy);
  assert.deepEqual(conflicts(), {});

  await conflictOn('list:c');
  await assert.rejects(resolve('list:c', 'neither'), /Unknown conflict resolution choice: neither/);
  assert.ok(conflicts()['list:c']);
});

// A collection without its tabs' ids, to compare copies of it.
const withoutTabIds = ({ tabs, ...record }) => ({ ...record, tabs: tabs.map(({ url, title }) => ({ url, title })) });
const listsHere = () => Object.entries(local.items()).filter(([k]) => k.startsWith('list:')).map(([, c]) => c);

test('keeping this browser’s copy of a paused record puts it back here and in the bucket once deleted here', async () => {
  for (const key of ['list:a', 'folder:f']) {
    await conflictOn(key);
    const shown = conflicts()[key].local;
    await local.remove(key);

    assert.equal((await resolve(key, 'local')).ok, true);
    const kept = local.items()[key];
    assert.equal(kept?.name, 'Here', key);
    if (key === 'list:a') assert.deepEqual(withoutTabIds(kept), withoutTabIds(shown));
    else assert.deepEqual(kept, shown);
    assert.deepEqual(remoteRecord(key).data, kept);
    assert.deepEqual(conflicts(), {});
  }

});

test('a kept copy that was deleted here reaches the bucket on a later pass, sealed, when the first one fails', async () => {
  assert.equal(await sync.enterPassphrase('correct horse'), true);
  await local.set({ 'list:a': collection('a') });
  assert.equal((await sync.syncNow()).ok, true);
  const key = await unlockMarker(s3.objects.get(MARKER).body, 'correct horse');
  await local.set({ 'list:a': collection('a', 'Here') });
  putRemote('list:a', null, await sealRecord(key, 'list:a', encodeRecord(collection('a', 'There'))));
  assert.equal((await sync.syncNow()).ok, true);
  await local.remove('list:a');

  beforeRequest = () => Promise.reject(new Error('Offline'));
  assert.deepEqual(await resolve('list:a', 'local'), { ok: false, error: 'Offline' });
  beforeRequest = () => {};
  assert.equal(local.items()['list:a'].name, 'Here');
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(remoteRecord('list:a').v, 2);
  assert.deepEqual((await openRecord(key, 'list:a', remoteBody('list:a'))).record, local.items()['list:a']);
});

test('a kept copy that was deleted here meets what the other browser did since: a deletion loses to it, an edit pauses it again', async () => {
  await conflictOn('list:a');
  await local.remove('list:a');
  putRemote('list:a', null);
  assert.equal((await resolve('list:a', 'local')).ok, true);
  assert.equal(local.items()['list:a'].name, 'Here');
  assert.equal(remoteRecord('list:a').data.name, 'Here');

  // As when a third browser resolved the same conflict its own way first.
  await conflictOn('list:b');
  await local.remove('list:b');
  putRemote('list:b', collection('b', 'There again'));
  assert.equal((await resolve('list:b', 'local')).ok, true);
  assert.equal(local.items()['list:b'].name, 'Here');
  assert.equal(remoteRecord('list:b').data.name, 'There again');
  assert.deepEqual([conflicts()['list:b'].local.name, conflicts()['list:b'].remote.name], ['Here', 'There again']);
});

test('the other browser’s copy, once chosen, outlives a deletion made there before the choice, but not one made after', async () => {
  for (const [key, choice] of [['list:a', 'remote'], ['list:b', 'both'], ['folder:f', 'remote']]) {
    await conflictOn(key);
    putRemote(key, null);
    assert.equal((await resolve(key, choice)).ok, true);
    assert.equal(local.items()[key]?.name, 'There', `${key} is kept here`);
    assert.deepEqual(remoteRecord(key).data, local.items()[key], `${key} is back in the bucket`);

    putRemote(key, null);
    assert.equal((await sync.syncNow()).ok, true);
    assert.equal(local.items()[key], undefined, `${key} is deleted here by a later deletion`);
  }
});

test('the other browser’s copy, once chosen, follows an edit made there before the choice', async () => {
  await conflictOn('list:a');
  putRemote('list:a', collection('a', 'There again'));
  assert.equal((await resolve('list:a', 'remote')).ok, true);
  assert.equal(local.items()['list:a'].name, 'There again');
  assert.deepEqual(conflicts(), {});
});

test('the other browser’s copy, once chosen, still outlives the deletion when the first sync fails', async () => {
  await conflictOn('list:a');
  putRemote('list:a', null);
  beforeRequest = () => Promise.reject(new Error('Offline'));
  assert.deepEqual(await resolve('list:a', 'remote'), { ok: false, error: 'Offline' });
  beforeRequest = () => {};
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(local.items()['list:a']?.name, 'There');
  assert.equal(remoteRecord('list:a').data.name, 'There');
});

test('keeping both copies of a collection uploads one copy, once, with tab ids of its own', async () => {
  await conflictOn('list:a');
  requests.length = 0;
  assert.equal((await resolve('list:a', 'both')).ok, true);
  const copy = listsHere().find((c) => c.name === 'Here (copy)');
  assert.deepEqual(requests.toSorted(), ['GET ', `GET ${objectName('list:a')}`, `PUT ${objectName(`list:${copy.id}`)}`], 'the other browser’s copy is not written again');
  assert.deepEqual(remoteRecord(`list:${copy.id}`).data, copy);
  assert.deepEqual(local.items()['list:a'], collection('a', 'There'));
  assert.notEqual(copy.tabs[0].id, local.items()['list:a'].tabs[0].id);
});

test('a choice applies only to the conflict it was made for, not to one paused on the same record since', async (t) => {
  // Every conflict is found at the same moment, so the time can't tell them apart.
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const there = { ...collection('a', 'There'), tabs: [{ id: 't1', url: 'https://example.com/a', title: 'a' }] };
  const newer = { ...there, tabs: [...there.tabs, { id: 't2', url: 'https://example.com/new', title: 'New' }] };
  const choices = ['local', 'remote', 'both'];
  for (const deletedHere of [true, false]) {
    for (const [first, second] of choices.flatMap((a) => choices.map((b) => [a, b]))) {
      const label = `${first}, then ${second}, ${deletedHere ? 'deleted' : 'still'} here`;
      local.reset({ syncConfig: local.items().syncConfig });
      s3.objects.clear();
      const inOther = otherBrowser();
      const otherWrites = (record) => inOther(async () => {
        await sync.syncNow();
        await local.set({ 'list:a': record });
        assert.equal((await sync.syncNow()).ok, true);
      });

      await local.set({ 'list:a': collection('a') });
      await sync.syncNow();
      await otherWrites(there);
      await local.set({ 'list:a': collection('a', 'Here') });
      await sync.syncNow();
      const shown = conflicts()['list:a'];
      if (deletedHere) await local.remove('list:a');
      await otherWrites(newer);

      // Two open pages choose while a pass holds the lock.
      let queued;
      await navigator.locks.request('tabstore-sync', () => {
        queued = [first, second].map((choice) => sync.resolveConflict(shown, choice));
      });
      const [applied, refused] = await Promise.all(queued);
      const current = conflicts()['list:a'];
      assert.equal(applied.ok, true, label);
      assert.deepEqual(refused, { ok: false, current }, label);

      // Only the first choice shows: the other browser's new tab stays, and at most one copy is made.
      const names = { local: ['Here'], remote: ['There'], both: ['Here (copy)', 'There'] }[first];
      assert.deepEqual(listsHere().map((c) => c.name).sort(), names, label);
      assert.deepEqual(remoteRecord('list:a').data, newer, label);
      assert.deepEqual(current?.remote, first === 'local' ? newer : undefined, label);
      await inOther(async () => {
        assert.equal((await sync.syncNow()).ok, true);
        assert.deepEqual(local.items()['list:a'], newer, label);
      });

      // The conflict paused since can be resolved like any other.
      if (!current) continue;
      assert.equal((await sync.resolveConflict(current, 'local')).ok, true);
      assert.equal(remoteRecord('list:a').data.name, 'Here', label);
      assert.deepEqual(conflicts(), {});
    }
  }
});

test('a conflict paused by a version that gave it no id is told apart by when it was found', async () => {
  await conflictOn('list:a');
  const shown = conflicts()['list:a'];
  delete shown.id;
  await local.set({ syncConflicts: { 'list:a': shown } });
  putRemote('list:a', collection('a', 'There again'));
  assert.deepEqual(await sync.resolveConflict({ ...shown, detectedAt: shown.detectedAt - 1 }, 'local'), { ok: false, current: shown });
  assert.equal((await sync.resolveConflict(shown, 'local')).ok, true);
  const current = conflicts()['list:a'];
  assert.equal(current.remote.name, 'There again');
  assert.deepEqual(await sync.resolveConflict(shown, 'local'), { ok: false, current });
});

test('a passphrase seals every record, and the folder then needs it', async () => {
  await local.set({ 'list:a': collection('a', 'Secret name'), 'folder:f': folder('f', 'Secret folder') });
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(await sync.getEncryptionStatus(s3.config), { encrypted: false, unlocked: false, untilBrowserCloses: false });

  assert.equal(await sync.enterPassphrase('correct horse'), true);
  assert.deepEqual(await sync.getEncryptionStatus(s3.config), { encrypted: true, unlocked: true, untilBrowserCloses: false });
  assert.equal((await sync.syncNow()).ok, true);
  for (const key of ['list:a', 'folder:f']) {
    assert.equal(remoteRecord(key).v, 2);
    assert.doesNotMatch(remoteBody(key), /Secret/);
  }

  await sync.setKeyUntilBrowserCloses(true);
  assert.ok(session.items().syncEncryptionKey);
  assert.equal(local.items().syncEncryptionKey, undefined);
  assert.equal((await sync.getEncryptionStatus(s3.config)).untilBrowserCloses, true);
  await sync.setKeyUntilBrowserCloses(false);
  assert.ok(local.items().syncEncryptionKey);
  assert.equal(session.items().syncEncryptionKey, undefined);

  // Another browser, still unencrypted, writes a record: it is uploaded again sealed.
  putRemote('list:b', collection('b', 'Secret too'));
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(remoteRecord('list:b').v, 2);
  assert.equal(local.items()['list:b'].name, 'Secret too');

  await sync.forgetPassphrase();
  assert.deepEqual(await sync.getEncryptionStatus(s3.config), { encrypted: true, unlocked: false, untilBrowserCloses: false });
  assert.deepEqual(await sync.syncNow(), { ok: false, error: 'The bucket folder is encrypted. Enter the passphrase in Options.' });
  await assert.rejects(sync.enterPassphrase('wrong horse'), /Wrong passphrase/);
  assert.equal(await sync.enterPassphrase('correct horse', { untilBrowserCloses: true }), false);
  assert.equal((await sync.syncNow()).ok, true);
  assert.ok(session.items().syncEncryptionKey);

  const marker = s3.objects.get(MARKER);
  const other = await createMarker('another horse');
  s3.objects.set(MARKER, { body: other.body, etag: md5(other.body) });
  assert.deepEqual(await sync.syncNow(), { ok: false, error: 'The passphrase was changed in another browser. Enter it again in Options.' });

  // A browser holding a key never falls back to uploading unencrypted, nor once it forgets it.
  s3.objects.delete(MARKER);
  const missing = { ok: false, error: 'The bucket folder’s encryption settings (encryption.json) are missing. Restore them, or choose another folder.' };
  assert.deepEqual(await sync.syncNow(), missing);
  await sync.forgetPassphrase();
  assert.deepEqual(await sync.syncNow(), missing);
  // A new marker would strand the sealed records, so it isn't made while they are there.
  await assert.rejects(sync.enterPassphrase('correct horse'), { message: missing.error });
  assert.equal(s3.objects.has(MARKER), false);

  s3.objects.set(MARKER, marker);
  assert.equal(await sync.enterPassphrase('correct horse'), false);
  assert.equal((await sync.syncNow()).ok, true);
});

test('a bucket record sealed in another browser opens with the same passphrase', async () => {
  assert.equal(await sync.enterPassphrase('correct horse'), true);
  const key = await unlockMarker(s3.objects.get(MARKER).body, 'correct horse');
  putRemote('list:a', null, await sealRecord(key, 'list:a', encodeRecord(collection('a', 'From there'))));
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(local.items()['list:a'].name, 'From there');
});

test('a browser that loses the race to encrypt a folder unlocks the winner’s marker', async () => {
  const theirs = await createMarker('correct horse');
  beforeRequest = (method, name) => {
    if (method === 'PUT' && name === MARKER) s3.objects.set(MARKER, { body: theirs.body, etag: md5(theirs.body) });
  };
  assert.equal(await sync.enterPassphrase('correct horse'), false);
  assert.equal(s3.objects.get(MARKER).body, theirs.body);
  await local.set({ 'list:a': collection('a') });
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(JSON.parse(remoteBody('list:a')).keyId, theirs.key.id);

  s3.objects.clear();
  const other = await createMarker('another horse');
  beforeRequest = (method, name) => {
    if (method === 'PUT' && name === MARKER) s3.objects.set(MARKER, { body: other.body, etag: md5(other.body) });
  };
  await assert.rejects(sync.enterPassphrase('correct horse'), /Wrong passphrase/);

  s3.objects.clear();
  beforeRequest = (method, name) => {
    if (method === 'PUT' && name === MARKER) s3.objects.set(MARKER, { body: other.body, etag: md5(other.body) });
    if (method === 'GET' && name === MARKER && s3.objects.has(MARKER) && requests.filter((r) => r === `GET ${MARKER}`).length > 1) s3.objects.delete(MARKER);
  };
  await assert.rejects(sync.enterPassphrase('correct horse'), /The encryption settings in the bucket changed\. Try again\./);
});

test('entering the passphrase can turn sync on, but not for a folder the settings no longer name', async () => {
  const saved = await sync.saveSyncConfig({ enabled: false });
  assert.equal(alarms.has('tabstore-sync-periodic'), false);
  await assert.rejects(sync.enterPassphrase('correct horse', { enableSync: true, expected: { ...saved, folder: 'other/' } }), /The sync settings changed meanwhile/);
  assert.equal(s3.objects.has(MARKER), false);

  assert.equal(await sync.enterPassphrase('correct horse', { expected: saved }), true);
  assert.equal((await sync.getSyncConfig()).enabled, false);
  assert.equal(alarms.has('tabstore-sync-periodic'), false);
  assert.equal(await sync.enterPassphrase('correct horse', { enableSync: true, expected: saved }), false);
  assert.equal((await sync.getSyncConfig()).enabled, true);
  assert.equal(alarms.get('tabstore-sync-periodic').periodInMinutes, 15);
});

test('turning encryption on seals a paused conflict’s bucket copy without resolving it', async () => {
  await conflictOn('list:a');
  await conflictOn('list:b');
  // The other browser changes b again after this browser paused it.
  putRemote('list:b', collection('b', 'There again'));
  const pausedB = conflicts()['list:b'];
  const { id } = conflicts()['list:a'];

  assert.equal(await sync.enterPassphrase('correct horse'), true);
  assert.equal((await sync.syncNow()).ok, true);
  const keyId = local.items().syncEncryptionKey.id;
  for (const key of ['list:a', 'list:b']) assert.equal(remoteRecord(key).keyId, keyId);
  assert.deepEqual(Object.keys(conflicts()), ['list:a', 'list:b']);
  assert.equal(conflicts()['list:a'].remoteEtag, s3.objects.get(objectName('list:a')).etag);
  assert.equal(conflicts()['list:a'].remoteKeyId, keyId);
  assert.ok(id);
  assert.equal(conflicts()['list:a'].id, id, 'a is still the same conflict');
  assert.deepEqual(conflicts()['list:b'], pausedB, 'b still remembers the copy it paused on');

  // Sealed once; b's bucket copy is only read again, as it isn't the one b paused on.
  requests.length = 0;
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(requests, ['GET ', `GET ${MARKER}`, `GET ${objectName('list:b')}`]);

  assert.equal((await resolve('list:b', 'remote')).ok, true);
  assert.equal(local.items()['list:b'].name, 'There again');
  assert.equal((await resolve('list:a', 'local')).ok, true);
  assert.equal(local.items()['list:a'].name, 'Here');
  assert.equal(remoteRecord('list:a').keyId, keyId);
});

test('a pass is skipped while sync is off or not configured', async () => {
  await sync.saveSyncConfig({ enabled: false });
  assert.deepEqual(await sync.syncNow(), { skipped: true });
  assert.deepEqual(await sync.resolveConflict({ key: 'list:a', detectedAt: 1 }, 'local'), { ok: false, current: undefined }, 'no such conflict');
  await sync.saveSyncConfig({ enabled: true, secretAccessKey: ' ' });
  assert.deepEqual(await sync.syncNow(), { skipped: true });
  assert.deepEqual(requests, []);
});

test('a failed pass reports what went wrong, and a missing endpoint permission says so', async () => {
  await sync.saveSyncConfig({ bucket: 'no-such-bucket' });
  assert.deepEqual(await sync.syncNow(), { ok: false, error: 'The bucket doesn’t exist' });
  assert.deepEqual(await sync.getSyncStatus(), { state: 'error', lastSyncAt: null, error: 'The bucket doesn’t exist' });

  await sync.saveSyncConfig({ bucket: s3.config.bucket });
  const offline = () => Promise.reject(new TypeError('Failed to fetch'));
  assert.deepEqual(await sync.syncNow(offline), { ok: false, error: 'Failed to fetch' });
  assert.deepEqual(await sync.syncNow(() => Promise.reject(new Error(''))), { ok: false, error: 'Error' });
  permission.granted = false;
  assert.equal(await sync.hasEndpointPermission(s3.config.endpoint), false);
  assert.deepEqual(await sync.syncNow(offline), {
    ok: false,
    error: `Permission to sync with ${s3.config.endpoint} is missing. Open Options and save your sync settings to grant it.`,
  });
});

test('a server that answers everything with a web page is never taken for a bucket', async (t) => {
  const page = async () => new Response('<!doctype html><title>Console</title>', { headers: { etag: '"page"' } });
  const error = 'The endpoint didn’t answer like S3 storage. Check the endpoint address.';
  await local.set({ 'list:a': collection('a') });
  await sync.saveSyncConfig(s3.config);
  const { fetch } = globalThis;
  t.after(() => (globalThis.fetch = fetch));
  globalThis.fetch = page;
  await assert.rejects(sync.testSyncConnection(s3.config), { message: error });
  globalThis.fetch = fetch;
  assert.deepEqual(await sync.syncNow(page), { ok: false, error });
  assert.deepEqual(await sync.getSyncStatus(), { state: 'error', lastSyncAt: null, error });

  // One that lists like S3 but doesn't store what it is sent.
  const noEtag = async (url, init) => new Response(init.method === 'GET' ? '<ListBucketResult/>' : '');
  assert.deepEqual(await sync.syncNow(noEtag), { ok: false, error });
  assert.equal((await sync.syncNow()).ok, true);
  assert.ok(s3.objects.has('tabstore/collections/a.json'), 'the record still counts as never uploaded');
});

test('testing the connection checks that the bucket supports conditional writes', async (t) => {
  t.after(() => (s3.conditionalWrites = 'supported'));
  const error = 'This storage doesn’t support conditional writes, which sync needs.';
  for (const support of ['refused', 'ignored']) {
    s3.objects.clear();
    s3.conditionalWrites = support;
    await assert.rejects(sync.testSyncConnection(s3.config), { message: error }, support);
  }

  s3.objects.clear();
  s3.conditionalWrites = 'supported';
  putRemote('list:a', collection('a'));
  assert.deepEqual(await sync.testSyncConnection(s3.config), { count: 1 });
  assert.deepEqual(await sync.testSyncConnection(s3.config), { count: 1 }, 'the object the test leaves behind isn’t counted');
  await sync.saveSyncConfig(s3.config);
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(Object.keys(local.items()).filter((k) => k.startsWith('list:')), ['list:a'], 'nor synced');

  s3.conditionalWrites = 'refused';
  await local.set({ 'list:b': collection('b') });
  assert.deepEqual(await sync.syncNow(), { ok: false, error });
});

test('preparing the endpoint checks the settings and asks for permission', async () => {
  const unset = { ok: false, error: 'Enter an endpoint, bucket, access key ID and secret access key.' };
  assert.deepEqual(await sync.prepareSyncEndpoint({ ...s3.config, bucket: '' }), unset);
  assert.deepEqual(await sync.prepareSyncEndpoint({ enabled: true }), unset);
  assert.deepEqual(await sync.prepareSyncEndpoint({ ...s3.config, endpoint: 'ftp://example.com' }), { ok: false, error: 'The endpoint must start with https://' });
  assert.deepEqual(permission.calls, []);
  assert.deepEqual(await sync.prepareSyncEndpoint(s3.config), { ok: true });
  assert.deepEqual(permission.calls, [['request', { origins: ['http://127.0.0.1/*'] }]], 'Chromium is asked for the origin alone');
  permission.granted = false;
  const refused = { ok: false, error: `Permission to sync with ${s3.config.endpoint} was not granted.` };
  assert.deepEqual(await sync.prepareSyncEndpoint(s3.config), refused);
  permission.error = new Error('The prompt was dismissed.');
  assert.deepEqual(await sync.prepareSyncEndpoint(s3.config), { ok: false, error: 'The prompt was dismissed.' });
  permission.error = new Error('');
  assert.deepEqual(await sync.prepareSyncEndpoint(s3.config), refused);
  permission.error = null;
  assert.equal(await sync.hasEndpointPermission('not a url'), false);

  // Without a permissions API there is nothing to ask for.
  const { permissions } = globalThis.browser;
  try {
    globalThis.browser.permissions = { contains: permissions.contains };
    sync.initBackgroundSync();
    delete globalThis.browser.permissions;
    sync.initBackgroundSync();
    await passesDone();
    assert.deepEqual(await sync.prepareSyncEndpoint(s3.config), { ok: true });
    assert.equal(await sync.hasEndpointPermission(s3.config.endpoint), true);
  } finally {
    globalThis.browser.permissions = permissions;
  }

  await local.set({ 'list:a': collection('a') });
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(await sync.testSyncConnection(s3.config), { count: 1 });
});

test('on Firefox, preparing the endpoint falls back only when data_collection is unsupported', () => {
  const syncUrl = new URL('../src/lib/sync.js', import.meta.url).href;
  const script = `
    const calls = [];
    let err = null;
    globalThis.browser = {
      runtime: { getBrowserInfo: async () => ({ name: 'Firefox' }) },
      permissions: {
        request: async (perms) => {
          calls.push(perms);
          if (err && perms.data_collection) throw err;
          return true;
        },
      },
    };
    const { prepareSyncEndpoint } = await import(${JSON.stringify(syncUrl)});
    const cfg = { endpoint: 'https://s3.example.com', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's' };
    err = new TypeError('Property "data_collection" is unsupported');
    const fallback = await prepareSyncEndpoint(cfg);
    err = new Error('The prompt was dismissed.');
    const other = await prepareSyncEndpoint(cfg);
    console.log(JSON.stringify({ fallback, other, calls }));
  `;
  const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.deepEqual(result.fallback, { ok: true });
  assert.deepEqual(result.other, { ok: false, error: 'The prompt was dismissed.' });
  assert.deepEqual(result.calls, [
    { origins: ['https://s3.example.com/*'], data_collection: ['browsingActivity'] },
    { origins: ['https://s3.example.com/*'] },
    { origins: ['https://s3.example.com/*'], data_collection: ['browsingActivity'] },
  ]);
});

test('saving the settings keeps the interval sane, and a new bucket folder starts afresh', async () => {
  assert.equal((await sync.saveSyncConfig({ intervalMinutes: '2.6' })).intervalMinutes, 3);
  assert.equal(alarms.get('tabstore-sync-periodic').periodInMinutes, 3);
  assert.equal((await sync.saveSyncConfig({ intervalMinutes: 1 })).intervalMinutes, 1);
  assert.equal((await sync.saveSyncConfig({ intervalMinutes: 0 })).intervalMinutes, 15);
  assert.equal((await sync.saveSyncConfig({ intervalMinutes: 'often' })).intervalMinutes, 15);

  await conflictOn('list:a');
  assert.equal(await sync.enterPassphrase('correct horse'), true);
  await sync.saveSyncConfig({ folder: '/tabstore', endpoint: `${s3.config.endpoint}/` });
  assert.ok(local.items().syncState['list:a'], 'the same folder, written another way, keeps its state');
  assert.ok(local.items().syncEncryptionKey);

  await sync.saveSyncConfig({ folder: 'other/' });
  assert.deepEqual(local.items().syncState, {});
  assert.deepEqual(conflicts(), {});
  assert.equal(local.items().syncEncryptionKey, undefined);
  assert.equal((await sync.getSyncConfig()).folder, 'other/');

  await sync.saveSyncConfig({ enabled: false });
  assert.equal(alarms.has('tabstore-sync-periodic'), false);
});

test('the background script syncs on startup, on its alarm, and soon after an edit here', async (t) => {
  sync.initBackgroundSync();
  await passesDone();
  listeners.startup();
  await passesDone();
  assert.equal(lists(), 1);
  listeners.alarm({ name: 'something-else' });
  await passesDone();
  assert.equal(lists(), 1);
  listeners.alarm({ name: 'tabstore-sync-periodic' });
  await passesDone();
  assert.equal(lists(), 2);

  // Two edits in a row make one pass, once DEBOUNCE_MS has passed.
  const edited = (name) => ({ 'list:a': { newValue: collection('a', name) } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await listeners.changed(edited('One'), 'local');
  await listeners.changed(edited('Two'), 'local');
  t.mock.timers.tick(2999);
  t.mock.timers.tick(1);
  t.mock.timers.reset();
  await passesDone();
  assert.equal(lists(), 3);

  // What the pass wrote itself, other areas, unsynced keys and edits while sync is off start none.
  await local.set({ 'list:a': collection('a', 'Synced') });
  assert.equal((await sync.syncNow()).ok, true);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await listeners.changed(edited('Synced'), 'local');
  await listeners.changed(edited('Elsewhere'), 'sync');
  await listeners.changed({ favicons: { newValue: {} } }, 'local');
  t.mock.timers.tick(3000);
  t.mock.timers.reset();
  await passesDone();
  assert.equal(lists(), 4);

  // Settings edits trigger a debounced sync too.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await listeners.changed({ settings: { newValue: { keepAfterRestore: true } } }, 'local');
  t.mock.timers.tick(3000);
  t.mock.timers.reset();
  await passesDone();
  assert.equal(lists(), 5);

  await sync.saveSyncConfig({ enabled: false });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await listeners.changed({ 'list:a': { oldValue: collection('a') } }, 'local');
  t.mock.timers.tick(3000);
  t.mock.timers.reset();
  await passesDone();
  assert.equal(lists(), 5);
});

test('revoking the data collection permission turns sync off', async () => {
  sync.initBackgroundSync();
  await listeners.removed({ origins: ['https://example.com/*'] });
  assert.equal((await sync.getSyncConfig()).enabled, true);
  await listeners.removed({ data_collection: ['browsingActivity'] });
  assert.equal((await sync.getSyncConfig()).enabled, false);
  assert.equal(alarms.has('tabstore-sync-periodic'), false);
});

test('sealing a paused conflict’s bucket copy gives way to another browser writing it meanwhile', async () => {
  for (const key of ['list:a', 'list:b', 'list:c']) await conflictOn(key);
  // b and c's bucket copies change after this browser paused them.
  putRemote('list:b', collection('b', 'There again'));
  putRemote('list:c', collection('c', 'There again'));
  const paused = structuredClone(conflicts());
  assert.equal(await sync.enterPassphrase('correct horse'), true);
  // The other browser rewrites a just before it is sealed, rewrites b between this browser's
  // listing and its read, and empties c out of the folder.
  beforeRequest = (method, name) => {
    if (method === 'PUT' && name === objectName('list:a')) putRemote('list:a', collection('a', 'There, later'));
    if (method === 'GET' && name === objectName('list:b')) putRemote('list:b', collection('b', 'There, later'));
    if (method === 'GET' && name === objectName('list:c')) s3.objects.delete(name);
  };
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(conflicts(), paused);
  assert.equal(remoteRecord('list:a').data.name, 'There, later');
  assert.equal(remoteRecord('list:b').data.name, 'There, later');
  assert.equal(remoteRecord('list:c'), undefined);

  beforeRequest = () => {};
  assert.equal((await sync.syncNow()).ok, true);
  for (const key of ['list:a', 'list:b']) assert.equal(remoteRecord(key).v, 2, `${key} is sealed on the next pass`);
  assert.deepEqual(conflicts(), paused);
});

test('cached favicons of tabs no longer saved are dropped once a pass or a resolution removes them', async () => {
  const icon = 'data:image/png;base64,iVBORw0KGgo=';
  const cache = (...ids) => ({ byUrl: Object.fromEntries(ids.map((id) => [`https://example.com/${id}`, 'i1'])), icons: { i1: icon } });
  await local.set({ 'list:a': collection('a'), 'list:b': collection('b'), favicons: cache('a', 'b', 'unsaved') });
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(local.items().favicons, cache('a', 'b', 'unsaved'), 'a pass that changes nothing here leaves the cache');

  putRemote('list:a', null);
  assert.equal((await sync.syncNow()).ok, true);
  const pruned = local.items().favicons;
  assert.deepEqual(Object.keys(pruned.byUrl), ['https://example.com/b']);
  assert.equal(lookupFavicon(pruned, 'https://example.com/b'), icon);
  assert.equal(Object.keys(pruned.icons).length, 1);

  await conflictOn('list:b');
  const here = collection('b', 'Here');
  await local.set({ 'list:b': { ...here, tabs: [{ ...here.tabs[0], url: 'https://example.com/b-here' }] }, favicons: cache('b-here') });
  assert.equal((await resolve('list:b', 'remote')).ok, true);
  assert.equal(local.items().favicons, undefined, 'the other browser’s copy has another tab');
});

test('settings sync two-way, encrypt with the passphrase, and resolve conflicts without Keep both', async () => {
  await local.set({ settings: { keepAfterRestore: true, excludedSites: ['example.com'] } });
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(remoteRecord('settings').data, { keepAfterRestore: true, excludedSites: ['example.com'] });

  // Turning encryption on seals settings.json in the bucket.
  assert.equal(await sync.enterPassphrase('correct horse'), true);
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(remoteRecord('settings').v, 2);
  assert.doesNotMatch(remoteBody('settings'), /example\.com/);

  // Another browser edits settings while this browser also edits them -> conflict.
  const key = await unlockMarker(s3.objects.get(MARKER).body, 'correct horse');
  const remoteSettings = { keepAfterRestore: false, excludedSites: ['other.test'] };
  putRemote('settings', null, await sealRecord(key, 'settings', encodeRecord(remoteSettings)));
  await local.set({ settings: { keepAfterRestore: true, excludedSites: ['here.test'] } });
  assert.equal((await sync.syncNow()).ok, true);
  assert.ok(conflicts().settings);
  assert.deepEqual(conflicts().settings.local, { keepAfterRestore: true, excludedSites: ['here.test'] });
  assert.deepEqual(conflicts().settings.remote, remoteSettings);

  // Resolving with 'remote' applies the other browser's settings.
  assert.equal((await resolve('settings', 'remote')).ok, true);
  assert.equal(conflicts().settings, undefined);
  assert.deepEqual(local.items().settings, remoteSettings);
});
