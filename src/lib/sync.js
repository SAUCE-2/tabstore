// Two-way S3-compatible sync engine. Runs in the background script (alarms, startup, debounced
// changes) and can also be called from Options or the TabStore page; navigator.locks serialises
// every pass across all extension contexts.

import { TREE_LOCK, api, collectionKey } from './store.js';
import { S3Error, endpointOrigin, originPattern, s3Client, sha256 } from './s3.js';
import {
  DELETED,
  canonicalJson,
  decodeRecord,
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
const PERIODIC_ALARM = 'tabstore-sync-periodic';
// One sync pass, or one change to the sync settings, at a time.
const SYNC_LOCK = 'tabstore-sync';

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

// Saves sync settings. Changing the target bucket or folder resets the remembered ETags and
// conflicts so records from different locations are never mixed.
export async function saveSyncConfig(patch) {
  const updated = await navigator.locks.request(SYNC_LOCK, async () => {
    const prev = await getSyncConfig();
    const next = { ...prev, ...patch };
    const interval = Number(next.intervalMinutes);
    next.intervalMinutes = Number.isFinite(interval) && interval >= 1 ? Math.round(interval) : DEFAULT_SYNC_CONFIG.intervalMinutes;
    const targetChanged =
      prev.endpoint.trim() !== next.endpoint.trim() ||
      prev.bucket.trim() !== next.bucket.trim() ||
      folderPrefix(prev.folder) !== folderPrefix(next.folder);
    const writes = { [SYNC_CONFIG_KEY]: next };
    if (targetChanged) {
      writes[SYNC_STATE_KEY] = {};
      writes[SYNC_CONFLICTS_KEY] = {};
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

async function hasEndpointPermission(endpoint) {
  if (!api.permissions) return true;
  try {
    return await api.permissions.contains({ origins: [originPattern(endpoint)] });
  } catch {
    return false;
  }
}

// Call straight from a click handler with no await before it: Firefox rejects permissions.request()
// once an awaited promise has ended the user input handler. An existing grant resolves without a prompt.
export async function requestEndpointPermission(endpoint) {
  const pattern = originPattern(endpoint);
  if (!api.permissions) return true;
  return api.permissions.request({ origins: [pattern] });
}

export async function testSyncConnection(config) {
  const client = s3Client(config);
  const objects = await client.list(folderPrefix(config.folder));
  return { count: objects.length };
}

async function formatSyncError(error, config) {
  if (error instanceof TypeError && !(await hasEndpointPermission(config.endpoint))) {
    return `Permission for ${endpointOrigin(config.endpoint)} is missing. Open Options and save your sync settings to grant it.`;
  }
  return error?.message || String(error);
}

async function setStatus(patch) {
  const prev = await getSyncStatus();
  await api.storage.local.set({ [SYNC_STATUS_KEY]: { ...prev, ...patch } });
}

// A conditional PUT that returns { etag } (the new ETag), or null when another browser wrote first
// (412), so the pass goes round again.
async function putUnlessRaced(client, key, record, etag) {
  try {
    return { etag: await client.put(key, encodeRecord(record), etag) };
  } catch (err) {
    if (err instanceof S3Error && err.status === 412) return null;
    throw err;
  }
}

// Runs one full two-way sync pass (retrying up to MAX_RETRIES times on 412 races).
export function syncNow(fetchFn) {
  return navigator.locks.request(SYNC_LOCK, async () => {
    const config = await getSyncConfig();
    if (!config.enabled || !isConfigured(config)) return { skipped: true };

    await setStatus({ state: 'syncing', error: null });
    const client = s3Client(config, fetchFn);
    const folder = config.folder;
    const prefix = folderPrefix(folder);

    try {
      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        const objects = await client.list(prefix);
        const remote = new Map();
        for (const obj of objects) {
          const k = localKey(obj.key, folder);
          if (k) remote.set(k, obj.etag);
        }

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

        const steps = plan({ local: localHashes, remote, state, paused: new Set(Object.keys(conflicts)) });
        let retry = false;

        for (const step of steps) {
          const rKey = remoteKey(step.key, folder);
          if (step.action === 'forget') {
            delete state[step.key];
          } else if (step.action === 'upload' || step.action === 'delete') {
            const record = step.action === 'upload' ? localRecords.get(step.key) : null;
            const put = await putUnlessRaced(client, rKey, record, step.etag);
            if (!put) {
              retry = true;
              continue;
            }
            state[step.key] = { etag: put.etag, hash: step.action === 'upload' ? localHashes.get(step.key) : DELETED };
          } else if (step.action === 'fetch') {
            const fetched = await client.get(rKey);
            if (!fetched) {
              retry = true;
              continue;
            }
            const remoteRecord = decodeRecord(fetched.body);
            const remoteHash = await recordHash(remoteRecord);

            // Re-read the local record under the tree lock, which every edit holds, so an edit made
            // while the request was in flight is never overwritten.
            let uploadLocal = null;
            await navigator.locks.request(TREE_LOCK, async () => {
              const current = (await api.storage.local.get(step.key))[step.key] ?? null;
              const currentHash = await recordHash(current);
              const synced = state[step.key];
              const localChanged = synced ? currentHash !== synced.hash : currentHash !== DELETED;
              const outcome = resolve({ localChanged, localHash: currentHash, remoteHash });

              if (outcome === 'same') {
                state[step.key] = { etag: fetched.etag, hash: currentHash };
              } else if (outcome === 'remote') {
                state[step.key] = { etag: fetched.etag, hash: remoteHash };
                if (remoteRecord) {
                  await api.storage.local.set({ [step.key]: remoteRecord, [SYNC_STATE_KEY]: state });
                } else {
                  await api.storage.local.set({ [SYNC_STATE_KEY]: state });
                  await api.storage.local.remove(step.key);
                }
              } else if (outcome === 'local') {
                uploadLocal = { record: current, hash: currentHash };
              } else if (outcome === 'conflict') {
                conflicts[step.key] = {
                  key: step.key,
                  local: current,
                  remote: remoteRecord,
                  remoteEtag: fetched.etag,
                  detectedAt: Date.now(),
                };
              }
            });

            if (uploadLocal) {
              const put = await putUnlessRaced(client, rKey, uploadLocal.record, fetched.etag);
              if (!put) {
                retry = true;
                continue;
              }
              state[step.key] = { etag: put.etag, hash: uploadLocal.hash };
            }
          }

          await api.storage.local.set({ [SYNC_STATE_KEY]: state, [SYNC_CONFLICTS_KEY]: conflicts });
        }

        if (!retry) break;
      }

      const lastSyncAt = Date.now();
      await setStatus({ state: 'idle', lastSyncAt, error: null });
      return { ok: true, lastSyncAt };
    } catch (error) {
      const message = await formatSyncError(error, config);
      await setStatus({ state: 'error', error: message });
      return { ok: false, error: message };
    }
  });
}

// Resolves a paused conflict:
//   'local'  — keep this browser's copy and upload it over the bucket's copy
//   'remote' — replace this browser's copy with the bucket's copy
//   'both'   — accept the bucket's copy and save this browser's copy as a new collection
export async function resolveConflict(key, choice, fetchFn) {
  await navigator.locks.request(SYNC_LOCK, async () => {
    await navigator.locks.request(TREE_LOCK, async () => {
      const stored = await api.storage.local.get([SYNC_STATE_KEY, SYNC_CONFLICTS_KEY, key]);
      const state = { ...(stored[SYNC_STATE_KEY] ?? {}) };
      const conflicts = { ...(stored[SYNC_CONFLICTS_KEY] ?? {}) };
      const conflict = conflicts[key];
      if (!conflict) return;

      const currentLocal = stored[key] ?? conflict.local;
      const remoteHash = await recordHash(conflict.remote);

      if (choice === 'local') {
        // Point syncState at the remote ETag with a sentinel hash so the next pass uploads local
        // conditionally on conflict.remoteEtag (and detects if remote moved again in the meantime).
        state[key] = { etag: conflict.remoteEtag, hash: 'resolved-local' };
      } else if (choice === 'remote') {
        await api.storage.local.set({ [key]: conflict.remote });
        state[key] = { etag: conflict.remoteEtag, hash: remoteHash };
      } else if (choice === 'both') {
        const copyId = crypto.randomUUID();
        const copy = {
          ...currentLocal,
          id: copyId,
          name: currentLocal.name ? `${currentLocal.name} (copy)` : 'Conflict copy',
          updatedAt: Date.now(),
        };
        await api.storage.local.set({ [key]: conflict.remote, [collectionKey(copyId)]: copy });
        state[key] = { etag: conflict.remoteEtag, hash: remoteHash };
      } else {
        throw new Error(`Unknown conflict resolution choice: ${choice}`);
      }

      delete conflicts[key];
      await api.storage.local.set({ [SYNC_STATE_KEY]: state, [SYNC_CONFLICTS_KEY]: conflicts });
    });
  });

  return syncNow(fetchFn);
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

  schedulePeriodicSync();
}
