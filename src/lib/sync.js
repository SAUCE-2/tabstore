// Two-way S3-compatible sync engine. Runs in the background script (alarms, startup, debounced
// changes) and can also be called from Options or the TabStore page; navigator.locks serialises
// every pass across all extension contexts.

import { api } from './store.js';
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
export const SYNC_STATE_KEY = 'syncState';
export const SYNC_CONFLICTS_KEY = 'syncConflicts';
export const SYNC_STATUS_KEY = 'syncStatus';
export const PERIODIC_ALARM = 'tabstore-sync-periodic';

export const DEFAULT_SYNC_CONFIG = {
  enabled: false,
  endpoint: '',
  region: 'auto',
  bucket: '',
  folder: 'tabstore/',
  accessKeyId: '',
  secretAccessKey: '',
  intervalMinutes: 15,
};

export const DEFAULT_SYNC_STATUS = {
  state: 'idle',
  lastSyncAt: null,
  error: null,
};

const MAX_RETRIES = 3;
const DEBOUNCE_MS = 3000;

export const recordHash = async (record) => (record ? sha256(canonicalJson(record)) : DELETED);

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
  const updated = await navigator.locks.request('tabstore-sync', async () => {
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
  await schedulePeriodicSync(updated);
  return updated;
}

export async function schedulePeriodicSync(config) {
  if (!api.alarms) return;
  const cfg = config ?? (await getSyncConfig());
  await api.alarms.clear(PERIODIC_ALARM);
  if (cfg.enabled && isConfigured(cfg)) {
    api.alarms.create(PERIODIC_ALARM, { periodInMinutes: cfg.intervalMinutes });
  }
}

export async function hasEndpointPermission(endpoint) {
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

// Runs one full two-way sync pass (retrying up to MAX_RETRIES times on 412 races).
export function syncNow(fetchFn) {
  return navigator.locks.request('tabstore-sync', async () => {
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
          } else if (step.action === 'upload') {
            const record = localRecords.get(step.key);
            try {
              const etag = await client.put(rKey, encodeRecord(record), step.etag);
              state[step.key] = { etag, hash: localHashes.get(step.key) };
            } catch (err) {
              if (err instanceof S3Error && err.status === 412) {
                retry = true;
                continue;
              }
              throw err;
            }
          } else if (step.action === 'delete') {
            try {
              const etag = await client.put(rKey, encodeRecord(null), step.etag);
              state[step.key] = { etag, hash: DELETED };
            } catch (err) {
              if (err instanceof S3Error && err.status === 412) {
                retry = true;
                continue;
              }
              throw err;
            }
          } else if (step.action === 'fetch') {
            const fetched = await client.get(rKey);
            if (!fetched) {
              retry = true;
              continue;
            }
            const remoteRecord = decodeRecord(fetched.body);
            const remoteHash = await recordHash(remoteRecord);

            // Re-read the local record under the collections lock so an edit made while the
            // network request was in flight is never overwritten.
            let uploadLocal = null;
            await navigator.locks.request('tabstore-collections', async () => {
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
              try {
                const etag = await client.put(rKey, encodeRecord(uploadLocal.record), fetched.etag);
                state[step.key] = { etag, hash: uploadLocal.hash };
              } catch (err) {
                if (err instanceof S3Error && err.status === 412) {
                  retry = true;
                  continue;
                }
                throw err;
              }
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
  await navigator.locks.request('tabstore-sync', async () => {
    await navigator.locks.request('tabstore-collections', async () => {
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
        await api.storage.local.set({ [key]: conflict.remote, [`list:${copyId}`]: copy });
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

  api.runtime.onInstalled.addListener(() => {
    schedulePeriodicSync();
  });

  if (api.alarms) {
    api.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === PERIODIC_ALARM) syncNow();
    });
  }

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
