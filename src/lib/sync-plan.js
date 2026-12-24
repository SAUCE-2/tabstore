// What a sync does, decided without touching the network or storage, so node:test covers it.
//
// Every synced record (each collection, each folder and the settings) is one object in the bucket, and each browser remembers,
// per record, the ETag and content hash it last synced. Comparing the two with what is there now
// tells whether this browser, the bucket, or both changed the record since. Writes are conditional
// on the ETag, so a browser that lost a race finds out (412) instead of overwriting.
//
// A deleted record stays in the bucket as a tombstone ({ v: 1, deleted: true }) instead of being
// removed. A separate ".deleted" marker would take two writes that can't be made conditional
// together; a tombstone in the same object is one conditional write. Tombstones are never pruned.

import { randomId } from './collections.js';
import { sha256 } from './s3.js';

// Which storage.local keys are synced, and where in the bucket (under the chosen folder).
// A kind with `prefix` maps `<prefix><id>` to `<remote><id>.json`; a singleton kind with `key`
// maps that single key to `<remote>.json`.
const KINDS = [
  { kind: 'collection', prefix: 'list:', remote: 'collections/' },
  { kind: 'folder', prefix: 'folder:', remote: 'folders/' },
  { kind: 'settings', key: 'settings', remote: 'settings' },
];

// The hash stored for a record that is deleted, here or in the bucket.
export const DELETED = 'deleted';

const kindOf = (key) => KINDS.find((k) => (k.prefix ? key.startsWith(k.prefix) : key === k.key));

export const recordKind = (key) => kindOf(key)?.kind;

export const isSynced = (key) => Boolean(kindOf(key));

// A collection's tabs with new ids; nothing for a record without tabs.
const freshTabs = ({ tabs }, id) => tabs && { tabs: tabs.map((t) => ({ ...t, id: id() })) };

// Copies a conflicting local record under a new storage key of the same kind so "Keep both" can
// keep it beside the bucket's copy.
export function copyRecord(key, record, { now = Date.now(), id = randomId } = {}) {
  const kind = kindOf(key);
  if (!kind) throw new Error(`Unknown synced key: ${key}`);
  if (!kind.prefix) throw new Error(`Cannot copy synced key: ${key}`);
  const copyId = id();
  return {
    key: kind.prefix + copyId,
    record: {
      ...record,
      ...freshTabs(record, id),
      id: copyId,
      name: record.name ? `${record.name} (copy)` : 'Conflict copy',
      updatedAt: now,
    },
  };
}

export function remoteKey(key, folder = '') {
  const kind = kindOf(key);
  const name = kind.prefix ? `${kind.remote}${key.slice(kind.prefix.length)}` : kind.remote;
  return `${folderPrefix(folder)}${name}.json`;
}

// The storage key for an object in the bucket, or null for anything that isn't a record.
export function localKey(name, folder = '') {
  const prefix = folderPrefix(folder);
  if (!name.startsWith(prefix) || !name.endsWith('.json')) return null;
  const rest = name.slice(prefix.length, -'.json'.length);
  for (const kind of KINDS) {
    if (kind.key && rest === kind.remote) return kind.key;
    if (kind.prefix && rest.startsWith(kind.remote)) {
      const id = rest.slice(kind.remote.length);
      return id && !id.includes('/') ? kind.prefix + id : null;
    }
  }
  return null;
}

// Map of storage key -> ETag, for each record in a bucket listing ([{ key, etag }]).
export const remoteEtags = (objects, folder) => new Map(objects.map((o) => [localKey(o.key, folder), o.etag]).filter(([key]) => key));

// "tabstore", "/tabstore/" and "tabstore/" all mean the folder tabstore/; empty means the root.
// "." and ".." segments resolve as they do in the object URLs (which keep empty segments, so
// "a//b" stays apart from "a/b"), so listing looks where writes land.
export function folderPrefix(folder = '') {
  const segments = [];
  const trimmed = folder.trim().replace(/^\/+|\/+$/g, '');
  for (const segment of trimmed ? trimmed.split('/') : []) {
    if (segment === '..') segments.pop();
    else if (segment !== '.') segments.push(segment);
  }
  return segments.length ? `${segments.join('/')}/` : '';
}

// JSON with sorted keys, so the same record always hashes the same, whatever order its fields
// were written in.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// The content hash of a record, or DELETED for none.
export const recordHash = async (record) => (record ? sha256(canonicalJson(record)) : DELETED);

// Map of storage key -> content hash, for each synced record in `items` (all of storage.local).
export async function localHashes(items) {
  const records = Object.entries(items).filter(([key]) => isSynced(key));
  return new Map(await Promise.all(records.map(async ([key, record]) => [key, await recordHash(record)])));
}

export const encodeRecord = (value) => JSON.stringify(value ? { v: 1, data: value } : { v: 1, deleted: true });

// The record, or null for a tombstone. A newer format is an error rather than a guess, so an old
// browser never overwrites what it can't read.
export function decodeRecord(body) {
  const parsed = JSON.parse(body);
  if (parsed?.v !== 1) throw new Error('A newer version of TabStore wrote to this folder. Update TabStore to keep syncing.');
  return parsed.deleted ? null : parsed.data;
}

// The steps for one pass. Inputs:
//   local:  Map of storage key -> content hash, for each record that exists here
//   remote: Map of storage key -> ETag, for each object in the bucket (tombstones included)
//   state:  { [key]: { etag, hash, keyId } } as last synced; no etag right after a conflict was resolved
//   paused: Set of keys waiting for the user to resolve a conflict
//   keyId:  the id of the key records are sealed with now, or null when the folder isn't encrypted.
//           A record last synced under another key (or none) is uploaded again, so turning
//           encryption on rewrites every record in the bucket.
// Steps, each { key, action, etag }:
//   upload: write the local record, conditional on `etag` (null: only if the object doesn't exist)
//   delete: write a tombstone, conditional on `etag`
//   fetch:  read the bucket's copy and pass it to resolve()
//   forget: drop the sync state; the record is gone from both sides
export function plan({ local, remote, state, paused = new Set(), keyId = null }) {
  const keys = new Set([...local.keys(), ...remote.keys(), ...Object.keys(state)]);
  const steps = [];
  for (const key of keys) {
    if (paused.has(key)) continue;
    const synced = state[key];
    // A record never synced counts as synced deleted, under the key in use now.
    const last = synced ? { ...synced, keyId: synced.keyId ?? null } : { hash: DELETED, etag: null, keyId };
    const next = step(key, local.get(key) ?? DELETED, remote.get(key) ?? null, last, keyId);
    if (next) steps.push(next);
  }
  return steps;
}

// One record's step, from its hash here and ETag in the bucket (null: none) against those last
// synced, or null when neither side changed it.
function step(key, hash, etag, last, keyId) {
  const remoteChanged = etag !== last.etag;
  if (remoteChanged && etag) return { key, action: 'fetch', etag };
  if (!remoteChanged && hash === last.hash && last.keyId === keyId) return null;
  // Here the bucket is unchanged, or its object vanished (someone emptied the folder).
  if (hash !== DELETED) return { key, action: 'upload', etag };
  return etag ? { key, action: 'delete', etag } : { key, action: 'forget' };
}

// What to do with a fetched record, from the content hashes of this browser's copy, the bucket's
// and the one last synced (DELETED when it never was):
//   same:   nothing to change, only remember the ETag
//   remote: the bucket's copy replaces this browser's (including deleting it here)
//   local:  this browser's copy replaces the bucket's
//   conflict: both changed differently; the record pauses until the user picks
// An edit always beats a deletion, so a record is never lost to a race. A bucket copy rewritten
// with the same contents (as when another browser turns encryption on) isn't a change. A copy the
// user has `justChosen` in a conflict counts as an edit against a deletion, as they saw it still there.
export function resolve({ localHash, remoteHash, syncedHash = DELETED, justChosen = false }) {
  if (localHash === remoteHash) return 'same';
  if (localHash === syncedHash && !(justChosen && remoteHash === DELETED)) return 'remote';
  if (remoteHash === syncedHash || remoteHash === DELETED) return 'local';
  if (localHash === DELETED) return 'remote';
  return 'conflict';
}

// Which conflict a paused one is. Every conflict found gets an id of its own, kept when its bucket
// copy is sealed, so a later one on the same record is never taken for it. One stored before
// conflicts had ids goes by when it was found.
export const conflictId = ({ key, id, detectedAt }) => `${key}@${id ?? detectedAt}`;

// The records to write to resolve the paused conflict on `key`, given this browser's copy now
// (undefined once deleted here, when the conflict's copy of it is kept instead):
//   'local'  — keep this browser's copy, for the next pass to upload over the bucket's copy. A
//              deleted one is put back, so keeping it never deletes the record anywhere; its tabs
//              get new ids, as the old ones may have moved to another collection.
//   'remote' — replace this browser's copy with the bucket's copy
//   'both'   — accept the bucket's copy and save this browser's copy as a new collection or folder
export function resolution(key, choice, conflict, local, { now, id = randomId } = {}) {
  if (choice === 'local') return local ? {} : { [key]: { ...conflict.local, ...freshTabs(conflict.local, id) } };
  if (choice === 'remote') return { [key]: conflict.remote };
  if (choice !== 'both') throw new Error(`Unknown conflict resolution choice: ${choice}`);
  const copy = copyRecord(key, local ?? conflict.local, { now, id });
  return { [key]: conflict.remote, [copy.key]: copy.record };
}

// Whether a storage change (storage.onChanged's `changes`) leaves a synced record other than as
// last synced (`state`), so the writes a sync pass applies itself don't start another.
export async function hasUnsyncedChange(changes, state = {}) {
  for (const [key, { newValue }] of Object.entries(changes)) {
    if (isSynced(key) && state[key]?.hash !== (await recordHash(newValue))) return true;
  }
  return false;
}
