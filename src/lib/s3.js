// A minimal S3 client: list, get and conditional put, signed with AWS Signature Version 4. It
// works with any S3-compatible service (Cloudflare R2, AWS S3, Backblaze B2, MinIO) through
// path-style URLs (<endpoint>/<bucket>/<key>), which every one of them accepts. The extension has
// host permission for the endpoint, so the bucket needs no CORS rules.

const encoder = new TextEncoder();
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async (data) => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : data));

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

export class S3Error extends Error {
  constructor(status, code, message) {
    super(message || code || `HTTP ${status}`);
    this.status = status;
    this.code = code;
  }
}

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

export function s3Client({ endpoint, region, bucket, accessKeyId, secretAccessKey }, fetchFn = (...args) => fetch(...args)) {
  const base = `${endpointOrigin(endpoint)}/${encode(bucket.trim())}`;

  async function request(method, key, { query = {}, headers = {}, body = '' } = {}) {
    const url = new URL(`${base}/${encodePath(key)}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const signed = await sign({ method, url: url.href, headers, body, region: region || 'auto', accessKeyId, secretAccessKey });
    // redirect: 'error', so a redirecting endpoint can never send the request (and the signed
    // headers) anywhere else.
    const response = await fetchFn(url.href, { method, headers: signed, body: method === 'PUT' ? body : undefined, redirect: 'error', cache: 'no-store' });
    if (response.ok || response.status === 404) return response;
    const text = await response.text();
    throw new S3Error(response.status, tag(text, 'Code'), tag(text, 'Message'));
  }

  return {
    // Every object under the prefix, as [{ key, etag }].
    async list(prefix) {
      const objects = [];
      let token;
      do {
        const query = { 'list-type': '2', prefix, ...(token && { 'continuation-token': token }) };
        const response = await request('GET', '', { query });
        if (response.status === 404) throw new S3Error(404, 'NoSuchBucket', 'The bucket doesn’t exist');
        const xml = await response.text();
        for (const [, entry] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) objects.push({ key: tag(entry, 'Key'), etag: bareEtag(tag(entry, 'ETag')) });
        token = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : null;
      } while (token);
      return objects;
    },

    // { body, etag }, or null when there is no such object.
    async get(key) {
      const response = await request('GET', key);
      if (response.status === 404) return null;
      return { body: await response.text(), etag: bareEtag(response.headers.get('etag')) };
    },

    // Writes only if the object still has this ETag, or, with etag null, only if there is no
    // object yet. Returns the new ETag; throws S3Error with status 412 when someone else wrote first.
    async put(key, body, etag) {
      const headers = { 'content-type': 'application/json', ...(etag ? { 'if-match': `"${etag}"` } : { 'if-none-match': '*' }) };
      const response = await request('PUT', key, { headers, body });
      if (response.status === 404) {
        // AWS answers If-Match on a missing object with 404 NoSuchKey; R2 with 412. Both mean
        // someone else changed it first.
        const code = tag(await response.text(), 'Code');
        if (etag && code !== 'NoSuchBucket') throw new S3Error(412, 'PreconditionFailed', 'The object was deleted');
        throw new S3Error(404, code, 'The bucket doesn’t exist');
      }
      return bareEtag(response.headers.get('etag'));
    },
  };
}
