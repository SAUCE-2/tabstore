// End-to-end S3 sync and conflict resolution in real browsers against a local S3-compatible mock.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inExtension, launch, openTabStore } from './harness.js';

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

const putCollection = (page, collection) =>
  inExtension(page, ({ store }, c) => store.putCollections([c]), collection);

const deleteCollection = (page, id) =>
  inExtension(page, ({ store }, id) => store.deleteCollections([id]), id);

const until = async (check, what = check.toString()) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
};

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
