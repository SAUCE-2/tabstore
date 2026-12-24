// Two-way S3-compatible sync engine. Runs in the background script (alarms, startup, debounced
// changes) and can also be called from Options or the TabStore page; navigator.locks serialises
// every pass across all extension contexts. What each step decides lives in sync-plan.js and
// encryption.js; this file reads and writes storage, the bucket, alarms and permissions.

import { randomId } from './collections.js';
import { SETTINGS_LOCK, TREE_LOCK, api, isFirefox, pruneStoredFavicons } from './store.js';
import { endpointOrigin, noConditionalWrites, originPattern, s3Client } from './s3.js';
import { MARKER_NAME, MissingMarkerError, createMarker, markerKeyId, openRecord, sealRecord, sealingKey, unlockMarker } from './encryption.js';
import {
  conflictId,
  encodeRecord,
  folderPrefix,
  hasUnsyncedChange,
  isSynced,
  localHashes,
  localKey,
  plan,
  recordHash,
  recordKind,
  remoteEtags,
  remoteKey,
  resolution,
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

// An object kept in storage.local, over its defaults.
async function stored(name, defaults) {
  const { [name]: value } = await api.storage.local.get(name);
  return { ...defaults, ...value };
}

export const getSyncConfig = () => stored(SYNC_CONFIG_KEY, DEFAULT_SYNC_CONFIG);

export const getSyncStatus = () => stored(SYNC_STATUS_KEY, DEFAULT_SYNC_STATUS);

export const getSyncConflicts = () => stored(SYNC_CONFLICTS_KEY);

export const isConfigured = (config) => ['endpoint', 'bucket', 'accessKeyId', 'secretAccessKey'].every((field) => config[field]?.trim());

const isOn = (config) => config.enabled && isConfigured(config);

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
  const { [ENCRYPTED_TARGETS_ITEM]: targets = [] } = await api.storage.local.get(ENCRYPTED_TARGETS_ITEM);
  return targets;
}

const isEncryptedTarget = async (config) => (await encryptedTargets()).includes(targetId(config));

// Saves sync settings. Changing the target bucket or folder resets the remembered ETags and
// conflicts so records from different locations are never mixed.
export async function saveSyncConfig(patch) {
  const updated = await navigator.locks.request(SYNC_LOCK, async () => {
    const prev = await getSyncConfig();
    const next = { ...prev, ...patch };
    const interval = Number(next.intervalMinutes);
    next.intervalMinutes = Number.isFinite(interval) && interval >= 1 ? Math.round(interval) : DEFAULT_SYNC_CONFIG.intervalMinutes;
    const writes = { [SYNC_CONFIG_KEY]: next };
    if (targetId(prev) !== targetId(next)) {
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
    if (!isOn(config)) {
      if (alarm) await api.alarms.clear(PERIODIC_ALARM);
    } else if (alarm?.periodInMinutes !== config.intervalMinutes) {
      await api.alarms.create(PERIODIC_ALARM, { periodInMinutes: config.intervalMinutes });
    }
  });
}

const isUnsupportedDataCollectionError = (error) => /data_collection/i.test(error.message);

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
    return { ok: false, error: error.message || `Permission to sync with ${origin} was not granted.` };
  }
  return { ok: true };
}

// The object testSyncConnection leaves in the bucket folder, under a name sync ignores.
const CONNECTION_TEST_NAME = 'tabstore-connection-test';

// Lists the bucket folder, and checks that the storage refuses to create an object that already
// exists: sync relies on that to never overwrite another browser's changes. TabStore asks for no
// permission to delete, so the object stays and later tests find it there.
export async function testSyncConnection(config) {
  const client = s3Client(config);
  const folder = folderPrefix(config.folder);
  const objects = await client.list(folder);
  const name = folder + CONNECTION_TEST_NAME;
  const createsIt = () => client.put(name, '{}', null);
  if ((await createsIt()) && (await createsIt())) throw noConditionalWrites();
  return { count: objects.filter((o) => o.key !== name).length };
}

// The message for a failed pass. A request that failed outright (TypeError) to an endpoint this
// browser has no permission for says so.
async function errorMessage(error, endpoint) {
  if (error instanceof TypeError && !(await hasEndpointPermission(endpoint))) {
    return `Permission to sync with ${endpointOrigin(endpoint)} is missing. Open Options and save your sync settings to grant it.`;
  }
  return error.message || String(error);
}

async function getKey() {
  const { [ENCRYPTION_KEY_ITEM]: session } = await api.storage.session.get(ENCRYPTION_KEY_ITEM);
  if (session) return { ...session, untilBrowserCloses: true };
  const { [ENCRYPTION_KEY_ITEM]: local } = await api.storage.local.get(ENCRYPTION_KEY_ITEM);
  return local;
}

async function forgetKey() {
  await Promise.all([api.storage.session.remove(ENCRYPTION_KEY_ITEM), api.storage.local.remove(ENCRYPTION_KEY_ITEM)]);
}

async function storeKey({ id, raw }, untilBrowserCloses) {
  await forgetKey();
  await (untilBrowserCloses ? api.storage.session : api.storage.local).set({ [ENCRYPTION_KEY_ITEM]: { id, raw } });
}

const markerName = (config) => folderPrefix(config.folder) + MARKER_NAME;

// The key to seal records with on this round of a pass (see sealingKey), from the round's listing.
async function encryptionKey(client, objects, config) {
  const name = markerName(config);
  const marker = objects.some((o) => o.key === name) ? await client.get(name) : null;
  return sealingKey(await getKey(), marker?.body, await isEncryptedTarget(config));
}

// Whether the bucket folder is encrypted, and whether this browser holds its key.
export async function getEncryptionStatus(config) {
  const [key, marker] = await Promise.all([getKey(), s3Client(config).get(markerName(config))]);
  const unlocked = Boolean(key && marker && (await markerKeyId(marker.body)) === key.id);
  return { encrypted: Boolean(marker), unlocked, untilBrowserCloses: unlocked && Boolean(key.untilBrowserCloses) };
}

// This browser's key from the passphrase, { key, created }: the bucket folder's when it is
// encrypted already, or a new marker's.
async function folderKey(client, config, passphrase) {
  const name = markerName(config);
  let marker = await client.get(name);
  if (!marker) {
    // A new marker gets a new salt, so records sealed under a lost marker could never be opened
    // again: a folder known to be encrypted that still holds records needs its marker back.
    if ((await isEncryptedTarget(config)) && (await client.list(folderPrefix(config.folder))).some((o) => localKey(o.key, config.folder))) {
      throw new MissingMarkerError();
    }
    const created = await createMarker(passphrase);
    if (await client.put(name, created.body, null)) return { key: created.key, created: true };
    // Another browser encrypted the folder first: this passphrase has to match theirs.
    marker = await client.get(name);
    if (!marker) throw new Error('The encryption settings in the bucket changed. Try again.');
  }
  return { key: await unlockMarker(marker.body, passphrase), created: false };
}

// Encrypts the bucket folder with this passphrase, or unlocks it when it is encrypted already.
// Resolves to true when it turned encryption on; the next sync re-uploads every record sealed.
// With enableSync, it also turns sync on for that same folder, so sync never starts on a folder
// that failed to encrypt. With `expected` (a config), it refuses when the settings now name
// another folder.
export async function enterPassphrase(passphrase, { untilBrowserCloses = false, enableSync = false, expected } = {}) {
  const created = await navigator.locks.request(SYNC_LOCK, async () => {
    const config = await getSyncConfig();
    const target = targetId(config);
    if (expected && targetId(expected) !== target) throw new Error('The sync settings changed meanwhile. Try again.');
    const { key, created } = await folderKey(s3Client(config), config, passphrase);
    await storeKey(key, untilBrowserCloses);
    const targets = await encryptedTargets();
    await api.storage.local.set({
      [ENCRYPTED_TARGETS_ITEM]: targets.includes(target) ? targets : [...targets, target],
      ...(enableSync && { [SYNC_CONFIG_KEY]: { ...config, enabled: true } }),
    });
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

// A pass works on { client, folder, key, keyId, state, conflicts, raced, applied }: the round's
// sealing key, the sync state and paused conflicts as saved after each step, whether the round lost
// a race to another browser (so the pass goes round again), and whether it changed a record here.

const saveState = (pass, writes) => api.storage.local.set({ ...writes, [SYNC_STATE_KEY]: pass.state, [SYNC_CONFLICTS_KEY]: pass.conflicts });

// The bucket body for a record (null or undefined: a tombstone), sealed when the folder is encrypted.
const recordBody = async (key, name, record) => (key ? sealRecord(key, name, encodeRecord(record)) : encodeRecord(record));

// A conditional PUT of this browser's copy of a record, remembered as synced unless another
// browser wrote first.
async function upload(pass, key, record, etag) {
  const put = await pass.client.put(remoteKey(key, pass.folder), await recordBody(pass.key, key, record), etag);
  if (put) pass.state[key] = { etag: put.etag, hash: await recordHash(record), keyId: pass.keyId };
  else pass.raced = true;
}

// upload, delete or forget: this browser's copy (undefined once deleted here) replaces the bucket's.
async function writeStep(pass, { key, action, etag }, record) {
  if (action === 'forget') delete pass.state[key];
  else await upload(pass, key, record, etag);
  await saveState(pass);
}

// Writes the bucket's copy here (null: deletes it here) with the sync state.
async function applyRemote(pass, key, record) {
  if (record) {
    await saveState(pass, { [key]: record });
  } else {
    // Removed before the state is saved: a pass cut off in between then finds it deleted on both
    // sides, where the other order would upload it again over the bucket's tombstone.
    await api.storage.local.remove(key);
    await saveState(pass);
  }
  pass.applied = true;
}

// Settles the bucket's copy against this browser's, re-read under the tree lock that every edit
// holds, so an edit made while the request was in flight is never overwritten. Resolves to this
// browser's copy ({ record }) when it should replace the bucket's, or null.
async function settle(pass, key, remote) {
  const { [key]: record } = await api.storage.local.get(key);
  const synced = pass.state[key];
  const outcome = resolve({ localHash: await recordHash(record), remoteHash: remote.hash, syncedHash: synced?.hash, justChosen: Boolean(synced && !synced.etag) });
  if (outcome === 'local') return { record };
  if (outcome === 'conflict') {
    pass.conflicts[key] = { id: randomId(), key, local: record, remote: remote.record, remoteEtag: remote.etag, remoteKeyId: remote.keyId, detectedAt: Date.now() };
  } else {
    pass.state[key] = { etag: remote.etag, hash: remote.hash, keyId: remote.keyId };
  }
  if (outcome === 'remote') await applyRemote(pass, key, remote.record);
  else await saveState(pass);
  return null;
}

// The lock that edits to `key` hold, so sync never overwrites a local edit in progress.
const recordLock = (key) => (recordKind(key) === 'settings' ? SETTINGS_LOCK : TREE_LOCK);

// fetch: the bucket's copy changed since the last sync.
async function fetchStep(pass, { key }) {
  const fetched = await pass.client.get(remoteKey(key, pass.folder));
  if (!fetched) {
    pass.raced = true;
    return;
  }
  const { record, keyId } = await openRecord(pass.key, key, fetched.body);
  // A record sealed under another key, or none, is uploaded again on the next round.
  if (keyId !== pass.keyId) pass.raced = true;
  const remote = { record, keyId, etag: fetched.etag, hash: await recordHash(record) };
  const local = await navigator.locks.request(recordLock(key), () => settle(pass, key, remote));
  if (!local) return;
  await upload(pass, key, local.record, fetched.etag);
  await saveState(pass);
}

// The bucket's copy of a paused record when it still has this ETag, opened.
async function currentCopy(pass, key, etag) {
  const fetched = await pass.client.get(remoteKey(key, pass.folder));
  return fetched?.etag === etag ? openRecord(pass.key, key, fetched.body) : null;
}

// A paused conflict's bucket copy (with this ETag) is sealed too, without resolving the conflict.
// When another browser has changed that copy since, the current one is sealed instead, and the
// conflict goes on remembering the copy it paused on.
async function sealConflictCopy(pass, conflict, etag) {
  if (!etag) return;
  const paused = etag === conflict.remoteEtag;
  const copy = paused ? { record: conflict.remote, keyId: conflict.remoteKeyId } : await currentCopy(pass, conflict.key, etag);
  if (!copy || copy.keyId === pass.keyId) return;
  const put = await pass.client.put(remoteKey(conflict.key, pass.folder), await recordBody(pass.key, conflict.key, copy.record), etag);
  if (!put || !paused) return;
  pass.conflicts[conflict.key] = { ...conflict, remoteEtag: put.etag, remoteKeyId: pass.keyId };
  await api.storage.local.set({ [SYNC_CONFLICTS_KEY]: pass.conflicts });
}

// One round of a pass: list the bucket, seal paused conflicts' bucket copies when the folder is
// encrypted, then carry out the plan.
async function syncRound(pass, config) {
  const objects = await pass.client.list(folderPrefix(pass.folder));
  pass.key = await encryptionKey(pass.client, objects, config);
  pass.keyId = pass.key?.id ?? null;
  const all = await api.storage.local.get(null);
  Object.assign(pass, { state: { ...all[SYNC_STATE_KEY] }, conflicts: { ...all[SYNC_CONFLICTS_KEY] }, raced: false });
  const remote = remoteEtags(objects, pass.folder);
  if (pass.key) for (const conflict of Object.values(pass.conflicts)) await sealConflictCopy(pass, conflict, remote.get(conflict.key));
  const steps = plan({ local: await localHashes(all), remote, state: pass.state, paused: new Set(Object.keys(pass.conflicts)), keyId: pass.keyId });
  for (const step of steps) {
    if (step.action === 'fetch') await fetchStep(pass, step);
    else await writeStep(pass, step, all[step.key]);
  }
}

// Rounds of a pass, going round again (up to MAX_RETRIES rounds) while one races another browser.
async function syncRounds(client, config) {
  const pass = { client, folder: config.folder, raced: true, applied: false };
  for (let round = 1; pass.raced && round <= MAX_RETRIES; round++) await syncRound(pass, config);
  if (pass.applied) await pruneStoredFavicons();
  if (pass.raced) throw new Error('Sync conflicted with another browser repeatedly. Try again.');
}

// Runs one full two-way sync pass. Caller must hold SYNC_LOCK.
async function runSyncPass(fetchFn) {
  const config = await getSyncConfig();
  if (!isOn(config)) return { skipped: true };

  await setStatus({ state: 'syncing', error: null });
  const client = s3Client(config, fetchFn);
  try {
    await syncRounds(client, config);
    const lastSyncAt = Date.now();
    await setStatus({ state: 'idle', lastSyncAt, error: null });
    return { ok: true, lastSyncAt };
  } catch (error) {
    const message = await errorMessage(error, config.endpoint);
    await setStatus({ state: 'error', error: message });
    return { ok: false, error: message };
  }
}

export function syncNow(fetchFn) {
  return navigator.locks.request(SYNC_LOCK, () => runSyncPass(fetchFn));
}

// Writes what resolving a paused conflict writes (see resolution), and remembers the contents of the
// bucket copy as last synced, but no ETag: the bucket may have changed while the conflict was paused.
// The next pass therefore reads the bucket's copy again, where a deletion loses to the choice and an
// edit doesn't (see resolve); one rewritten with the same contents (re-encrypted) is unchanged.
// When `shown` is no longer the conflict paused on its record, it writes nothing and resolves to
// { ok: false, current }, with the one that is, if any.
async function applyResolution(shown, choice) {
  const { key } = shown;
  const { [SYNC_STATE_KEY]: state, [SYNC_CONFLICTS_KEY]: paused = {}, [key]: local } = await api.storage.local.get([SYNC_STATE_KEY, SYNC_CONFLICTS_KEY, key]);
  const { [key]: conflict, ...conflicts } = paused;
  if (!conflict || conflictId(conflict) !== conflictId(shown)) return { ok: false, current: conflict };
  const synced = { hash: await recordHash(conflict.remote), keyId: conflict.remoteKeyId };
  await api.storage.local.set({
    ...resolution(key, choice, conflict, local),
    [SYNC_STATE_KEY]: { ...state, [key]: synced },
    [SYNC_CONFLICTS_KEY]: conflicts,
  });
  return null;
}

// Resolves the paused conflict the user was shown with 'local', 'remote' or 'both' (see resolution),
// then syncs. A choice applies only to that conflict: another page may have resolved it while this
// waited, and a newer one on the same record has copies the user hasn't seen (see applyResolution).
export function resolveConflict(shown, choice, fetchFn) {
  return navigator.locks.request(SYNC_LOCK, async () => {
    const refused = await navigator.locks.request(recordLock(shown.key), () => applyResolution(shown, choice));
    if (refused) return refused;
    if (choice === 'remote' && recordKind(shown.key) !== 'settings') await pruneStoredFavicons();
    return runSyncPass(fetchFn);
  });
}

let debounceTimer = null;

// Syncs once local edits pause for DEBOUNCE_MS, but not for the writes a sync pass applied itself.
async function onStorageChanged(changes, area) {
  if (area !== 'local') return;
  if (changes[SYNC_CONFIG_KEY] && !isOn(changes[SYNC_CONFIG_KEY].newValue ?? {})) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (!Object.keys(changes).some(isSynced)) return;
  const { [SYNC_STATE_KEY]: state } = await api.storage.local.get(SYNC_STATE_KEY);
  if (!(await hasUnsyncedChange(changes, state)) || !isOn(await getSyncConfig())) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    syncNow();
  }, DEBOUNCE_MS);
}

// Firefox: revoking the data collection permission in about:addons turns sync off.
async function onPermissionsRemoved(removed) {
  if (!removed.data_collection?.includes(SYNC_DATA_COLLECTION)) return;
  clearTimeout(debounceTimer);
  debounceTimer = null;
  if ((await getSyncConfig()).enabled) await saveSyncConfig({ enabled: false });
}

// Registers the background listeners (startup, periodic alarm, debounced local changes).
export function initBackgroundSync() {
  api.runtime.onStartup.addListener(() => syncNow());
  api.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === PERIODIC_ALARM) syncNow();
  });
  api.storage.onChanged.addListener(onStorageChanged);
  api.permissions?.onRemoved?.addListener(onPermissionsRemoved);
  schedulePeriodicSync();
}
