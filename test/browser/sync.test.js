// End-to-end S3 sync and conflict resolution in real browsers against a local S3-compatible mock.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inExtension, launch, openTabStore, until } from './harness.js';

const md5 = (text) => createHash('md5').update(text).digest('hex');
const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Minimal S3-compatible server supporting ListObjectsV2, GET, and conditional PUT (If-None-Match /
// If-Match). Sends CORS headers because headless Puppeteer cannot click native host-permission
// prompts; real S3 buckets need no CORS because the extension requests host permission.
async function startS3Mock(bucket = 'tabstore-test') {
  const objects = new Map();
  const server = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, PUT, OPTIONS');
    res.setHeader('access-control-allow-headers', '*');
    res.setHeader('access-control-expose-headers', 'etag');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')) {
      res.writeHead(403, { 'content-type': 'application/xml' });
      res.end('<Error><Code>AccessDenied</Code><Message>Missing SigV4 signature</Message></Error>');
      return;
    }

    const url = new URL(req.url, 'http://127.0.0.1');
    const parts = url.pathname.slice(1).split('/');
    const reqBucket = decodeURIComponent(parts[0]);
    const key = parts.slice(1).map(decodeURIComponent).join('/');

    if (reqBucket !== bucket) {
      res.writeHead(404, { 'content-type': 'application/xml' });
      res.end('<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>');
      return;
    }

    if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const entries = [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => `<Contents><Key>${escapeXml(k)}</Key><ETag>"${v.etag}"</ETag></Contents>`)
        .join('');
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${entries}</ListBucketResult>`);
      return;
    }

    if (req.method === 'GET') {
      const entry = objects.get(key);
      if (!entry) {
        res.writeHead(404, { 'content-type': 'application/xml' });
        res.end('<Error><Code>NoSuchKey</Code><Message>Not found</Message></Error>');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', etag: `"${entry.etag}"` });
      res.end(entry.body);
      return;
    }

    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const existing = objects.get(key);
        const ifNoneMatch = req.headers['if-none-match'];
        const ifMatch = req.headers['if-match'];

        if (ifNoneMatch === '*' && existing) {
          res.writeHead(412, { 'content-type': 'application/xml' });
          res.end('<Error><Code>PreconditionFailed</Code><Message>Object already exists</Message></Error>');
          return;
        }
        if (ifMatch && (!existing || ifMatch.replace(/^"|"$/g, '') !== existing.etag)) {
          res.writeHead(412, { 'content-type': 'application/xml' });
          res.end('<Error><Code>PreconditionFailed</Code><Message>ETag mismatch</Message></Error>');
          return;
        }

        const etag = md5(body);
        objects.set(key, { body, etag });
        res.writeHead(200, { etag: `"${etag}"` });
        res.end();
      });
      return;
    }

    res.writeHead(405);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  return {
    config: {
      enabled: true,
      endpoint,
      region: 'us-east-1',
      bucket,
      folder: 'tabstore/',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
      intervalMinutes: 15,
    },
    objects,
    close: () => server.close(),
  };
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
  const s3 = await startS3Mock();
  const a = await launch();
  const b = await launch();
  t.after(async () => {
    await a.browser.close();
    await b.browser.close();
    s3.close();
  });

  const pageA = await openTabStore(a.browser, a.pageUrl);
  const pageB = await openTabStore(b.browser, b.pageUrl);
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
  const s3 = await startS3Mock();
  const a = await launch();
  const b = await launch();
  t.after(async () => {
    await a.browser.close();
    await b.browser.close();
    s3.close();
  });

  const pageA = await openTabStore(a.browser, a.pageUrl);
  const pageB = await openTabStore(b.browser, b.pageUrl);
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
  const s3 = await startS3Mock();
  const a = await launch();
  const b = await launch();
  t.after(async () => {
    await a.browser.close();
    await b.browser.close();
    s3.close();
  });

  const pageA = await openTabStore(a.browser, a.pageUrl);
  const pageB = await openTabStore(b.browser, b.pageUrl);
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
  const env = await launch();
  t.after(() => env.browser.close());

  const page = await openTabStore(env.browser, env.pageUrl);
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
  const s3 = await startS3Mock();
  const env = await launch();
  t.after(async () => {
    await env.browser.close();
    s3.close();
  });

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
  const s3 = await startS3Mock();
  const a = await launch();
  const b = await launch();
  t.after(async () => {
    await a.browser.close();
    await b.browser.close();
    s3.close();
  });

  const pageA = await openTabStore(a.browser, a.pageUrl);
  const pageB = await openTabStore(b.browser, b.pageUrl);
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
  const s3 = await startS3Mock();
  const env = await launch();
  t.after(async () => {
    await env.browser.close();
    s3.close();
  });

  // Saved before Options opens, as reloading never finishes in Firefox over WebDriver BiDi.
  await configureSync(await openTabStore(env.browser, env.pageUrl), s3.config);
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
  const s3 = await startS3Mock();
  const a = await launch();
  const b = await launch();
  t.after(async () => {
    await a.browser.close();
    await b.browser.close();
    s3.close();
  });

  const pageA = await openTabStore(a.browser, a.pageUrl);
  const pageB = await openTabStore(b.browser, b.pageUrl);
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
  const s3 = await startS3Mock();
  const a = await launch();
  const b = await launch();
  t.after(async () => {
    await a.browser.close();
    await b.browser.close();
    s3.close();
  });

  const pageA = await openTabStore(a.browser, a.pageUrl);
  const pageB = await openTabStore(b.browser, b.pageUrl);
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

  await pageB.waitForSelector('#sync-banner:not([hidden])');
  assert.match(await pageB.$eval('#sync-banner', (el) => el.textContent), /1 collection and 1 folder paused with a sync conflict/);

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
  const s3 = await startS3Mock();
  const a = await launch();
  const b = await launch();
  t.after(async () => {
    await a.browser.close();
    await b.browser.close();
    s3.close();
  });

  const pageA = await openTabStore(a.browser, a.pageUrl);
  const pageB = await openTabStore(b.browser, b.pageUrl);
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
  const env = await launch();
  t.after(() => env.browser.close());

  const page = await openTabStore(env.browser, env.pageUrl);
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
