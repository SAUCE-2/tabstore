// Collections and folders live in storage.local, one key per collection ("list:<id>") and one per
// folder ("folder:<id>"), so a change to one never rewrites the others and each key maps to one
// object in the bucket when syncing. Collection keys start "list:" because collections were called
// lists in v0.1; renaming them would lose saved tabs.

import { resolveToolbarAction, sortCollections } from './collections.js';
import { emptyFaviconCache, mergeFavicons, pruneFavicons } from './favicons.js';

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
const FAVICONS_LOCK = 'tabstore-favicons';

// True when a storage change touched a collection or a folder.
export const touchesTree = (changes) => Object.keys(changes).some((k) => k.startsWith(PREFIX) || k.startsWith(FOLDER_PREFIX));

export const DEFAULT_SETTINGS = {
  keepAfterRestore: false,
  discardRestoredTabs: false,
  restoreTarget: 'current',
  focusClickedTab: false,
  urlDisplay: 'full',
  toolbarAction: 'window',
  skipDuplicates: false,
  savePinnedTabs: false,
  excludedSites: [],
  copyFormat: 'url-title',
};

const valuesUnder = (all, prefix) => Object.entries(all).filter(([k]) => k.startsWith(prefix)).map(([, value]) => value);

export async function getCollections() {
  return sortCollections(valuesUnder(await api.storage.local.get(null), PREFIX));
}

// Collections and folders from one read of storage, so the two always match.
export async function getTree() {
  const all = await api.storage.local.get(null);
  return { collections: sortCollections(valuesUnder(all, PREFIX)), folders: valuesUnder(all, FOLDER_PREFIX) };
}

export async function putFolders(folders) {
  if (folders.length) await api.storage.local.set(Object.fromEntries(folders.map((f) => [folderKey(f.id), f])));
}

export async function getCollection(id) {
  return (await api.storage.local.get(collectionKey(id)))[collectionKey(id)];
}

export async function putCollections(collections) {
  if (collections.length) await api.storage.local.set(Object.fromEntries(collections.map((c) => [collectionKey(c.id), c])));
}

export async function deleteCollections(ids) {
  if (!ids.length) return;
  await api.storage.local.remove(ids.map(collectionKey));
  await pruneStoredFavicons();
}

// Read-modify-write of one collection, serialised under TREE_LOCK. `change` returns the new collection,
// the same one for no change, or null to delete it. An emptied collection is deleted too. Resolves
// to false when the collection no longer exists.
export async function updateCollection(id, change) {
  let removedTabs = false;
  const found = await navigator.locks.request(TREE_LOCK, async () => {
    const collection = await getCollection(id);
    if (!collection) return false;
    const after = change(collection);
    if (after === collection) return true;
    if (after?.tabs.length) {
      await putCollections([after]);
      removedTabs = after.tabs.length < collection.tabs.length;
    } else {
      await api.storage.local.remove(collectionKey(id));
      removedTabs = true;
    }
    return true;
  });
  if (removedTabs) await pruneStoredFavicons();
  return found;
}

// Read-modify-write of everything in the tree, serialised under TREE_LOCK. `change` gets
// { collections, folders } and returns the collections and folders to write and the ids to delete;
// it can return the collections it changed only, as dedupeAll does.
export async function updateTree(change) {
  let mayHaveRemoved = false;
  await navigator.locks.request(TREE_LOCK, async () => {
    const { collections, folders } = await getTree();
    const { changed = [], deleted = [], changedFolders = [], deletedFolders = [] } = change({ collections, folders });
    const writes = {
      ...Object.fromEntries(changedFolders.map((f) => [folderKey(f.id), f])),
      ...Object.fromEntries(changed.map((c) => [collectionKey(c.id), c])),
    };
    const removals = [...deleted.map(collectionKey), ...deletedFolders.map(folderKey)];
    if (Object.keys(writes).length) await api.storage.local.set(writes);
    if (removals.length) await api.storage.local.remove(removals);
    mayHaveRemoved = deleted.length > 0 || changed.length > 0;
  });
  if (mayHaveRemoved) await pruneStoredFavicons();
}

// Local-only favicon cache (used on Firefox where Chromium's /_favicon/ endpoint does not exist).
// Never synced: sync-plan.js only syncs "list:" keys.
export async function getFavicons() {
  const { [FAVICONS_KEY]: favicons } = await api.storage.local.get(FAVICONS_KEY);
  return favicons ?? emptyFaviconCache();
}

export function cacheFavicons(tabs) {
  if (!tabs?.length) return Promise.resolve();
  return navigator.locks.request(FAVICONS_LOCK, async () => {
    const { [FAVICONS_KEY]: current } = await api.storage.local.get(FAVICONS_KEY);
    const next = mergeFavicons(current, tabs);
    if (next !== (current ?? null) && Object.keys(next.byUrl).length) {
      await api.storage.local.set({ [FAVICONS_KEY]: next });
    }
  });
}

// Drops cached favicons whose URLs are no longer in any saved collection. Fast no-op when empty.
export function pruneStoredFavicons() {
  return navigator.locks.request(FAVICONS_LOCK, async () => {
    const { [FAVICONS_KEY]: current } = await api.storage.local.get(FAVICONS_KEY);
    if (!current || !Object.keys(current.byUrl ?? {}).length) return;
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
  const merged = { ...DEFAULT_SETTINGS, ...settings, toolbarAction: resolveToolbarAction(settings) };
  delete merged.useActionPopup;
  return merged;
}

// Read-modify-write of the settings, serialised like updateCollection. `change` gets the current
// settings and returns the fields to change.
export function updateSettings(change) {
  return navigator.locks.request('tabstore-settings', async () => {
    const settings = await getSettings();
    const patch = change(settings);
    const merged = { ...settings, ...patch };
    if (patch && 'useActionPopup' in patch && !('toolbarAction' in patch)) {
      merged.toolbarAction = patch.useActionPopup ? 'popup' : merged.toolbarAction === 'popup' ? 'window' : merged.toolbarAction;
    }
    delete merged.useActionPopup;
    await api.storage.local.set({ settings: merged });
  });
}

export function onStorageChanged(callback) {
  const listener = (changes, area) => {
    if (area === 'local') callback(changes);
  };
  api.storage.onChanged.addListener(listener);
  return () => api.storage.onChanged.removeListener(listener);
}
