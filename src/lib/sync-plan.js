// What a sync does, decided without touching the network or storage, so node:test covers it.
//
// Every synced record (each collection and each folder) is one object in the bucket, and each browser remembers,
// per record, the ETag and content hash it last synced. Comparing the two with what is there now
// tells whether this browser, the bucket, or both changed the record since. Writes are conditional
// on the ETag, so a browser that lost a race finds out (412) instead of overwriting.
//
// A deleted record stays in the bucket as a tombstone ({ v: 1, deleted: true }) instead of being
// removed. A separate ".deleted" marker would take two writes that can't be made conditional
// together; a tombstone in the same object is one conditional write. Tombstones are never pruned.

// Which storage.local keys are synced, and where in the bucket (under the chosen folder).
const KINDS = [
  { kind: 'collection', prefix: 'list:', remote: 'collections/' },
  { kind: 'folder', prefix: 'folder:', remote: 'folders/' },
];

// The hash stored for a record that is deleted, here or in the bucket.
export const DELETED = 'deleted';

export const recordKind = (key) => KINDS.find((k) => key.startsWith(k.prefix))?.kind ?? null;

export const isSynced = (key) => Boolean(recordKind(key));

// Copies a conflicting local record under a new storage key of the same kind so "Keep both" can
// keep it beside the bucket's copy.
export function copyRecord(key, record, copyId, now = Date.now()) {
  const kind = KINDS.find((k) => key.startsWith(k.prefix));
  if (!kind) throw new Error(`Unknown synced key: ${key}`);
  return {
    key: kind.prefix + copyId,
    record: {
      ...record,
      id: copyId,
      name: record.name ? `${record.name} (copy)` : 'Conflict copy',
      updatedAt: now,
    },
  };
}

export function remoteKey(key, folder = '') {
  const kind = KINDS.find((k) => key.startsWith(k.prefix));
  return `${folderPrefix(folder)}${kind.remote}${key.slice(kind.prefix.length)}.json`;
}

// The storage key for an object in the bucket, or null for anything that isn't a record.
export function localKey(name, folder = '') {
  const prefix = folderPrefix(folder);
  if (!name.startsWith(prefix) || !name.endsWith('.json')) return null;
  const rest = name.slice(prefix.length, -'.json'.length);
  const kind = KINDS.find((k) => rest.startsWith(k.remote));
  const id = kind && rest.slice(kind.remote.length);
  return id && !id.includes('/') ? kind.prefix + id : null;
}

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
//   state:  { [key]: { etag, hash, keyId } } as last synced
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
    const hash = local.get(key) ?? DELETED;
    const etag = remote.get(key) ?? null;
    const localChanged = synced ? hash !== synced.hash || (synced.keyId ?? null) !== keyId : hash !== DELETED;
    const remoteChanged = synced ? etag !== synced.etag : etag !== null;
    if (!localChanged && !remoteChanged) continue;
    if (remoteChanged && etag) steps.push({ key, action: 'fetch', etag });
    else if (hash === DELETED) steps.push(etag ? { key, action: 'delete', etag } : { key, action: 'forget' });
    // Here the bucket is unchanged, or its object vanished (someone emptied the folder): upload.
    else steps.push({ key, action: 'upload', etag });
  }
  return steps;
}

// What to do with a fetched record, from the content hashes on both sides:
//   same:   nothing to change, only remember the ETag
//   remote: the bucket's copy replaces this browser's (including deleting it here)
//   local:  this browser's copy replaces the bucket's
//   conflict: both changed differently; the record pauses until the user picks
// An edit always beats a deletion, so a record is never lost to a race. A bucket copy rewritten
// with the same contents (as when another browser turns encryption on) isn't a change.
export function resolve({ localChanged, localHash, remoteHash, syncedHash }) {
  if (localHash === remoteHash) return 'same';
  if (!localChanged) return 'remote';
  if (remoteHash === syncedHash) return 'local';
  if (remoteHash === DELETED) return 'local';
  if (localHash === DELETED) return 'remote';
  return 'conflict';
}
