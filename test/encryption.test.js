import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WrongPassphraseError, createMarker, markerKeyId, openRecord, sealRecord, unlockMarker } from '../src/lib/encryption.js';
import { encodeRecord } from '../src/lib/sync-plan.js';

const collection = { id: 'abc', name: 'Reading', tabs: [{ id: 't1', url: 'https://example.com/secret', title: 'Secret page' }] };

test('the same passphrase unlocks a marker to the same key, and a wrong one is refused', async () => {
  const { body, key } = await createMarker('correct horse');
  assert.equal(JSON.parse(body).kdf.iterations, 600_000);
  assert.deepEqual(await unlockMarker(body, 'correct horse'), key);
  assert.equal(await markerKeyId(body), key.id);
  await assert.rejects(unlockMarker(body, 'wrong horse'), WrongPassphraseError);
});

test('a sealed record hides its contents and opens to the same record', async () => {
  const { key } = await createMarker('pass');
  const sealed = await sealRecord(key, 'list:abc', encodeRecord(collection));
  assert.doesNotMatch(sealed, /example\.com|Secret|Reading/);
  assert.deepEqual(await openRecord(key, 'list:abc', sealed), { record: collection, keyId: key.id });

  const tombstone = await sealRecord(key, 'list:abc', encodeRecord(null));
  assert.deepEqual(await openRecord(key, 'list:abc', tombstone), { record: null, keyId: key.id });
});

test('a sealed record moved to another collection, or changed, is refused', async () => {
  const { key } = await createMarker('pass');
  const sealed = await sealRecord(key, 'list:abc', encodeRecord(collection));
  await assert.rejects(openRecord(key, 'list:other', sealed), /damaged/);

  const parsed = JSON.parse(sealed);
  const flipped = parsed.data[0] === 'A' ? 'B' : 'A';
  await assert.rejects(openRecord(key, 'list:abc', JSON.stringify({ ...parsed, data: flipped + parsed.data.slice(1) })), /damaged/);
});

test('a sealed record needs the key it was sealed with', async () => {
  const { key } = await createMarker('pass');
  const { key: other } = await createMarker('pass');
  const sealed = await sealRecord(key, 'list:abc', encodeRecord(collection));
  await assert.rejects(openRecord(null, 'list:abc', sealed), /passphrase/);
  await assert.rejects(openRecord(other, 'list:abc', sealed), /another passphrase/);
});

test('an unencrypted record still opens, reported as unencrypted', async () => {
  const { key } = await createMarker('pass');
  assert.deepEqual(await openRecord(key, 'list:abc', encodeRecord(collection)), { record: collection, keyId: null });
  assert.deepEqual(await openRecord(null, 'list:abc', encodeRecord(collection)), { record: collection, keyId: null });
});

test('a big collection seals and opens', async () => {
  const { key } = await createMarker('pass');
  const big = { ...collection, tabs: Array.from({ length: 5000 }, (_, i) => ({ id: `t${i}`, url: `https://example.com/${i}`, title: `Page ${i}` })) };
  const sealed = await sealRecord(key, 'list:abc', encodeRecord(big));
  assert.deepEqual((await openRecord(key, 'list:abc', sealed)).record, big);
});

test('a marker with too few iterations or from a newer version is refused', async () => {
  const { body } = await createMarker('pass');
  const marker = JSON.parse(body);
  await assert.rejects(unlockMarker(JSON.stringify({ ...marker, kdf: { ...marker.kdf, iterations: 1 } }), 'pass'), /damaged/);
  await assert.rejects(unlockMarker(JSON.stringify({ ...marker, v: 2 }), 'pass'), /newer version/);
  await assert.rejects(createMarker(''), /Enter a passphrase/);
});

test('folder records seal, open and authenticate against their folder key', async () => {
  const { key } = await createMarker('pass');
  const { key: other } = await createMarker('pass');
  const folder = { id: 'f1', name: 'Secret folder', parentId: null, createdAt: 1, updatedAt: 1 };
  const sealed = await sealRecord(key, 'folder:f1', encodeRecord(folder));
  assert.doesNotMatch(sealed, /Secret folder/);
  assert.deepEqual(await openRecord(key, 'folder:f1', sealed), { record: folder, keyId: key.id });
  await assert.rejects(openRecord(key, 'list:f1', sealed), /A collection in the bucket is damaged/);
  await assert.rejects(openRecord(key, 'folder:other', sealed), /A folder in the bucket is damaged/);
  await assert.rejects(openRecord(null, 'folder:f1', sealed), /A folder in the bucket is encrypted/);
  await assert.rejects(openRecord(other, 'folder:f1', sealed), /A folder in the bucket was encrypted with another passphrase/);
});
