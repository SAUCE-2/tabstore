// Collections and folders live in storage.local, one key per collection ("list:<id>") and one per
// folder ("folder:<id>"), so a change to one never rewrites the others and each key maps to one
// remote file once sync exists. Collection keys start "list:" because collections were called
// lists in v0.1; renaming them would lose saved tabs.

import { sortCollections } from './collections.js';

export const api = globalThis.browser ?? globalThis.chrome;

const PREFIX = 'list:';
const FOLDER_PREFIX = 'folder:';
const key = (id) => PREFIX + id;
const folderKey = (id) => FOLDER_PREFIX + id;
// Every read-modify-write of collections or folders holds this lock, across the background script
// and every open page.
const LOCK = 'tabstore-tree';

// True when a storage change touched a collection or a folder.
export const touchesTree = (changes) => Object.keys(changes).some((k) => k.startsWith(PREFIX) || k.startsWith(FOLDER_PREFIX));

export const DEFAULT_SETTINGS = { keepAfterRestore: false, excludedSites: [] };
export const ONBOARDING_KEY = 'onboardingCompleted';

export async function getOnboardingCompleted() {
  const { [ONBOARDING_KEY]: done } = await api.storage.local.get(ONBOARDING_KEY);
  return Boolean(done);
}

export async function setOnboardingCompleted(done = true) {
  await api.storage.local.set({ [ONBOARDING_KEY]: Boolean(done) });
}

export async function getCollections() {
  const all = await api.storage.local.get(null);
  return sortCollections(Object.entries(all).filter(([k]) => k.startsWith(PREFIX)).map(([, collection]) => collection));
}

export async function getFolders() {
  const all = await api.storage.local.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith(FOLDER_PREFIX))
    .map(([, folder]) => folder);
}

export async function putFolders(folders) {
  if (folders.length) await api.storage.local.set(Object.fromEntries(folders.map((f) => [folderKey(f.id), f])));
}

export async function deleteFolders(ids) {
  if (ids.length) await api.storage.local.remove(ids.map(folderKey));
}

export async function getCollection(id) {
  return (await api.storage.local.get(key(id)))[key(id)];
}

export async function putCollections(collections) {
  if (collections.length) await api.storage.local.set(Object.fromEntries(collections.map((c) => [key(c.id), c])));
}

export async function deleteCollections(ids) {
  if (ids.length) await api.storage.local.remove(ids.map(key));
}

// Read-modify-write of one collection, serialised under LOCK. `change` returns the new collection,
// the same one for no change, or null to delete it. An emptied collection is deleted too. Resolves
// to false when the collection no longer exists.
export function updateCollection(id, change) {
  return navigator.locks.request(LOCK, async () => {
    const collection = await getCollection(id);
    if (!collection) return false;
    const after = change(collection);
    if (after === collection) return true;
    if (after?.tabs.length) await putCollections([after]);
    else await deleteCollections([id]);
    return true;
  });
}

// Read-modify-write of everything in the tree, serialised under LOCK. `change` gets
// { collections, folders } and returns the collections and folders to write and the ids to delete;
// it can return the collections it changed only, as dedupeAll does.
export function updateTree(change) {
  return navigator.locks.request(LOCK, async () => {
    const [collections, folders] = await Promise.all([getCollections(), getFolders()]);
    const { changed = [], deleted = [], changedFolders = [], deletedFolders = [] } = change({ collections, folders });
    await putFolders(changedFolders);
    await putCollections(changed);
    await deleteCollections(deleted);
    await deleteFolders(deletedFolders);
  });
}

export async function getSettings() {
  const { settings } = await api.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

// Read-modify-write of the settings, serialised like updateCollection. `change` gets the current
// settings and returns the fields to change.
export function updateSettings(change) {
  return navigator.locks.request('tabstore-settings', async () => {
    const settings = await getSettings();
    await api.storage.local.set({ settings: { ...settings, ...change(settings) } });
  });
}

export function onStorageChanged(callback) {
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') callback(changes);
  });
}
