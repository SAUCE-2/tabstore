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
    page('<IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;1</NextContinuationToken><Contents><Key>p/a&amp;b.json</Key><ETag>&quot;e1&quot;</ETag></Contents>'),
    page('<IsTruncated>false</IsTruncated><Contents><Key>p/c.json</Key><ETag>"e2"</ETag></Contents>'),
  );
  const objects = await s3Client(config, fn).list('p/');
  assert.deepEqual(objects, [{ key: 'p/a&b.json', etag: 'e1' }, { key: 'p/c.json', etag: 'e2' }]);
  assert.equal(new URL(calls[1].url).searchParams.get('continuation-token'), 't&1');
  assert.equal(calls[0].redirect, 'error');
});

test('put is conditional and reports a lost race as 412', async () => {
  const { fn, calls } = fakeFetch(
    new Response('', { headers: { etag: '"new"' } }),
    new Response('<Error><Code>PreconditionFailed</Code></Error>', { status: 412 }),
    new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 }),
  );
  const client = s3Client(config, fn);
  assert.equal(await client.put('k.json', '{}', null), 'new');
  assert.equal(calls[0].headers['if-none-match'], '*');
  await assert.rejects(client.put('k.json', '{}', 'old'), { status: 412 });
  assert.equal(calls[1].headers['if-match'], '"old"');
  await assert.rejects(client.put('k.json', '{}', 'old'), { status: 412 });
});

test('get returns null for a missing object', async () => {
  const { fn } = fakeFetch(new Response('', { status: 404 }));
  assert.equal(await s3Client(config, fn).get('missing.json'), null);
});
