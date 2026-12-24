// A minimal S3 client: list, get and conditional put, signed with AWS Signature Version 4. It
// works with any S3-compatible service that supports conditional writes (Cloudflare R2, AWS S3,
// MinIO) through path-style URLs (<endpoint>/<bucket>/<key>), which every one of them accepts. The extension has
// host permission for the endpoint, so the bucket needs no CORS rules.
//
// A 200 alone doesn't make an answer S3's: a web page served at the address sends one too. A listing
// has to be a <ListBucketResult>, and a write has to come back with an ETag, or the call fails.

const encoder = new TextEncoder();
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));

async function hmac(key, data) {
  const cryptoKey = await crypto.subtle.importKey('raw', typeof key === 'string' ? encoder.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data));
}

// RFC 3986 encoding, as SigV4 wants it: encodeURIComponent leaves !'()* alone.
const encode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodePath = (path) => path.split('/').map(encode).join('/');

// Signs a request and returns the headers to send with it. `headers` are signed as well, so
// conditional headers can't be stripped or changed on the way.
export async function sign({ method, url, headers = {}, body = '', region, accessKeyId, secretAccessKey, date = new Date() }) {
  const { host, pathname, searchParams } = new URL(url);
  const amzDate = date.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = await sha256(body);
  const all = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(all).sort();
  const signedHeaders = names.join(';');
  const query = [...searchParams].map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join('&');
  const canonical = [method, encodePath(decodeURIComponent(pathname)), query, ...names.map((n) => `${n}:${all[n]}`), '', signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256(canonical)].join('\n');
  let key = `AWS4${secretAccessKey}`;
  for (const part of [day, region, 's3', 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));
  const send = { ...all };
  delete send.host; // fetch sets Host itself and refuses to have it set
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}

class S3Error extends Error {
  constructor(status, code, message) {
    super(message || code || `HTTP ${status}`);
    this.status = status;
  }
}

const notS3 = (status) => new S3Error(status, null, 'The endpoint didn’t answer like S3 storage. Check the endpoint address.');

export const noConditionalWrites = () => new S3Error(501, 'NotImplemented', 'This storage doesn’t support conditional writes, which sync needs.');

const unescapeXml = (s) => s.replace(/&(quot|amp|lt|gt|apos|#\d+|#x[\da-f]+);/gi, (_, e) =>
  ({ quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" })[e.toLowerCase()] ??
  String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));
const tag = (xml, name) => {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return match && unescapeXml(match[1]);
};

// ETags come quoted, and some services add a weak "W/" prefix. They're compared and stored bare.
export const bareEtag = (etag) => etag?.replace(/^W\//, '').replace(/^"|"$/g, '') ?? null;

// The endpoint's origin, for example https://<account>.r2.cloudflarestorage.com. Anything after
// the origin is ignored: the bucket always comes first in the path.
export function endpointOrigin(endpoint) {
  const url = new URL(endpoint.includes('://') ? endpoint : `https://${endpoint}`);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The endpoint must start with https://');
  return url.origin;
}

// The host permission pattern for the endpoint. Patterns can't name a port in Firefox, so it
// covers every port on that host; requests still go only to the configured origin.
export const originPattern = (endpoint) => {
  const { protocol, hostname } = new URL(endpointOrigin(endpoint));
  return `${protocol}//${hostname}/*`;
};

// A signed request to the bucket. Resolves to the response when it is OK or 404.
async function request({ base, credentials, fetchFn }, method, key, { query = {}, headers = {}, body } = {}) {
  const url = new URL(`${base}/${encodePath(key)}`);
  url.search = new URLSearchParams(query);
  const signed = await sign({ method, url: url.href, headers, body, ...credentials });
  // redirect: 'error', so a redirecting endpoint can never send the request (and the signed
  // headers) anywhere else.
  const response = await fetchFn(url.href, { method, headers: signed, body, redirect: 'error', cache: 'no-store' });
  if (response.ok || response.status === 404) return response;
  const text = await response.text();
  throw new S3Error(response.status, tag(text, 'Code'), tag(text, 'Message'));
}

// One page of a ListObjectsV2 answer: its objects, and the token for the next page (null on the last).
const listPage = (xml) => ({
  objects: [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, entry]) => ({ key: tag(entry, 'Key'), etag: bareEtag(tag(entry, 'ETag')) })),
  token: tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : null,
});

// Every object under the prefix, as [{ key, etag }].
async function list(bucket, prefix) {
  const objects = [];
  let token = null;
  do {
    const response = await request(bucket, 'GET', '', { query: { 'list-type': '2', prefix, ...(token && { 'continuation-token': token }) } });
    if (response.status === 404) throw new S3Error(404, 'NoSuchBucket', 'The bucket doesn’t exist');
    const xml = await response.text();
    if (!/<ListBucketResult[\s>/]/.test(xml)) throw notS3(response.status);
    const page = listPage(xml);
    objects.push(...page.objects);
    token = page.token;
  } while (token);
  return objects;
}

// { body, etag }, or null when there is no such object.
async function get(bucket, key) {
  const response = await request(bucket, 'GET', key);
  if (response.status === 404) return null;
  return { body: await response.text(), etag: bareEtag(response.headers.get('etag')) };
}

// Writes only if the object still has this ETag, or, with etag null, only if there is no object
// yet. Resolves to { etag } (the new ETag), or null when someone else wrote first.
async function put(bucket, key, body, etag) {
  const headers = { 'content-type': 'application/json', ...(etag ? { 'if-match': `"${etag}"` } : { 'if-none-match': '*' }) };
  let response;
  try {
    response = await request(bucket, 'PUT', key, { headers, body });
  } catch (error) {
    if (error.status === 412) return null;
    if (error.status === 501) throw noConditionalWrites();
    throw error;
  }
  if (response.status !== 404) {
    const written = bareEtag(response.headers.get('etag'));
    if (!written) throw notS3(response.status);
    return { etag: written };
  }
  // AWS answers If-Match on a missing object with 404 NoSuchKey; R2 with 412. Both mean someone
  // else changed it first.
  const code = tag(await response.text(), 'Code');
  if (etag && code !== 'NoSuchBucket') return null;
  throw new S3Error(404, code, 'The bucket doesn’t exist');
}

export function s3Client({ endpoint, region, bucket, accessKeyId, secretAccessKey }, fetchFn = (...args) => fetch(...args)) {
  const target = { base: `${endpointOrigin(endpoint)}/${encode(bucket.trim())}`, credentials: { region: region || 'auto', accessKeyId, secretAccessKey }, fetchFn };
  return {
    list: (prefix) => list(target, prefix),
    get: (key) => get(target, key),
    put: (key, body, etag) => put(target, key, body, etag),
  };
}
