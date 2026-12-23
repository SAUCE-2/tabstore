// End-to-end S3 sync and conflict resolution in real browsers against a local S3-compatible mock.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startS3Mock } from '../s3-mock.js';
import { createBrowserPool, inExtension, openTabStore, until } from './harness.js';

const pool = createBrowserPool(2);
after(() => pool.close());

async function setupPair(t) {
  const s3 = await startS3Mock();
  t.after(() => s3.close());
  const [a, b] = await Promise.all([pool.acquire(t), pool.acquire(t)]);
  return { s3, a, b, pageA: a.control, pageB: b.control };
}

async function setupOne(t, { withS3 = false } = {}) {
  const s3 = withS3 ? await startS3Mock() : null;
  if (s3) t.after(() => s3.close());
  const env = await pool.acquire(t);
  return { env, page: env.control, s3 };
}

const configureSync = (page, config) =>
  inExtension(page, async (_, cfg) => (await import('/lib/sync.js')).saveSyncConfig(cfg), config);

const runSync = (page) =>
  inExtension(page, async () => (await import('/lib/sync.js')).syncNow());

const getCollections = (page) => inExtension(page, ({ store }) => store.getCollections());

const getTree = (page) => inExtension(page, ({ store }) => store.getTree());

const putCollection = (page, collection) =>
  inExtension(page, ({ store }, c) => store.putCollections([c]), collection);

const deleteCollection = (page, id) =>
  inExtension(page, ({ store }, id) => store.deleteCollections([id]), id);

const putFolders = (page, folders) =>
  inExtension(page, ({ store }, list) => store.putFolders(list), folders);

const deleteFolderInTree = (page, id) =>
  inExtension(
    page,
    async ({ store }, folderId) => {
      const { deleteFolder } = await import('/lib/collections.js');
      await store.updateTree((all) => deleteFolder(all.folders, all.collections, folderId));
    },
    id,
  );

test('two browsers sync collections, edits and deletions through S3', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);

  const col = {
    id: 'col-1',
    name: 'Work',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    tabs: [{ id: 't1', url: 'https://example.com/a', title: 'Alpha' }],
  };
  await putCollection(pageA, col);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal(s3.objects.has('tabstore/collections/col-1.json'), true);

  assert.equal((await runSync(pageB)).ok, true);
  await until(async () => (await getCollections(pageB)).length === 1, 'collection synced to B');
  assert.equal((await getCollections(pageB))[0].name, 'Work');

  // Edit on B, sync to A.
  await putCollection(pageB, { ...col, name: 'Work (renamed)', updatedAt: 1_700_000_001_000 });
  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await getCollections(pageA))[0].name, 'Work (renamed)');

  // Delete on A (writes tombstone), sync to B.
  await deleteCollection(pageA, 'col-1');
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await getCollections(pageB)).length, 0);
});

test('conflicting edits pause the collection and can be resolved side-by-side', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);

  const base = {
    id: 'col-conflict',
    name: 'Reading',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    tabs: [{ id: 't1', url: 'https://example.com/1', title: 'One' }],
  };
  await putCollection(pageA, base);
  await runSync(pageA);
  await runSync(pageB);

  // Both browsers edit the same collection differently before syncing.
  await putCollection(pageA, {
    ...base,
    name: 'Reading from A',
    tabs: [...base.tabs, { id: 't2', url: 'https://example.com/a', title: 'From A' }],
  });
  await putCollection(pageB, {
    ...base,
    name: 'Reading from B',
    tabs: [...base.tabs, { id: 't3', url: 'https://example.com/b', title: 'From B' }],
  });

  await runSync(pageA);
  await runSync(pageB);

  // Browser B should show the conflict banner and side-by-side dialogue.
  await pageB.waitForSelector('#sync-banner:not([hidden])');
  await pageB.click('#open-conflicts');
  await pageB.waitForSelector('#conflict-dialog[open]');

  const dialogText = await pageB.$eval('#conflict-dialog', (el) => el.textContent);
  assert.match(dialogText, /Reading from B/);
  assert.match(dialogText, /Reading from A/);

  // Resolve by keeping both; B gets A's copy plus B's as a new collection, and A receives the copy.
  await pageB.click('#conflict-dialog [data-choice="both"]');
  await until(async () => pageB.$eval('#sync-banner', (el) => el.hidden), 'conflict banner hidden');

  const colsB = await getCollections(pageB);
  assert.equal(colsB.length, 2);
  assert.deepEqual(colsB.map((c) => c.name).sort(), ['Reading from A', 'Reading from B (copy)']);

  // The banner hides before resolveConflict's own sync has uploaded the copy; syncs are serialised,
  // so one more pass on B waits for that upload.
  await runSync(pageB);
  await runSync(pageA);
  const colsA = await getCollections(pageA);
  assert.equal(colsA.length, 2);
  assert.deepEqual(colsA.map((c) => c.name).sort(), ['Reading from A', 'Reading from B (copy)']);
});

test('a sync waits for an edit in progress before it applies a change from the bucket', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);

  const base = {
    id: 'col-locked',
    name: 'Before',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    tabs: [{ id: 't1', url: 'https://example.com/1', title: 'One' }],
  };
  await putCollection(pageA, base);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);
  await putCollection(pageB, { ...base, name: 'Renamed on B', updatedAt: 1_700_000_001_000 });
  assert.equal((await runSync(pageB)).ok, true);

  // A holds the lock every edit holds (as updateCollection does) while it syncs. The sync can
  // list and fetch, but must then queue for the lock and not write the collection until the edit
  // is done. A sync that finishes first used the wrong lock.
  const { queued, during, result, after } = await inExtension(
    pageA,
    async ({ store }, id) => {
      const { syncNow } = await import('/lib/sync.js');
      let release;
      await new Promise((granted) =>
        navigator.locks.request(store.TREE_LOCK, () => {
          granted();
          return new Promise((r) => (release = r));
        }),
      );
      let finished = false;
      const sync = syncNow().finally(() => (finished = true));
      const waiting = async () => (await navigator.locks.query()).pending.some((l) => l.name === store.TREE_LOCK);
      while (!finished && !(await waiting())) await new Promise((r) => setTimeout(r, 20));
      const queued = !finished;
      const during = (await store.getCollection(id)).name;
      release();
      const result = await sync;
      return { queued, during, result, after: (await store.getCollection(id)).name };
    },
    base.id,
  );
  assert.ok(queued, 'the sync queued for the tree lock');
  assert.equal(during, 'Before');
  assert.equal(result.ok, true);
  assert.equal(after, 'Renamed on B');
});

test('the periodic sync alarm follows the settings without restarting its interval', async (t) => {
  const { page } = await setupOne(t);
  const alarm = () => inExtension(page, ({ api }) => api.alarms.get('tabstore-sync-periodic'));
  // Saving the settings never contacts the bucket, so the endpoint needn't exist.
  const config = { enabled: true, endpoint: 'https://s3.example.com', region: 'auto', bucket: 'b', folder: 'tabstore/', accessKeyId: 'k', secretAccessKey: 's', intervalMinutes: 15 };

  await configureSync(page, config);
  const first = await alarm();
  assert.equal(first.periodInMinutes, 15);

  // The background script runs this each time it wakes; the same settings keep the same alarm.
  await new Promise((r) => setTimeout(r, 50));
  await configureSync(page, config);
  assert.equal((await alarm()).scheduledTime, first.scheduledTime);

  await configureSync(page, { ...config, intervalMinutes: 30 });
  assert.equal((await alarm()).periodInMinutes, 30);

  await configureSync(page, { ...config, enabled: false });
  assert.ok(!(await alarm()), 'no alarm while sync is off');
});

test('the options page shows sync settings and runs Sync now', async (t) => {
  const { env, s3 } = await setupOne(t, { withS3: true });

  const options = await openTabStore(env.browser, env.optionsUrl);
  await configureSync(options, s3.config);
  await until(async () => (await options.$eval('#sync-bucket', (el) => el.value)) === s3.config.bucket, 'sync fields populated');

  await options.click('#sync-now');
  await until(async () => /Last synced/.test(await options.$eval('#sync-status', (el) => el.textContent)), 'last synced status');
});

const enterPassphrase = (page, passphrase, options) =>
  inExtension(page, async (_, [p, o]) => {
    const sync = await import('/lib/sync.js');
    try {
      return { created: await sync.enterPassphrase(p, o ?? {}) };
    } catch (error) {
      return { error: error.message };
    }
  }, [passphrase, options]);

test('encrypting an existing folder re-uploads every record sealed, and the other browser needs the passphrase', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);

  const col = (id, name) => ({ id, name, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, tabs: [{ id: 't1', url: `https://example.com/${id}`, title: `Secret ${name}` }] });
  await putCollection(pageA, col('kept', 'Kept'));
  await putCollection(pageA, col('gone', 'Gone'));
  assert.equal((await runSync(pageA)).ok, true);
  await deleteCollection(pageA, 'gone');
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);
  assert.match(s3.objects.get('tabstore/collections/kept.json').body, /Secret Kept/);

  // A paused conflict on A: its bucket copy (B's) is sealed too, without resolving it.
  await putCollection(pageA, col('conf', 'Conf'));
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);
  await putCollection(pageA, col('conf', 'Conf A'));
  await putCollection(pageB, col('conf', 'Conf B'));
  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await runSync(pageA)).ok, true);
  const conflicts = () => inExtension(pageA, async () => (await import('/lib/sync.js')).getSyncConflicts());
  assert.deepEqual(Object.keys(await conflicts()), ['list:conf']);
  // B changes the bucket copy again, so the conflict's remembered copy is out of date.
  await putCollection(pageB, col('conf', 'Conf B again'));
  assert.equal((await runSync(pageB)).ok, true);

  assert.deepEqual(await enterPassphrase(pageA, 'correct horse'), { created: true });
  assert.equal((await runSync(pageA)).ok, true);
  assert.ok(s3.objects.has('tabstore/encryption.json'));
  for (const [key, { body }] of s3.objects) {
    if (key.startsWith('tabstore/collections/')) assert.equal(JSON.parse(body).v, 2, `${key} is sealed`);
    assert.doesNotMatch(body, /Secret|example\.com/, `${key} hides the collection`);
  }
  assert.deepEqual(Object.keys(await conflicts()), ['list:conf'], 'the conflict is still paused');

  // B has no key yet: it stops instead of reading or writing, and keeps its own edit.
  await putCollection(pageB, { ...col('kept', 'Kept'), name: 'Edited on B', updatedAt: 1_700_000_002_000 });
  const locked = await runSync(pageB);
  assert.equal(locked.ok, false);
  assert.match(locked.error, /encrypted\. Enter the passphrase/);
  assert.doesNotMatch(s3.objects.get('tabstore/collections/kept.json').body, /Edited on B/);

  assert.match((await enterPassphrase(pageB, 'wrong horse')).error, /Wrong passphrase/);
  assert.deepEqual(await enterPassphrase(pageB, 'correct horse', { untilBrowserCloses: true }), { created: false });
  assert.equal((await runSync(pageB)).ok, true);
  assert.doesNotMatch(s3.objects.get('tabstore/collections/kept.json').body, /Edited on B/);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await getCollections(pageA)).find((c) => c.id === 'kept').name, 'Edited on B');
  const keyPlace = await inExtension(pageB, async ({ api }) => ({
    session: Boolean((await api.storage.session.get('syncEncryptionKey')).syncEncryptionKey),
    local: Boolean((await api.storage.local.get('syncEncryptionKey')).syncEncryptionKey),
  }));
  assert.deepEqual(keyPlace, { session: true, local: false });

  // A browser holding a key never falls back to uploading unencrypted.
  s3.objects.delete('tabstore/encryption.json');
  await putCollection(pageA, { ...col('kept', 'Kept'), name: 'After the marker went', updatedAt: 1_700_000_003_000 });
  const missing = await runSync(pageA);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /encryption settings \(encryption\.json\) are missing/);
  assert.doesNotMatch(s3.objects.get('tabstore/collections/kept.json').body, /After the marker went/);
  // Nor once it forgets the key, or after switching to another folder and back.
  await inExtension(pageA, async () => (await import('/lib/sync.js')).forgetPassphrase());
  await configureSync(pageA, { ...s3.config, folder: 'other/' });
  await configureSync(pageA, { ...s3.config, endpoint: `${s3.config.endpoint}/` });
  assert.match((await runSync(pageA)).error, /encryption settings \(encryption\.json\) are missing/);
  assert.doesNotMatch(s3.objects.get('tabstore/collections/kept.json').body, /After the marker went/);
  // A new marker would strand the sealed records, so it isn't made while they are there.
  assert.match((await enterPassphrase(pageA, 'correct horse')).error, /are missing\. Restore them/);
  assert.ok(!s3.objects.has('tabstore/encryption.json'));
});

test('the options page turns encryption on and unlocks it', async (t) => {
  const { env, page, s3 } = await setupOne(t, { withS3: true });

  // Saved before Options opens, as reloading never finishes in Firefox over WebDriver BiDi.
  await configureSync(page, s3.config);
  const options = await openTabStore(env.browser, env.optionsUrl);
  const state = () => options.$eval('#encryption-state', (el) => el.textContent);
  await until(async () => (await state()) === 'Not encrypted', 'not encrypted state');

  await options.type('#encryption-passphrase', 'correct horse');
  await options.type('#encryption-confirm', 'not the same');
  await options.click('#encryption-submit');
  await until(async () => /don’t match/.test(await state()), 'mismatch error');
  assert.ok(!s3.objects.has('tabstore/encryption.json'));

  await options.$eval('#encryption-confirm', (el) => (el.value = ''));
  await options.type('#encryption-confirm', 'correct horse');
  await options.click('#encryption-submit');
  await until(async () => (await state()) === 'Encrypted', 'encrypted state');
  assert.ok(s3.objects.has('tabstore/encryption.json'));

  await options.click('#encryption-forget');
  await until(async () => (await state()) === 'Encrypted, locked', 'locked state');
  assert.equal(await options.$eval('#encryption-confirm-label', (el) => el.hidden), true);
  assert.equal(await options.$eval('#encryption-submit', (el) => el.textContent), 'Unlock');
  await options.type('#encryption-passphrase', 'correct horse');
  await options.click('#encryption-submit');
  await until(async () => (await state()) === 'Encrypted', 'unlocked again');
});

test('two browsers sync nested folders, collections in folders, moves and deletions through S3', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);

  const outer = { id: 'f-outer', name: 'Work', parentId: null, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 };
  const inner = { id: 'f-inner', name: 'Projects', parentId: 'f-outer', createdAt: 1_700_000_000_100, updatedAt: 1_700_000_000_100 };
  const col = {
    id: 'col-in-folder',
    name: 'Specs',
    folderId: 'f-inner',
    createdAt: 1_700_000_000_200,
    updatedAt: 1_700_000_000_200,
    tabs: [{ id: 't1', url: 'https://example.com/spec', title: 'Spec' }],
  };

  await putFolders(pageA, [outer, inner]);
  await putCollection(pageA, col);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal(s3.objects.has('tabstore/folders/f-outer.json'), true);
  assert.equal(s3.objects.has('tabstore/folders/f-inner.json'), true);
  assert.equal(s3.objects.has('tabstore/collections/col-in-folder.json'), true);

  assert.equal((await runSync(pageB)).ok, true);
  await until(async () => (await getTree(pageB)).folders.length === 2, 'folders synced to B');
  const treeB = await getTree(pageB);
  assert.deepEqual(
    treeB.folders.map((f) => [f.id, f.name, f.parentId]).sort(),
    [
      ['f-inner', 'Projects', 'f-outer'],
      ['f-outer', 'Work', null],
    ],
  );
  assert.equal(treeB.collections[0].folderId, 'f-inner');

  // Rename and re-parent on B, sync back to A.
  await putFolders(pageB, [{ ...inner, name: 'Active projects', parentId: null, updatedAt: 1_700_000_001_000 }]);
  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await runSync(pageA)).ok, true);
  const movedOnA = (await getTree(pageA)).folders.find((f) => f.id === 'f-inner');
  assert.equal(movedOnA.name, 'Active projects');
  assert.equal(movedOnA.parentId, null);

  // Delete the inner folder on A (moves its collection to top level and writes a folder tombstone), sync to B.
  await deleteFolderInTree(pageA, 'f-inner');
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal(JSON.parse(s3.objects.get('tabstore/folders/f-inner.json').body).deleted, true);
  assert.equal((await runSync(pageB)).ok, true);
  const afterDeleteB = await getTree(pageB);
  assert.deepEqual(afterDeleteB.folders.map((f) => f.id), ['f-outer']);
  assert.equal(afterDeleteB.collections[0].folderId, null);
});

test('conflicting folder edits show side-by-side in the dialogue and resolve cleanly', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);

  const parentA = { id: 'p-a', name: 'Work', parentId: null, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 };
  const parentB = { id: 'p-b', name: 'Personal', parentId: null, createdAt: 1_700_000_000_100, updatedAt: 1_700_000_000_100 };
  const baseFolder = { id: 'f-conf', name: 'Notes', parentId: null, createdAt: 1_700_000_000_200, updatedAt: 1_700_000_000_200 };
  const childCol = {
    id: 'c-child',
    name: 'Links',
    folderId: 'f-conf',
    createdAt: 1_700_000_000_300,
    updatedAt: 1_700_000_000_300,
    tabs: [{ id: 't1', url: 'https://example.com/1', title: 'One' }],
  };

  await putFolders(pageA, [parentA, parentB, baseFolder]);
  await putCollection(pageA, childCol);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);

  // Both browsers rename and move the same folder differently.
  await putFolders(pageA, [{ ...baseFolder, name: 'Notes from A', parentId: 'p-a', updatedAt: 1_700_000_001_000 }]);
  await putFolders(pageB, [{ ...baseFolder, name: 'Notes from B', parentId: 'p-b', updatedAt: 1_700_000_002_000 }]);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);

  await pageB.waitForSelector('#sync-banner:not([hidden])');
  const bannerText = await pageB.$eval('#sync-banner', (el) => el.textContent);
  assert.match(bannerText, /1 folder paused with a sync conflict/);

  await pageB.click('#open-conflicts');
  await pageB.waitForSelector('#conflict-dialog[open]');
  const dialogText = await pageB.$eval('#conflict-dialog', (el) => el.textContent);
  assert.match(dialogText, /Notes from B · Folder/);
  assert.match(dialogText, /Personal/);
  assert.match(dialogText, /Notes from A · Folder/);
  assert.match(dialogText, /Work/);
  assert.doesNotMatch(dialogText, /\btabs?\b/);

  // Resolve with "Keep both": keeps A's folder (with its child collection) and copies B's as a folder, not a collection.
  await pageB.click('#conflict-dialog [data-choice="both"]');
  await until(async () => pageB.$eval('#sync-banner', (el) => el.hidden), 'folder conflict banner hidden');

  const treeB = await getTree(pageB);
  assert.equal(treeB.collections.length, 1, 'no bogus collection created from the copied folder');
  assert.equal(treeB.collections[0].folderId, 'f-conf', 'child collection stays in the original folder');
  const originalB = treeB.folders.find((f) => f.id === 'f-conf');
  const copyB = treeB.folders.find((f) => f.name === 'Notes from B (copy)');
  assert.equal(originalB.name, 'Notes from A');
  assert.equal(originalB.parentId, 'p-a');
  assert.ok(copyB, 'copied folder created under folder:*');
  assert.equal(copyB.parentId, 'p-b');

  // Sync the copied folder to A.
  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await runSync(pageA)).ok, true);
  const treeA = await getTree(pageA);
  assert.equal(treeA.collections.length, 1);
  assert.ok(treeA.folders.some((f) => f.id === copyB.id && f.name === 'Notes from B (copy)' && f.parentId === 'p-b'));

  // Resolve a second folder conflict with "Keep this browser's" (local) alongside a collection conflict to check the combined banner.
  await putFolders(pageA, [{ ...originalB, name: 'A again', updatedAt: 1_700_000_003_000 }]);
  await putFolders(pageB, [{ ...originalB, name: 'B wins', updatedAt: 1_700_000_004_000 }]);
  await putCollection(pageA, { ...childCol, name: 'Links A', updatedAt: 1_700_000_003_000 });
  await putCollection(pageB, { ...childCol, name: 'Links B', updatedAt: 1_700_000_004_000 });
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);

  // Sync stores each conflict as it finds it, so the banner names one before it names both.
  const bothPaused = /1 collection and 1 folder paused with a sync conflict/;
  await until(async () => bothPaused.test(await pageB.$eval('#sync-banner', (el) => el.textContent)), 'both conflicts in the banner');

  await pageB.click('#open-conflicts');
  await pageB.waitForSelector('#conflict-dialog[open]');
  await pageB.click('#conflict-dialog [data-key="folder:f-conf"] [data-choice="local"]');
  await until(async () => !(await pageB.$('#conflict-dialog [data-key="folder:f-conf"]')), 'folder conflict removed from dialogue');
  await pageB.click('#conflict-dialog [data-key="list:c-child"] [data-choice="remote"]');
  await until(async () => pageB.$eval('#sync-banner', (el) => el.hidden), 'both conflicts resolved');

  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await getTree(pageA)).folders.find((f) => f.id === 'f-conf').name, 'B wins');
  assert.equal((await getTree(pageB)).collections.find((c) => c.id === 'c-child').name, 'Links A');
});

test('encrypted sync seals folders and decrypts folder changes across browsers', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);

  const folder = { id: 'f-secret', name: 'Private Folder', parentId: null, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 };
  const nested = { id: 'f-nested', name: 'Sub Folder', parentId: 'f-secret', createdAt: 1_700_000_000_100, updatedAt: 1_700_000_000_100 };
  await putFolders(pageA, [folder, nested]);
  assert.equal((await runSync(pageA)).ok, true);
  assert.match(s3.objects.get('tabstore/folders/f-secret.json').body, /Private Folder/);

  // Turn encryption on: existing folders are re-uploaded sealed and hide their names.
  assert.deepEqual(await enterPassphrase(pageA, 'correct horse'), { created: true });
  assert.equal((await runSync(pageA)).ok, true);
  for (const [key, { body }] of s3.objects) {
    if (key.startsWith('tabstore/folders/')) assert.equal(JSON.parse(body).v, 2, `${key} is sealed`);
    assert.doesNotMatch(body, /Private Folder|Sub Folder/, `${key} hides folder names`);
  }

  // B cannot sync folders until unlocked with the passphrase.
  assert.equal((await runSync(pageB)).ok, false);
  assert.equal((await getTree(pageB)).folders.length, 0);

  assert.deepEqual(await enterPassphrase(pageB, 'correct horse'), { created: false });
  assert.equal((await runSync(pageB)).ok, true);
  const treeB = await getTree(pageB);
  assert.deepEqual(
    treeB.folders.map((f) => [f.id, f.name, f.parentId]).sort(),
    [
      ['f-nested', 'Sub Folder', 'f-secret'],
      ['f-secret', 'Private Folder', null],
    ],
  );

  // An edit to a folder on B uploads sealed and decrypts on A.
  await putFolders(pageB, [{ ...nested, name: 'Renamed Secret Sub', updatedAt: 1_700_000_001_000 }]);
  assert.equal((await runSync(pageB)).ok, true);
  const sealedBody = s3.objects.get('tabstore/folders/f-nested.json').body;
  assert.equal(JSON.parse(sealedBody).v, 2);
  assert.doesNotMatch(sealedBody, /Renamed Secret Sub/);

  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await getTree(pageA)).folders.find((f) => f.id === 'f-nested').name, 'Renamed Secret Sub');
});

test('missing endpoint permission is detected and reported cleanly in Chromium and Firefox', async (t) => {
  const { page } = await setupOne(t);
  const config = {
    enabled: true,
    endpoint: 'https://ungranted.example.com',
    region: 'auto',
    bucket: 'tabstore-test',
    folder: 'tabstore/',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
    intervalMinutes: 15,
  };
  await configureSync(page, config);

  const { granted, result } = await inExtension(page, async (_, endpoint) => {
    const sync = await import('/lib/sync.js');
    const granted = await sync.hasEndpointPermission(endpoint);
    const result = await sync.syncNow(() => Promise.reject(new TypeError('Failed to fetch')));
    return { granted, result };
  }, config.endpoint);

  assert.equal(granted, false);
  assert.equal(result.ok, false);
  assert.match(result.error, /Permission to sync with https:\/\/ungranted\.example\.com is missing/);
});

test('the banner offers Retry after a failed sync, and a conflict being resolved disables its choices', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  const banner = () => pageA.$eval('#sync-banner', (el) => ({ hidden: el.hidden, error: el.classList.contains('is-error'), text: el.textContent }));

  await configureSync(pageA, { ...s3.config, bucket: 'missing-bucket' });
  assert.equal((await runSync(pageA)).ok, false);
  await until(async () => (await banner()).error && !(await banner()).hidden, 'error banner');
  assert.match((await banner()).text, /Sync error: The bucket doesn’t exist/);
  assert.ok(await pageA.$('#sync-options'));
  await configureSync(pageA, s3.config);
  await pageA.click('#retry-sync');
  await until(async () => (await banner()).hidden, 'banner hidden once Retry succeeds');

  await configureSync(pageB, s3.config);
  const base = { id: 'col-held', name: 'Base', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, tabs: [{ id: 't1', url: 'https://example.com/1', title: 'One' }] };
  await putCollection(pageA, base);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);
  await putCollection(pageA, { ...base, name: 'From A' });
  await putCollection(pageB, { ...base, name: 'From B' });
  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await runSync(pageA)).ok, true);
  await until(async () => /1 collection paused/.test((await banner()).text), 'conflict banner');
  assert.equal((await banner()).error, false);

  await pageA.click('#open-conflicts');
  await pageA.waitForSelector('#conflict-dialog[open]');
  // A pass in progress holds the sync lock, so the resolution waits behind it.
  await inExtension(pageA, () => new Promise((granted) => navigator.locks.request('tabstore-sync', () => {
    granted();
    return new Promise((release) => (globalThis.releaseSync = release));
  })));
  await pageA.click('#conflict-dialog [data-choice="local"]');
  const choices = () => pageA.$$eval('#conflict-dialog [data-choice]', (els) => els.map((el) => el.disabled));
  await until(async () => (await choices()).every(Boolean), 'choices disabled while resolving');
  assert.equal((await choices()).length, 3);
  await inExtension(pageA, () => globalThis.releaseSync());
  await until(async () => (await banner()).hidden, 'conflict resolved');
  assert.equal(await pageA.$eval('#conflict-dialog', (el) => el.open), false);
  // The banner hides once the conflict clears from storage, before resolveConflict's own upload
  // finishes; wait for its sync lock to release so the bucket holds A's copy.
  await inExtension(pageA, () => navigator.locks.request('tabstore-sync', () => {}));
  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await getCollections(pageB))[0].name, 'From A');
});

// A real click, which a closed dialogue can't take, on the page brought to the front.
async function click(page, selector) {
  await inExtension(page, async ({ api }) => api.tabs.update((await api.tabs.getCurrent()).id, { active: true }));
  await page.waitForSelector(selector, { visible: true });
  await page.click(selector);
}

test('a choice in a second TabStore page waits for the conflict to be shown again when it has changed', async (t) => {
  const { s3, a, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);
  const base = { id: 'col-twice', name: 'Base', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, tabs: [{ id: 't1', url: 'https://example.com/1', title: 'One' }] };
  await putCollection(pageA, base);
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);
  await putCollection(pageB, { ...base, name: 'From B' });
  await putCollection(pageA, { ...base, name: 'From A' });
  assert.equal((await runSync(pageB)).ok, true);
  assert.equal((await runSync(pageA)).ok, true);

  const secondA = await openTabStore(a.browser, a.pageUrl);
  const pages = [pageA, secondA];
  for (const page of pages) {
    await until(async () => page.$('#open-conflicts'), 'conflict banner');
    await click(page, '#open-conflicts');
    await page.waitForSelector('#conflict-dialog[open]');
  }
  // B adds a tab to its copy, which neither page of A shows.
  const newer = { ...base, name: 'From B', tabs: [...base.tabs, { id: 't2', url: 'https://example.com/2', title: 'Two' }] };
  await putCollection(pageB, newer);
  assert.equal((await runSync(pageB)).ok, true);

  // Both pages choose while a pass in progress holds the sync lock.
  await inExtension(pageA, () => new Promise((granted) => navigator.locks.request('tabstore-sync', () => {
    granted();
    return new Promise((release) => (globalThis.releaseSync = release));
  })));
  for (const page of pages) {
    await click(page, '#conflict-dialog [data-choice="local"]');
    await until(async () => page.$eval('#conflict-dialog [data-choice="local"]', (el) => el.disabled), 'the choice to wait for the lock');
  }
  await inExtension(pageA, () => globalThis.releaseSync());

  await secondA.waitForSelector('#conflict-dialog[open] .conflict-changed', { visible: true, timeout: 5000 });
  assert.match(await secondA.$eval('#conflict-dialog', (el) => el.innerText), /From B · 2 tabs/, 'it shows the current conflict');
  assert.equal(await pageA.$('.conflict-changed'), null);
  assert.equal((await runSync(pageB)).ok, true);
  assert.deepEqual(await getCollections(pageB), [newer], 'B keeps its new tab');

  await click(secondA, '#conflict-dialog [data-choice="remote"]');
  await until(async () => secondA.$eval('#sync-banner', (el) => el.hidden), 'conflict resolved');
  assert.deepEqual(await getCollections(pageA), [newer]);
});

// Pauses these collections on A, each edited differently on B, and opens the conflict dialogue there.
async function pauseCollections({ s3, pageA, pageB }, ids) {
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);
  const make = (id, name) => ({ id, name, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, tabs: [{ id: `${id}-t`, url: `https://example.com/${id}`, title: id }] });
  for (const id of ids) await putCollection(pageA, make(id, 'Base'));
  for (const page of [pageA, pageB]) assert.equal((await runSync(page)).ok, true);
  for (const id of ids) {
    await putCollection(pageB, make(id, `${id} from B`));
    await putCollection(pageA, make(id, `${id} from A`));
  }
  for (const page of [pageB, pageA]) assert.equal((await runSync(page)).ok, true);
  await click(pageA, '#open-conflicts');
}

// Makes a choice for `id` on A that is refused, as B has changed its copy and another choice for the
// same conflict comes first. `meanwhile` runs while the choice waits for the sync lock.
async function refuseChoice({ pageA, pageB }, id, meanwhile) {
  const [there] = (await getCollections(pageB)).filter((c) => c.id === id);
  await putCollection(pageB, { ...there, name: `${id} from B again` });
  assert.equal((await runSync(pageB)).ok, true);
  await inExtension(
    pageA,
    async (_, key) => {
      const { getSyncConflicts, resolveConflict } = await import('/lib/sync.js');
      const { [key]: conflict } = await getSyncConflicts();
      await new Promise((granted) => {
        navigator.locks.request('tabstore-sync', () => {
          granted();
          return new Promise((release) => (globalThis.releaseSync = release));
        });
      });
      resolveConflict(conflict, 'local');
    },
    `list:${id}`,
  );
  const choice = `#conflict-dialog [data-key="list:${id}"] [data-choice="local"]`;
  await click(pageA, choice);
  await until(async () => pageA.$eval(choice, (el) => el.disabled), 'the choice to wait for the lock');
  await meanwhile();
  await inExtension(pageA, () => globalThis.releaseSync());
}

const refusedIn = (page, id, options) => page.waitForSelector(`#conflict-dialog [data-key="list:${id}"] .conflict-changed`, { timeout: 5000, ...options });

test('a refused choice is shown once an open Move to dialogue closes, not over it', async (t) => {
  const env = await setupPair(t);
  const { pageA } = env;
  await pauseCollections(env, ['x']);
  await refuseChoice(env, 'x', async () => {
    await click(pageA, '#conflict-dialog .conflict-close');
    await click(pageA, '#tree [data-id="x"] .node-menu');
    await click(pageA, '#item-menu [data-action="move"]');
    await pageA.waitForSelector('#move-dialog[open]');
  });

  await refusedIn(pageA, 'x');
  const open = () => pageA.$$eval('dialog[open]', (els) => els.map((el) => el.id));
  assert.deepEqual(await open(), ['move-dialog']);
  await click(pageA, '#move-dialog button[value="cancel"]');
  await refusedIn(pageA, 'x', { visible: true });
  assert.deepEqual(await open(), ['conflict-dialog']);

  await click(pageA, '#conflict-dialog .conflict-close');
  await click(pageA, '#tree [data-id="x"] .node-menu');
  await click(pageA, '#item-menu [data-action="move"]');
  await click(pageA, '#move-dialog button[value="cancel"]');
  await until(async () => !(await pageA.$('#move-dialog[open]')), 'Move to closed');
  assert.deepEqual(await open(), [], 'once closed, it stays closed');
});

test('a second refused choice is shown while an earlier one is still unresolved', async (t) => {
  const env = await setupPair(t);
  const { pageA } = env;
  await pauseCollections(env, ['x', 'y']);
  await refuseChoice(env, 'x', async () => {});
  await refusedIn(pageA, 'x', { visible: true });

  await refuseChoice(env, 'y', () => click(pageA, '#conflict-dialog .conflict-close'));
  await refusedIn(pageA, 'y', { visible: true });
  assert.ok(await pageA.$('#conflict-dialog[open]'));
});

test('settings sync between browsers and conflicts show only differing options without Keep both', async (t) => {
  const { s3, pageA, pageB } = await setupPair(t);
  await configureSync(pageA, s3.config);
  await configureSync(pageB, s3.config);

  const setSettings = (page, patch) =>
    inExtension(page, ({ store }, next) => store.updateSettings(() => next), patch);
  const readSettings = (page) => inExtension(page, ({ store }) => store.getSettings());

  await setSettings(pageA, { keepAfterRestore: true, urlDisplay: 'domain', excludedSites: ['mail.example'] });
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);

  const syncedB = await readSettings(pageB);
  assert.equal(syncedB.keepAfterRestore, true);
  assert.equal(syncedB.urlDisplay, 'domain');
  assert.deepEqual(syncedB.excludedSites, ['mail.example']);

  // Both browsers edit settings differently before syncing -> conflict on B.
  await setSettings(pageA, { copyFormat: 'markdown', excludedSites: ['a.example'] });
  await setSettings(pageB, { copyFormat: 'rich', excludedSites: ['b.example'] });
  assert.equal((await runSync(pageA)).ok, true);
  assert.equal((await runSync(pageB)).ok, true);

  await pageB.waitForSelector('#sync-banner:not([hidden])');
  assert.match(await pageB.$eval('#sync-banner', (el) => el.textContent), /Settings paused with a sync conflict\./);

  await pageB.click('#open-conflicts');
  await pageB.waitForSelector('#conflict-dialog[open]');

  const choices = await pageB.$$eval('#conflict-dialog [data-choice]', (els) => els.map((el) => el.dataset.choice));
  assert.deepEqual(choices, ['local', 'remote']);
  const dialogText = await pageB.$eval('#conflict-dialog', (el) => el.textContent);
  assert.match(dialogText, /Rich links/);
  assert.match(dialogText, /Markdown/);
  assert.match(dialogText, /b\.example/);
  assert.match(dialogText, /a\.example/);
  assert.doesNotMatch(dialogText, /Show URLs/);

  await pageB.click('#conflict-dialog [data-choice="remote"]');
  await until(async () => pageB.$eval('#sync-banner', (el) => el.hidden), 'settings conflict resolved');

  const resolvedB = await readSettings(pageB);
  assert.equal(resolvedB.copyFormat, 'markdown');
  assert.deepEqual(resolvedB.excludedSites, ['a.example']);
});
