// The sync engine (sync.js) in Node, against in-memory browser storage and the S3 mock. The other
// browser is played by writing to the bucket directly. test/browser/sync.test.js runs real browsers.
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { md5, startS3Mock } from './s3-mock.js';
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
globalThis.browser = {
  storage: { local, session, onChanged: { addListener() {} } },
  alarms: {
    onAlarm: { addListener() {} },
    get: async (name) => alarms.get(name),
    create: async (name, info) => alarms.set(name, { name, ...info }),
    clear: async (name) => alarms.delete(name),
  },
  permissions: { contains: async () => true, request: async () => true, onRemoved: { addListener() {} } },
  runtime: { onStartup: { addListener() {} } },
};
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => io(() => realFetch(url, init));

const sync = await import('../src/lib/sync.js');
const s3 = await startS3Mock();
after(() => s3.close());

beforeEach(async () => {
  Object.assign(cut, { at: 0, after: false });
  local.reset();
  session.reset();
  s3.objects.clear();
  await sync.saveSyncConfig(s3.config);
});

const collection = (id, name = id) => ({ id, name, createdAt: 1, updatedAt: 1, tabs: [{ id: 't1', url: `https://example.com/${id}`, title: name }] });
const objectName = (key) => `tabstore/${key.startsWith('folder:') ? 'folders' : 'collections'}/${key.split(':')[1]}.json`;
// Another browser writing a record (null: a tombstone) to the bucket.
function putRemote(key, record) {
  const body = encodeRecord(record);
  s3.objects.set(objectName(key), { body, etag: md5(body) });
}
const remoteRecord = (key) => {
  const body = s3.objects.get(objectName(key))?.body;
  return body && JSON.parse(body);
};

async function snapshot() {
  const items = structuredClone(local.items());
  delete items.syncStatus;
  for (const conflict of Object.values(items.syncConflicts ?? {})) delete conflict.detectedAt;
  return { items, bucket: Object.fromEntries([...s3.objects].map(([k, { body }]) => [k, body])) };
}

// Synced records, then edits, deletions and additions on both sides since.
async function changedOnBothSides() {
  const synced = ['keep', 'edit-here', 'edit-there', 'delete-here', 'delete-there', 'conflict', 'wiped-there', 'wiped-both'];
  await local.set(Object.fromEntries(synced.map((id) => [`list:${id}`, collection(id)])));
  await local.set({ 'folder:f1': { id: 'f1', name: 'Work', parentId: null, createdAt: 1, updatedAt: 1 } });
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

test('a pass applies changes from both sides, and a second pass changes nothing', async () => {
  await changedOnBothSides();
  assert.equal((await sync.syncNow()).ok, true);

  const { items } = await snapshot();
  assert.equal(items['list:edit-there'].name, 'Edited there');
  assert.equal(items['list:conflict'].name, 'Here');
  assert.deepEqual(items['list:new-there'], collection('new-there'));
  assert.equal(items['list:delete-there'], undefined);
  assert.deepEqual(Object.keys(items.syncConflicts), ['list:conflict']);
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
