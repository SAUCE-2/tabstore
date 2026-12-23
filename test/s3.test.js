import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bareEtag, endpointOrigin, originPattern, s3Client, sign } from '../src/lib/s3.js';

// The "GET Object" example from the AWS docs for Signature Version 4 in the Authorization header
// (docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html).
test('signs the AWS documented GET Object example', async () => {
  const headers = await sign({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    headers: { range: 'bytes=0-9' },
    region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    date: new Date('2013-05-24T00:00:00Z'),
  });
  assert.equal(
    headers.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
  );
  assert.equal(headers.host, undefined, 'fetch sets Host itself');
});

test('endpoint origin and host permission pattern', () => {
  assert.equal(endpointOrigin('https://abc.r2.cloudflarestorage.com/'), 'https://abc.r2.cloudflarestorage.com');
  assert.equal(endpointOrigin('abc.r2.cloudflarestorage.com'), 'https://abc.r2.cloudflarestorage.com');
  assert.equal(originPattern('http://127.0.0.1:9000'), 'http://127.0.0.1/*');
  assert.throws(() => endpointOrigin('ftp://example.com'));
});

test('bare ETags', () => {
  assert.equal(bareEtag('"abc"'), 'abc');
  assert.equal(bareEtag('W/"abc"'), 'abc');
  assert.equal(bareEtag('""'), '');
  assert.equal(bareEtag(null), null);
});

// A fake fetch that records requests and answers from a queue.
function fakeFetch(...responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, ...init });
    return responses.shift();
  };
  return { fn, calls };
}
const config = { endpoint: 'https://s3.example.com', region: 'auto', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's' };

test('list follows continuation tokens and unescapes keys and ETags', async () => {
  const page = (body) => new Response(`<ListBucketResult>${body}</ListBucketResult>`);
  const { fn, calls } = fakeFetch(
    page('<IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;1</NextContinuationToken><Contents><Key>p/a&amp;b&lt;&gt;&QUOT;&apos;&#39;&#x41;&#X42;.json</Key><ETag>&quot;e1&quot;</ETag></Contents>'),
    page('<IsTruncated>false</IsTruncated><Contents><Key>p/c.json</Key><ETag>"e2"</ETag></Contents>'),
  );
  const objects = await s3Client(config, fn).list('p/');
  assert.deepEqual(objects, [{ key: `p/a&b<>"''AB.json`, etag: 'e1' }, { key: 'p/c.json', etag: 'e2' }]);
  assert.equal(new URL(calls[0].url).search, '?list-type=2&prefix=p%2F');
  assert.equal(new URL(calls[1].url).searchParams.get('continuation-token'), 't&1');
  assert.equal(calls[0].redirect, 'error');
  assert.equal(calls[0].cache, 'no-store');
});

const NOT_S3 = /didn’t answer like S3 storage/;
const webPage = () => new Response('<!doctype html><title>Console</title>', { headers: { 'content-type': 'text/html' } });

test('list fails on a 200 that isn’t a listing, and takes an empty one in any form', async () => {
  await assert.rejects(s3Client(config, fakeFetch(webPage()).fn).list('p/'), NOT_S3);
  await assert.rejects(s3Client(config, fakeFetch(new Response('')).fn).list('p/'), NOT_S3);
  await assert.rejects(s3Client(config, fakeFetch(new Response('<ListBucketResultX></ListBucketResultX>')).fn).list('p/'), NOT_S3);
  for (const empty of ['<ListBucketResult/>', '<ListBucketResult />', '<?xml version="1.0"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><KeyCount>0</KeyCount></ListBucketResult>']) {
    assert.deepEqual(await s3Client(config, fakeFetch(new Response(empty)).fn).list('p/'), []);
  }
});

test('put fails on a 200 without an ETag', async () => {
  await assert.rejects(s3Client(config, fakeFetch(webPage()).fn).put('k.json', '{}', null), NOT_S3);
  await assert.rejects(s3Client(config, fakeFetch(new Response('', { headers: { etag: '""' } })).fn).put('k.json', '{}', 'old'), NOT_S3);
});

test('put is conditional, and resolves to null when someone else wrote first', async () => {
  const { fn, calls } = fakeFetch(
    new Response('', { headers: { etag: '"new"' } }),
    new Response('<Error><Code>PreconditionFailed</Code></Error>', { status: 412 }),
    new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 }),
    new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 }),
    new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 }),
  );
  const client = s3Client(config, fn);
  assert.deepEqual(await client.put('k.json', '{}', null), { etag: 'new' });
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].body, '{}');
  assert.equal(calls[0].headers['if-none-match'], '*');
  assert.equal(calls[0].headers['content-type'], 'application/json');
  assert.equal(await client.put('k.json', '{}', 'old'), null);
  assert.equal(calls[1].headers['if-match'], '"old"');
  // AWS answers If-Match on a deleted object with 404 NoSuchKey.
  assert.equal(await client.put('k.json', '{}', 'old'), null);
  await assert.rejects(client.put('k.json', '{}', 'old'), { status: 404, message: 'The bucket doesn’t exist' });
  await assert.rejects(client.put('k.json', '{}', null), { status: 404, message: 'The bucket doesn’t exist' });
});

test('get returns the body and bare ETag, or null for a missing object', async () => {
  const { fn, calls } = fakeFetch(new Response('{"v":1}', { headers: { etag: 'W/"e1"' } }), new Response('', { status: 404 }));
  const client = s3Client({ ...config, region: '' }, fn);
  assert.deepEqual(await client.get('a (1)!.json'), { body: '{"v":1}', etag: 'e1' });
  assert.equal(new URL(calls[0].url).pathname, '/b/a%20%281%29%21.json');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].body, undefined);
  assert.match(calls[0].headers.authorization, /\/auto\/s3\/aws4_request/);
  assert.equal(await client.get('missing.json'), null);
});

test('a failed request throws what the service said', async () => {
  const { fn } = fakeFetch(
    new Response('<Error><Code>AccessDenied</Code><Message>Access &lt;denied&gt;</Message></Error>', { status: 403 }),
    new Response('<Error><Code>SlowDown</Code></Error>', { status: 503 }),
    new Response('', { status: 500 }),
    new Response('', { status: 404 }),
  );
  const client = s3Client(config, fn);
  await assert.rejects(client.get('a.json'), { status: 403, message: 'Access <denied>' });
  await assert.rejects(client.list(''), { status: 503, message: 'SlowDown' });
  await assert.rejects(client.put('a.json', '{}', 'e'), { status: 500, message: 'HTTP 500' });
  await assert.rejects(client.list(''), { status: 404, message: 'The bucket doesn’t exist' });
});
