// Collections and folders live in storage.local, one key per collection ("list:<id>") and one per
// folder ("folder:<id>"), so a change to one never rewrites the others and each key maps to one
// object in the bucket when syncing. Collection keys start "list:" because collections were called
// lists in v0.1; renaming them would lose saved tabs.

import { DEFAULT_SETTINGS, normaliseSettings, sortCollections } from './collections.js';
import { emptyFaviconCache, mergeFavicons, pruneFavicons } from './favicons.js';

export { DEFAULT_SETTINGS };

export const api = globalThis.browser ?? globalThis.chrome;
// runtime.getBrowserInfo is Firefox only (desktop and Android).
export const isFirefox = Boolean(api?.runtime?.getBrowserInfo);

const PREFIX = 'list:';
const FOLDER_PREFIX = 'folder:';
export const FAVICONS_KEY = 'favicons';
export const collectionKey = (id) => PREFIX + id;
export const folderKey = (id) => FOLDER_PREFIX + id;
// Every read-modify-write of collections or folders holds this lock, across the background script,
// every open page and sync.
export const TREE_LOCK = 'tabstore-tree';
export const SETTINGS_LOCK = 'tabstore-settings';
const FAVICONS_LOCK = 'tabstore-favicons';

// True when a storage change touched a collection or a folder.
export const touchesTree = (changes) => Object.keys(changes).some((k) => k.startsWith(PREFIX) || k.startsWith(FOLDER_PREFIX));

const valuesUnder = (all, prefix) => Object.entries(all).filter(([k]) => k.startsWith(prefix)).map(([, value]) => value);
const collectionEntry = (c) => [collectionKey(c.id), c];
const folderEntry = (f) => [folderKey(f.id), f];

// One storage write for every [key, value] entry, so listeners see one change.
async function putEntries(entries) {
  if (entries.length) await api.storage.local.set(Object.fromEntries(entries));
}

async function removeKeys(keys) {
  if (keys.length) await api.storage.local.remove(keys);
}

// Reads only keys starting with one of `prefixes` when storage.local.getKeys is available,
// skipping the favicon cache and sync metadata.
async function getByPrefixes(prefixes) {
  if (api.storage.local.getKeys) {
    const keys = (await api.storage.local.getKeys()).filter((k) => prefixes.some((p) => k.startsWith(p)));
    return keys.length ? api.storage.local.get(keys) : {};
  }
  return api.storage.local.get(null);
}

export async function getCollections() {
  return sortCollections(valuesUnder(await getByPrefixes([PREFIX]), PREFIX));
}

// Collections and folders read in one storage.get of the tree keys.
export async function getTree() {
  const all = await getByPrefixes([PREFIX, FOLDER_PREFIX]);
  return { collections: sortCollections(valuesUnder(all, PREFIX)), folders: valuesUnder(all, FOLDER_PREFIX) };
}

export const putFolders = (folders) => putEntries(folders.map(folderEntry));

export async function getCollection(id) {
  return (await api.storage.local.get(collectionKey(id)))[collectionKey(id)];
}

export const putCollections = (collections) => putEntries(collections.map(collectionEntry));

export const deleteCollections = (ids) => writeTree(() => ({ deleted: ids }));

// Writes the patch `read` returns under TREE_LOCK, then drops favicons no saved tab uses any more.
async function writeTree(read) {
  await navigator.locks.request(TREE_LOCK, async () => {
    const { changed = [], deleted = [], changedFolders = [], deletedFolders = [] } = await read();
    await putEntries([...changedFolders.map(folderEntry), ...changed.map(collectionEntry)]);
    await removeKeys([...deleted.map(collectionKey), ...deletedFolders.map(folderKey)]);
  });
  await pruneStoredFavicons();
}

// Read-modify-write of one collection, serialised under TREE_LOCK. `change` returns the new collection,
// the same one for no change, or null to delete it. An emptied collection is deleted too. Resolves
// to false when the collection no longer exists.
export async function updateCollection(id, change) {
  let found;
  await writeTree(async () => {
    const collection = await getCollection(id);
    found = Boolean(collection);
    if (!found) return {};
    const after = change(collection);
    if (after === collection) return {};
    return after?.tabs.length ? { changed: [after] } : { deleted: [id] };
  });
  return found;
}

// Read-modify-write of everything in the tree, serialised under TREE_LOCK. `change` gets
// { collections, folders } and returns the collections and folders to write and the ids to delete;
// it can return the collections it changed only, as dedupeAll does.
export const updateTree = (change) => writeTree(async () => change(await getTree()));

// Local-only favicon cache, kept on Firefox only: Chromium has its /_favicon/ endpoint.
// Never synced: sync-plan.js only syncs collections, folders and settings.
export async function getFavicons() {
  const { [FAVICONS_KEY]: favicons = emptyFaviconCache() } = await api.storage.local.get(FAVICONS_KEY);
  return favicons;
}

export async function cacheFavicons(tabs) {
  if (!isFirefox) return;
  await navigator.locks.request(FAVICONS_LOCK, async () => {
    const { [FAVICONS_KEY]: current } = await api.storage.local.get(FAVICONS_KEY);
    const next = mergeFavicons(current, tabs);
    if (next !== current && Object.keys(next.byUrl).length) await api.storage.local.set({ [FAVICONS_KEY]: next });
  });
}

// Drops cached favicons whose URLs are no longer in any saved collection. Fast no-op when empty.
export function pruneStoredFavicons() {
  return navigator.locks.request(FAVICONS_LOCK, async () => {
    const { [FAVICONS_KEY]: current } = await api.storage.local.get(FAVICONS_KEY);
    if (!current || !Object.keys(current.byUrl).length) return;
    const collections = await getCollections();
    const keptUrls = new Set(collections.flatMap((c) => c.tabs.map((t) => t.url)));
    const next = pruneFavicons(current, keptUrls);
    if (next === current) return;
    if (Object.keys(next.byUrl).length) await api.storage.local.set({ [FAVICONS_KEY]: next });
    else await api.storage.local.remove(FAVICONS_KEY);
  });
}

export async function getSettings() {
  const { settings } = await api.storage.local.get('settings');
  return normaliseSettings(settings);
}

// Read-modify-write of the settings, serialised like updateCollection. `change` gets the current
// settings and returns the fields to change. Writing them drops a legacy `useActionPopup`.
export function updateSettings(change) {
  return navigator.locks.request(SETTINGS_LOCK, async () => {
    const settings = await getSettings();
    await api.storage.local.set({ settings: { ...settings, ...change(settings) } });
  });
}

export function onStorageChanged(callback) {
  const listener = (changes, area) => {
    if (area === 'local') callback(changes);
  };
  api.storage.onChanged.addListener(listener);
  return () => api.storage.onChanged.removeListener(listener);
}
