// End-to-end encryption for sync, with WebCrypto only, so node:test covers it.
//
// A passphrase becomes an AES-256-GCM key through PBKDF2-SHA256. The salt and iteration count live
// in the bucket next to the records, in an "encryption marker" ({folder}encryption.json), so every
// browser derives the same key from the same passphrase. The marker also holds a check value
// sealed with the key, which tells a wrong passphrase apart from a right one.
//
// A sealed record is { v: 2, keyId, iv, data }: `data` is the plain record body (see encodeRecord
// in sync-plan.js) encrypted with a fresh random IV. The record's storage key is the additional
// authenticated data, so the bucket can't swap one record's object for another's.
//
// What it doesn't hide: how many collections and folders there are, their random ids, their sizes
// and when they change. Whoever can write to the bucket can still delete records or put back older
// copies.

import { decodeRecord, recordKind } from './sync-plan.js';

export const MARKER_NAME = 'encryption.json';
const ITERATIONS = 600_000;
// Bounds for a marker read from the bucket: fewer iterations would make a stolen marker cheap to
// attack, and far more would hang the page that unlocks it.
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 10_000_000;
const CHECK = 'tabstore';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
// In chunks: spreading a big collection's bytes into one call would pass too many arguments.
function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const aad = (name) => encoder.encode(`tabstore:${name}`);

export class WrongPassphraseError extends Error {
  constructor() {
    super('Wrong passphrase.');
  }
}

// The folder's marker is gone, but this browser holds its key, has encrypted or unlocked the folder
// before, or finds records sealed under it.
export class MissingMarkerError extends Error {
  constructor() {
    super(`The bucket folder’s encryption settings (${MARKER_NAME}) are missing. Restore them, or choose another folder.`);
  }
}

// The marker's key id: the start of its salt's hash. Sealed records carry it, so a record sealed
// with another key is reported as such rather than as damaged.
const keyIdFor = async (salt) => hex(await crypto.subtle.digest('SHA-256', salt)).slice(0, 16);

async function importKey(raw) {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function deriveRaw(passphrase, salt, iterations) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, 256));
}

async function seal(raw, name, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(name) }, await importKey(raw), encoder.encode(plaintext));
  return { iv: toBase64(iv), data: toBase64(data) };
}

// Throws on a wrong key or anything changed on the way, as AES-GCM authenticates the whole thing.
async function open(raw, name, { iv, data }) {
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv), additionalData: aad(name) }, await importKey(raw), fromBase64(data));
  return decoder.decode(plaintext);
}

// A stored key: { id, raw } with `raw` in base64, so it fits in storage.local or storage.session.
const storedKey = (id, raw) => ({ id, raw: toBase64(raw) });

// A new marker for a folder that isn't encrypted yet, and the key it was made with.
export async function createMarker(passphrase) {
  const iterations = ITERATIONS;
  if (!passphrase) throw new Error('Enter a passphrase.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const raw = await deriveRaw(passphrase, salt, iterations);
  const id = await keyIdFor(salt);
  const marker = { v: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toBase64(salt) }, check: await seal(raw, MARKER_NAME, CHECK) };
  return { body: JSON.stringify(marker), key: storedKey(id, raw) };
}

const soundKdf = (kdf) =>
  kdf?.name === 'PBKDF2' && kdf.hash === 'SHA-256' && kdf.iterations >= MIN_ITERATIONS && kdf.iterations <= MAX_ITERATIONS && Boolean(kdf.salt);

function parseMarker(body) {
  const marker = JSON.parse(body);
  if (marker?.v !== 1) throw new Error('A newer version of TabStore encrypted this folder. Update TabStore to keep syncing.');
  if (!soundKdf(marker.kdf) || !marker.check) throw new Error('The encryption settings in the bucket are damaged.');
  return { ...marker, salt: fromBase64(marker.kdf.salt) };
}

// The id of the key a marker expects, without the passphrase.
export const markerKeyId = async (body) => keyIdFor(parseMarker(body).salt);

// The key to seal records with, or null when the folder isn't encrypted, from this browser's key
// (none without one), the folder's marker body (none when it has no marker) and whether this
// browser has encrypted or unlocked the folder before. It never falls back to uploading
// unencrypted: a folder whose marker vanished while this browser holds a key stops syncing, as
// does an encrypted folder this browser has no key for.
export async function sealingKey(key, marker, known) {
  if (!marker) {
    if (key || known) throw new MissingMarkerError();
    return null;
  }
  if (!key) throw new Error('The bucket folder is encrypted. Enter the passphrase in Options.');
  if ((await markerKeyId(marker)) !== key.id) throw new Error('The passphrase was changed in another browser. Enter it again in Options.');
  return key;
}

// The key for a marker, or WrongPassphraseError.
export async function unlockMarker(body, passphrase) {
  const marker = parseMarker(body);
  const raw = await deriveRaw(passphrase, marker.salt, marker.kdf.iterations);
  try {
    if ((await open(raw, MARKER_NAME, marker.check)) !== CHECK) throw new Error();
  } catch {
    throw new WrongPassphraseError();
  }
  return storedKey(await keyIdFor(marker.salt), raw);
}

// The bucket body for a record body (from encodeRecord) under storage key `name`.
export async function sealRecord(key, name, body) {
  return JSON.stringify({ v: 2, keyId: key.id, ...(await seal(fromBase64(key.raw), name, body)) });
}

const RECORD_LABELS = {
  collection: { subject: 'A collection', is: 'is', was: 'was' },
  folder: { subject: 'A folder', is: 'is', was: 'was' },
  settings: { subject: 'The settings', is: 'are', was: 'were' },
};

// { record, keyId } for a bucket body: the record (null for a tombstone) and the id of the key it
// was sealed with, or null for a record that was uploaded unencrypted.
export async function openRecord(key, name, body) {
  const parsed = JSON.parse(body);
  if (parsed?.v !== 2) return { record: decodeRecord(body), keyId: null };
  const label = RECORD_LABELS[recordKind(name)] ?? RECORD_LABELS.collection;
  if (!key) throw new Error(`${label.subject} in the bucket ${label.is} encrypted. Enter the passphrase in Options.`);
  if (parsed.keyId !== key.id) throw new Error(`${label.subject} in the bucket ${label.was} encrypted with another passphrase.`);
  let plain;
  try {
    plain = await open(fromBase64(key.raw), name, parsed);
  } catch {
    throw new Error(`${label.subject} in the bucket ${label.is} damaged or ${label.was} changed by something other than TabStore.`);
  }
  return { record: decodeRecord(plain), keyId: key.id };
}
