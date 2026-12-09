import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MARKER_NAME, MissingMarkerError, WrongPassphraseError, createMarker, markerKeyId, openRecord, sealRecord, sealingKey, unlockMarker } from '../src/lib/encryption.js';
import { encodeRecord } from '../src/lib/sync-plan.js';

const collection = { id: 'abc', name: 'Reading', tabs: [{ id: 't1', url: 'https://example.com/secret', title: 'Secret page' }] };

test('the same passphrase unlocks a marker to the same key, and a wrong one is refused', async () => {
  const { body, key } = await createMarker('correct horse');
  const { kdf } = JSON.parse(body);
  assert.deepEqual({ ...kdf, salt: undefined }, { name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: undefined });
  // Sealed records carry the key id: the start of the salt's SHA-256.
  assert.equal(key.id, createHash('sha256').update(Buffer.from(kdf.salt, 'base64')).digest('hex').slice(0, 16));
  assert.deepEqual(await unlockMarker(body, 'correct horse'), key);
  assert.equal(await markerKeyId(body), key.id);
  await assert.rejects(unlockMarker(body, 'wrong horse'), WrongPassphraseError);
  const wrongCheck = JSON.parse(await sealRecord(key, MARKER_NAME, 'wrong-check'));
  await assert.rejects(unlockMarker(JSON.stringify({ ...JSON.parse(body), check: { iv: wrongCheck.iv, data: wrongCheck.data } }), 'correct horse'), WrongPassphraseError);
});

test('records are sealed with this browser’s key only when it unlocks the folder, and never unencrypted once known', async () => {
  const { body, key } = await createMarker('pass');
  const { body: other } = await createMarker('pass');
  assert.equal(await sealingKey(null, null, false), null);
  assert.equal(await sealingKey(null, undefined, false), null);
  assert.equal(await sealingKey(key, body, true), key);
  await assert.rejects(sealingKey(key, null, false), MissingMarkerError);
  await assert.rejects(sealingKey(null, undefined, true), { message: 'The bucket folder’s encryption settings (encryption.json) are missing. Restore them, or choose another folder.' });
  await assert.rejects(sealingKey(null, body, false), { message: 'The bucket folder is encrypted. Enter the passphrase in Options.' });
  await assert.rejects(sealingKey(key, other, true), { message: 'The passphrase was changed in another browser. Enter it again in Options.' });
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
  await assert.rejects(openRecord(key, 'list:abc', 'null'), /newer version/);
});

test('a big collection seals and opens', async () => {
  const { key } = await createMarker('pass');
  const big = { ...collection, tabs: Array.from({ length: 5000 }, (_, i) => ({ id: `t${i}`, url: `https://example.com/${i}`, title: `Page ${i}` })) };
  const sealed = await sealRecord(key, 'list:abc', encodeRecord(big));
  assert.deepEqual((await openRecord(key, 'list:abc', sealed)).record, big);
});

test('a marker with iterations out of bounds, another KDF, no salt or check, or from a newer version is refused', async () => {
  const { body } = await createMarker('pass');
  const marker = JSON.parse(body);
  const withKdf = (kdf) => JSON.stringify({ ...marker, kdf: { ...marker.kdf, ...kdf } });
  for (const iterations of [100_000, 10_000_000]) assert.equal(await markerKeyId(withKdf({ iterations })), await markerKeyId(body));
  for (const kdf of [{ iterations: 99_999 }, { iterations: 10_000_001 }, { name: 'scrypt' }, { hash: 'SHA-1' }, { salt: '' }]) {
    await assert.rejects(markerKeyId(withKdf(kdf)), { message: 'The encryption settings in the bucket are damaged.' }, JSON.stringify(kdf));
  }
  await assert.rejects(markerKeyId(JSON.stringify({ ...marker, kdf: undefined })), /damaged/);
  await assert.rejects(markerKeyId(JSON.stringify({ ...marker, check: undefined })), /damaged/);
  await assert.rejects(unlockMarker(withKdf({ iterations: 1 }), 'pass'), /damaged/);
  await assert.rejects(unlockMarker(JSON.stringify({ ...marker, v: 2 }), 'pass'), /newer version/);
  await assert.rejects(markerKeyId('null'), /newer version/);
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

test('settings records seal, open and authenticate against the settings key', async () => {
  const { key } = await createMarker('pass');
  const { key: other } = await createMarker('pass');
  const settings = { keepAfterRestore: true, excludedSites: ['secret.example'] };
  const sealed = await sealRecord(key, 'settings', encodeRecord(settings));
  assert.doesNotMatch(sealed, /secret\.example/);
  assert.deepEqual(await openRecord(key, 'settings', sealed), { record: settings, keyId: key.id });
  await assert.rejects(openRecord(key, 'list:settings', sealed), /A collection in the bucket is damaged/);
  await assert.rejects(openRecord(null, 'settings', sealed), /The settings in the bucket are encrypted/);
  await assert.rejects(openRecord(other, 'settings', sealed), /The settings in the bucket were encrypted with another passphrase/);
  const parsed = JSON.parse(sealed);
  const flipped = parsed.data[0] === 'A' ? 'B' : 'A';
  await assert.rejects(openRecord(key, 'settings', JSON.stringify({ ...parsed, data: flipped + parsed.data.slice(1) })), /The settings in the bucket are damaged/);
});
