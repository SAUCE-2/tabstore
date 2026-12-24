// Minimal S3-compatible server for the sync tests, supporting ListObjectsV2, GET, and conditional
// PUT (If-None-Match / If-Match). Set `conditionalWrites` to 'refused' (501) or 'ignored' to play a
// provider without them. Sends CORS headers because headless Puppeteer cannot click native
// host-permission prompts; real S3 buckets need no CORS because the extension requests host permission.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

export const md5 = (text) => createHash('md5').update(text).digest('hex');
const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export async function startS3Mock(bucket = 'tabstore-test') {
  const objects = new Map();
  const mock = { conditionalWrites: 'supported' };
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
        const conditional = mock.conditionalWrites !== 'ignored';
        const ifNoneMatch = conditional && req.headers['if-none-match'];
        const ifMatch = conditional && req.headers['if-match'];

        if (mock.conditionalWrites === 'refused' && (ifNoneMatch || ifMatch)) {
          res.writeHead(501, { 'content-type': 'application/xml' });
          res.end('<Error><Code>NotImplemented</Code><Message>A header you provided implies functionality that is not implemented</Message></Error>');
          return;
        }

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
  return Object.assign(mock, {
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
  });
}
