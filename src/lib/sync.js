// Two-way S3-compatible sync engine. Runs in the background script (alarms, startup, debounced
// changes) and can also be called from Options or the TabStore page; navigator.locks serialises
// every pass across all extension contexts.

import { TREE_LOCK, api, isFirefox, pruneStoredFavicons } from './store.js';
import { S3Error, endpointOrigin, originPattern, s3Client, sha256 } from './s3.js';
import { MARKER_NAME, createMarker, markerKeyId, openRecord, sealRecord, unlockMarker } from './encryption.js';
import {
  DELETED,
  canonicalJson,
  copyRecord,
  encodeRecord,
  folderPrefix,
  isSynced,
  localKey,
  plan,
  remoteKey,
  resolve,
} from './sync-plan.js';

export const SYNC_CONFIG_KEY = 'syncConfig';
const SYNC_STATE_KEY = 'syncState';
export const SYNC_CONFLICTS_KEY = 'syncConflicts';
export const SYNC_STATUS_KEY = 'syncStatus';
// The sync encryption key ({ id, raw }), in storage.local, or in storage.session when it should be
// forgotten as the browser closes. Never synced.
const ENCRYPTION_KEY_ITEM = 'syncEncryptionKey';
// The bucket folders (see targetId) this browser has encrypted or unlocked. It outlives a forgotten
// key and a change of folder, so a folder whose marker vanishes is never synced unencrypted again.
const ENCRYPTED_TARGETS_ITEM = 'syncEncryptedTargets';
const PERIODIC_ALARM = 'tabstore-sync-periodic';
// One sync pass, or one change to the sync settings, at a time.
const SYNC_LOCK = 'tabstore-sync';
// Firefox optional data collection permission required for uploading saved tabs to the user's bucket.
const SYNC_DATA_COLLECTION = 'browsingActivity';

const DEFAULT_SYNC_CONFIG = {
  enabled: false,
  endpoint: '',
  region: 'auto',
  bucket: '',
  folder: 'tabstore/',
  accessKeyId: '',
  secretAccessKey: '',
  intervalMinutes: 15,
};

const DEFAULT_SYNC_STATUS = {
  state: 'idle',
  lastSyncAt: null,
  error: null,
};

const MAX_RETRIES = 3;
const DEBOUNCE_MS = 3000;

const recordHash = async (record) => (record ? sha256(canonicalJson(record)) : DELETED);

export async function getSyncConfig() {
  const { [SYNC_CONFIG_KEY]: config } = await api.storage.local.get(SYNC_CONFIG_KEY);
  return { ...DEFAULT_SYNC_CONFIG, ...config };
}

export async function getSyncStatus() {
  const { [SYNC_STATUS_KEY]: status } = await api.storage.local.get(SYNC_STATUS_KEY);
  return { ...DEFAULT_SYNC_STATUS, ...status };
}

export async function getSyncConflicts() {
  const { [SYNC_CONFLICTS_KEY]: conflicts } = await api.storage.local.get(SYNC_CONFLICTS_KEY);
  return conflicts ?? {};
}

export function isConfigured(config) {
  return Boolean(config.endpoint?.trim() && config.bucket?.trim() && config.accessKeyId?.trim() && config.secretAccessKey?.trim());
}

// One bucket folder, the same however its endpoint and folder are written.
function targetId({ endpoint, bucket, folder }) {
  let origin;
  try {
    origin = endpointOrigin(endpoint);
  } catch {
    origin = endpoint.trim();
  }
  return `${origin}/${bucket.trim()}/${folderPrefix(folder)}`;
}

async function encryptedTargets() {
  const { [ENCRYPTED_TARGETS_ITEM]: targets } = await api.storage.local.get(ENCRYPTED_TARGETS_ITEM);
  return targets ?? [];
}

// Saves sync settings. Changing the target bucket or folder resets the remembered ETags and
// conflicts so records from different locations are never mixed.
export async function saveSyncConfig(patch) {
  const updated = await navigator.locks.request(SYNC_LOCK, async () => {
    const prev = await getSyncConfig();
    const next = { ...prev, ...patch };
    const interval = Number(next.intervalMinutes);
    next.intervalMinutes = Number.isFinite(interval) && interval >= 1 ? Math.round(interval) : DEFAULT_SYNC_CONFIG.intervalMinutes;
    const targetChanged = targetId(prev) !== targetId(next);
    const writes = { [SYNC_CONFIG_KEY]: next };
    if (targetChanged) {
      writes[SYNC_STATE_KEY] = {};
      writes[SYNC_CONFLICTS_KEY] = {};
      await forgetKey();
    }
    await api.storage.local.set(writes);
    return next;
  });
  await schedulePeriodicSync();
  return updated;
}

// Makes the periodic alarm match the settings. It runs each time the background script starts,
// which in Chromium is every time the service worker wakes, so it leaves a matching alarm alone:
// creating it again would restart the interval, and frequent wakes would put the sync off forever.
// It reads the settings under SYNC_LOCK, so a run that started before a save can't undo it.
function schedulePeriodicSync() {
  return navigator.locks.request(SYNC_LOCK, async () => {
    const config = await getSyncConfig();
    const alarm = await api.alarms.get(PERIODIC_ALARM);
    if (!config.enabled || !isConfigured(config)) {
      if (alarm) await api.alarms.clear(PERIODIC_ALARM);
    } else if (alarm?.periodInMinutes !== config.intervalMinutes) {
      await api.alarms.create(PERIODIC_ALARM, { periodInMinutes: config.intervalMinutes });
    }
  });
}

const isUnsupportedDataCollectionError = (error) => /data_collection/i.test(error?.message ?? '');

// Firefox 140+ (Android 142+) tracks optional data collection through permissions.request/contains;
// Chromium rejects unknown properties like data_collection, so only include it on Firefox and fall
// back to origins alone if a Gecko build doesn't recognise the field. Must run without an await
// before permissions.request() so Firefox's user input handler stays intact.
async function queryEndpointPermissions(method, pattern) {
  if (!api.permissions) return true;
  if (!isFirefox) return api.permissions[method]({ origins: [pattern] });
  try {
    return await api.permissions[method]({ origins: [pattern], data_collection: [SYNC_DATA_COLLECTION] });
  } catch (error) {
    if (!isUnsupportedDataCollectionError(error)) throw error;
    return api.permissions[method]({ origins: [pattern] });
  }
}

export async function hasEndpointPermission(endpoint) {
  if (!api.permissions) return true;
  try {
    return await queryEndpointPermissions('contains', originPattern(endpoint));
  } catch {
    return false;
  }
}

// Call straight from a click handler with no await before it: Firefox rejects permissions.request()
// once an awaited promise has ended the user input handler. An existing grant resolves without a prompt.
export async function prepareSyncEndpoint(config) {
  if (!isConfigured(config)) {
    return { ok: false, error: 'Enter an endpoint, bucket, access key ID and secret access key.' };
  }
  let origin;
  let pattern;
  try {
    origin = endpointOrigin(config.endpoint);
    pattern = originPattern(config.endpoint);
  } catch (error) {
    return { ok: false, error: error.message };
  }
  try {
    if (!(await queryEndpointPermissions('request', pattern))) {
      return { ok: false, error: `Permission to sync with ${origin} was not granted.` };
    }
  } catch (error) {
    return { ok: false, error: error?.message || `Permission to sync with ${origin} was not granted.` };
  }
  return { ok: true };
}

export async function testSyncConnection(config) {
  const client = s3Client(config);
  const objects = await client.list(folderPrefix(config.folder));
  return { count: objects.length };
}

async function formatSyncError(error, config) {
  if (error instanceof TypeError && !(await hasEndpointPermission(config.endpoint))) {
    let origin = config.endpoint;
    try {
      origin = endpointOrigin(config.endpoint);
    } catch {
      // Keep the raw endpoint string if it cannot be parsed.
    }
    return `Permission to sync with ${origin} is missing. Open Options and save your sync settings to grant it.`;
  }
  return error?.message || String(error);
}

async function getKey() {
  const { [ENCRYPTION_KEY_ITEM]: session } = await api.storage.session.get(ENCRYPTION_KEY_ITEM);
  if (session) return { ...session, untilBrowserCloses: true };
  const { [ENCRYPTION_KEY_ITEM]: local } = await api.storage.local.get(ENCRYPTION_KEY_ITEM);
  return local ?? null;
}

async function forgetKey() {
  await Promise.all([api.storage.session.remove(ENCRYPTION_KEY_ITEM), api.storage.local.remove(ENCRYPTION_KEY_ITEM)]);
}

async function storeKey({ id, raw }, untilBrowserCloses) {
  await forgetKey();
  await (untilBrowserCloses ? api.storage.session : api.storage.local).set({ [ENCRYPTION_KEY_ITEM]: { id, raw } });
}

const markerName = (config) => folderPrefix(config.folder) + MARKER_NAME;

// The key to seal records with on this pass, or null when the folder isn't encrypted. It never
// falls back to uploading unencrypted: a folder whose marker vanished while this browser holds a
// key stops syncing, as does an encrypted folder this browser has no key for.
async function encryptionKey(client, objects, config) {
  const key = await getKey();
  const expected = (await encryptedTargets()).includes(targetId(config));
  const name = markerName(config);
  const marker = objects.some((o) => o.key === name) ? await client.get(name) : null;
  if (!marker) {
    if (key || expected) throw new Error(`The bucket folder’s encryption settings (${MARKER_NAME}) are missing. Restore them, or choose another folder.`);
    return null;
  }
  if (!key) throw new Error('The bucket folder is encrypted. Enter the passphrase in Options.');
  if ((await markerKeyId(marker.body)) !== key.id) throw new Error('The passphrase was changed in another browser. Enter it again in Options.');
  return key;
}

// Whether the bucket folder is encrypted, and whether this browser holds its key.
export async function getEncryptionStatus(config) {
  const [key, marker] = await Promise.all([getKey(), s3Client(config).get(markerName(config))]);
  const unlocked = Boolean(key && marker && (await markerKeyId(marker.body)) === key.id);
  return { encrypted: Boolean(marker), unlocked, untilBrowserCloses: unlocked && Boolean(key.untilBrowserCloses) };
}

// Encrypts the bucket folder with this passphrase, or unlocks it when it is encrypted already.
// Resolves to true when it turned encryption on; the next sync re-uploads every record sealed.
// With enableSync, it also turns sync on for that same folder, so sync never starts on a folder
// that failed to encrypt. With `expected` (a config), it refuses when the settings now name
// another folder.
export async function enterPassphrase(passphrase, { untilBrowserCloses = false, enableSync = false, expected } = {}) {
  const created = await navigator.locks.request(SYNC_LOCK, async () => {
    const config = await getSyncConfig();
    if (expected && targetId(expected) !== targetId(config)) throw new Error('The sync settings changed meanwhile. Try again.');
    const client = s3Client(config);
    const name = markerName(config);
    const unlock = async (marker) => {
      await storeKey(await unlockMarker(marker.body, passphrase), untilBrowserCloses);
      return false;
    };
    let created;
    const existing = await client.get(name);
    if (existing) {
      created = await unlock(existing);
    } else {
      // A new marker gets a new salt, so records sealed under a lost marker could never be opened
      // again: a folder known to be encrypted that still holds records needs its marker back.
      const target = targetId(config);
      if ((await encryptedTargets()).includes(target) && (await client.list(folderPrefix(config.folder))).some((o) => localKey(o.key, config.folder))) {
        throw new Error(`The bucket folder’s encryption settings (${MARKER_NAME}) are missing. Restore them, or choose another folder.`);
      }
      const { body, key } = await createMarker(passphrase);
      try {
        await client.put(name, body, null);
        await storeKey(key, untilBrowserCloses);
        created = true;
      } catch (err) {
        // Another browser encrypted the folder first: this passphrase has to match theirs.
        if (!(err instanceof S3Error && err.status === 412)) throw err;
        const theirs = await client.get(name);
        if (!theirs) throw new Error('The encryption settings in the bucket changed. Try again.', { cause: err });
        created = await unlock(theirs);
      }
    }
    const targets = await encryptedTargets();
    const writes = { [ENCRYPTED_TARGETS_ITEM]: targets.includes(targetId(config)) ? targets : [...targets, targetId(config)] };
    if (enableSync) writes[SYNC_CONFIG_KEY] = { ...config, enabled: true };
    await api.storage.local.set(writes);
    return created;
  });
  if (enableSync) await schedulePeriodicSync();
  return created;
}

// Moves this browser's key between storage.local and storage.session.
export function setKeyUntilBrowserCloses(untilBrowserCloses) {
  return navigator.locks.request(SYNC_LOCK, async () => {
    const key = await getKey();
    if (key) await storeKey(key, untilBrowserCloses);
  });
}

// Forgets this browser's key. Sync stops until the passphrase is entered again.
export function forgetPassphrase() {
  return navigator.locks.request(SYNC_LOCK, forgetKey);
}

async function setStatus(patch) {
  const prev = await getSyncStatus();
  await api.storage.local.set({ [SYNC_STATUS_KEY]: { ...prev, ...patch } });
}

// A conditional PUT of the record under storage key `name`, sealed when there is a key. Returns
// { etag } (the new ETag), or null when another browser wrote first (412), so the pass goes round again.
async function putUnlessRaced(client, rKey, name, record, etag, key) {
  const body = key ? await sealRecord(key, name, encodeRecord(record)) : encodeRecord(record);
  try {
    return { etag: await client.put(rKey, body, etag) };
  } catch (err) {
    if (err instanceof S3Error && err.status === 412) return null;
    throw err;
  }
}

// Runs one full two-way sync pass (retrying up to MAX_RETRIES times on 412 races).
// Caller must hold SYNC_LOCK.
async function runSyncPass(fetchFn) {
  const config = await getSyncConfig();
  if (!config.enabled || !isConfigured(config)) return { skipped: true };

  await setStatus({ state: 'syncing', error: null });
  const client = s3Client(config, fetchFn);
  const folder = config.folder;
  const prefix = folderPrefix(folder);

  try {
    let retry = false;
    let remoteApplied = false;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      retry = false;
      const objects = await client.list(prefix);
      const remote = new Map();
      for (const obj of objects) {
        const k = localKey(obj.key, folder);
        if (k) remote.set(k, obj.etag);
      }
      const key = await encryptionKey(client, objects, config);
      const keyId = key?.id ?? null;

      const all = await api.storage.local.get(null);
      const state = { ...(all[SYNC_STATE_KEY] ?? {}) };
      const conflicts = { ...(all[SYNC_CONFLICTS_KEY] ?? {}) };
      const localRecords = new Map();
      const localHashes = new Map();
      for (const [k, value] of Object.entries(all)) {
        if (!isSynced(k)) continue;
        localRecords.set(k, value);
        localHashes.set(k, await recordHash(value));
      }

      // A paused conflict's bucket copy is sealed too, without resolving the conflict. When
      // another browser has changed that copy since, the current one is sealed instead.
      for (const conflict of key ? Object.values(conflicts) : []) {
        const rKey = remoteKey(conflict.key, folder);
        const etag = remote.get(conflict.key);
        let current = { record: conflict.remote, keyId: conflict.remoteKeyId ?? null };
        if (!etag) continue;
        if (etag !== conflict.remoteEtag) {
          const fetched = await client.get(rKey);
          if (!fetched || fetched.etag !== etag) continue;
          current = await openRecord(key, conflict.key, fetched.body);
        }
        if (current.keyId === keyId) continue;
        const put = await putUnlessRaced(client, rKey, conflict.key, current.record, etag, key);
        if (!put || etag !== conflict.remoteEtag) continue;
        conflicts[conflict.key] = { ...conflict, remoteEtag: put.etag, remoteKeyId: keyId };
        await api.storage.local.set({ [SYNC_CONFLICTS_KEY]: conflicts });
      }

      const steps = plan({ local: localHashes, remote, state, paused: new Set(Object.keys(conflicts)), keyId });

      for (const step of steps) {
        const rKey = remoteKey(step.key, folder);
        let statePersisted = false;

        if (step.action === 'forget') {
          delete state[step.key];
        } else if (step.action === 'upload' || step.action === 'delete') {
          const record = step.action === 'upload' ? localRecords.get(step.key) : null;
          const put = await putUnlessRaced(client, rKey, step.key, record, step.etag, key);
          if (!put) {
            retry = true;
            continue;
          }
          state[step.key] = { etag: put.etag, hash: step.action === 'upload' ? localHashes.get(step.key) : DELETED, keyId };
        } else if (step.action === 'fetch') {
          const fetched = await client.get(rKey);
          if (!fetched) {
            retry = true;
            continue;
          }
          const { record: remoteRecord, keyId: remoteKeyId } = await openRecord(key, step.key, fetched.body);
          const remoteHash = await recordHash(remoteRecord);
          // A record sealed under another key, or none, is uploaded again on the next round.
          if (remoteKeyId !== keyId) retry = true;

          // Re-read the local record under the tree lock, which every edit holds, so an edit made
          // while the request was in flight is never overwritten.
          let uploadLocal = null;
          await navigator.locks.request(TREE_LOCK, async () => {
            const current = (await api.storage.local.get(step.key))[step.key] ?? null;
            const currentHash = await recordHash(current);
            const synced = state[step.key];
            const localChanged = synced ? currentHash !== synced.hash : currentHash !== DELETED;
            const outcome = resolve({ localChanged, localHash: currentHash, remoteHash, syncedHash: synced?.hash });

            if (outcome === 'same') {
              state[step.key] = { etag: fetched.etag, hash: currentHash, keyId: remoteKeyId };
            } else if (outcome === 'remote') {
              state[step.key] = { etag: fetched.etag, hash: remoteHash, keyId: remoteKeyId };
              if (remoteRecord) {
                await api.storage.local.set({ [step.key]: remoteRecord, [SYNC_STATE_KEY]: state });
              } else {
                // Removed first: a pass cut off in between then finds it deleted on both sides,
                // where the other order would upload it again over the bucket's tombstone.
                await api.storage.local.remove(step.key);
                await api.storage.local.set({ [SYNC_STATE_KEY]: state });
              }
              remoteApplied = true;
              statePersisted = true;
            } else if (outcome === 'local') {
              uploadLocal = { record: current, hash: currentHash };
            } else if (outcome === 'conflict') {
              conflicts[step.key] = {
                key: step.key,
                local: current,
                remote: remoteRecord,
                remoteEtag: fetched.etag,
                remoteKeyId,
                detectedAt: Date.now(),
              };
            }
          });

          if (uploadLocal) {
            const put = await putUnlessRaced(client, rKey, step.key, uploadLocal.record, fetched.etag, key);
            if (!put) {
              retry = true;
              continue;
            }
            state[step.key] = { etag: put.etag, hash: uploadLocal.hash, keyId };
          }
        }

        if (!statePersisted) {
          await api.storage.local.set({ [SYNC_STATE_KEY]: state, [SYNC_CONFLICTS_KEY]: conflicts });
        }
      }

      if (!retry) break;
    }

    if (remoteApplied) await pruneStoredFavicons();
    if (retry) throw new Error('Sync conflicted with another browser repeatedly. Try again.');

    const lastSyncAt = Date.now();
    await setStatus({ state: 'idle', lastSyncAt, error: null });
    return { ok: true, lastSyncAt };
  } catch (error) {
    const message = await formatSyncError(error, config);
    await setStatus({ state: 'error', error: message });
    return { ok: false, error: message };
  }
}

export function syncNow(fetchFn) {
  return navigator.locks.request(SYNC_LOCK, () => runSyncPass(fetchFn));
}

// Resolves a paused conflict:
//   'local'  — keep this browser's copy and upload it over the bucket's copy
//   'remote' — replace this browser's copy with the bucket's copy
//   'both'   — accept the bucket's copy and save this browser's copy as a new collection or folder
export function resolveConflict(key, choice, fetchFn) {
  return navigator.locks.request(SYNC_LOCK, async () => {
    await navigator.locks.request(TREE_LOCK, async () => {
      const stored = await api.storage.local.get([SYNC_STATE_KEY, SYNC_CONFLICTS_KEY, key]);
      const state = { ...(stored[SYNC_STATE_KEY] ?? {}) };
      const conflicts = { ...(stored[SYNC_CONFLICTS_KEY] ?? {}) };
      const conflict = conflicts[key];
      if (!conflict) return;

      const currentLocal = stored[key] ?? conflict.local;
      const remoteHash = await recordHash(conflict.remote);
      const writes = {};

      if (choice === 'local') {
        // Remember the bucket copy as last synced, so the sync pass uploads this browser's copy
        // conditionally on conflict.remoteEtag, and a bucket copy rewritten with the same contents
        // meanwhile (re-encrypted) still counts as unchanged.
        state[key] = { etag: conflict.remoteEtag, hash: remoteHash, keyId: conflict.remoteKeyId ?? null };
      } else if (choice === 'remote') {
        writes[key] = conflict.remote;
        state[key] = { etag: conflict.remoteEtag, hash: remoteHash, keyId: conflict.remoteKeyId ?? null };
      } else if (choice === 'both') {
        const copy = copyRecord(key, currentLocal, crypto.randomUUID());
        writes[key] = conflict.remote;
        writes[copy.key] = copy.record;
        state[key] = { etag: conflict.remoteEtag, hash: remoteHash, keyId: conflict.remoteKeyId ?? null };
      } else {
        throw new Error(`Unknown conflict resolution choice: ${choice}`);
      }

      delete conflicts[key];
      writes[SYNC_STATE_KEY] = state;
      writes[SYNC_CONFLICTS_KEY] = conflicts;
      await api.storage.local.set(writes);
    });

    if (choice === 'remote') await pruneStoredFavicons();
    return runSyncPass(fetchFn);
  });
}

// Returns true if any changed synced key differs from what was last synced, so remote writes
// applied by syncNow() don't trigger a redundant debounced sync.
async function hasUnsyncedChange(changes) {
  const syncedKeys = Object.keys(changes).filter(isSynced);
  if (!syncedKeys.length) return false;
  const { [SYNC_STATE_KEY]: state = {} } = await api.storage.local.get(SYNC_STATE_KEY);
  for (const k of syncedKeys) {
    const nextHash = await recordHash(changes[k].newValue ?? null);
    if (state[k]?.hash !== nextHash) return true;
  }
  return false;
}

// Registers the background listeners (startup, periodic alarm, debounced local changes).
export function initBackgroundSync() {
  let debounceTimer = null;

  api.runtime.onStartup.addListener(() => {
    syncNow();
  });

  api.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === PERIODIC_ALARM) syncNow();
  });

  api.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    if (!(await hasUnsyncedChange(changes))) return;
    const config = await getSyncConfig();
    if (!config.enabled || !isConfigured(config)) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      syncNow();
    }, DEBOUNCE_MS);
  });

  api.permissions?.onRemoved?.addListener(async (removed) => {
    if (!removed.data_collection?.includes(SYNC_DATA_COLLECTION)) return;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    const config = await getSyncConfig();
    if (config.enabled) await saveSyncConfig({ enabled: false });
  });

  schedulePeriodicSync();
}
