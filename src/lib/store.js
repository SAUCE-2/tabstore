// Collections live in storage.local, one key per collection, so a change to one collection never
// rewrites the others and each key maps to one remote file once sync exists. The keys start
// "list:" because collections were called lists in v0.1; renaming them would lose saved tabs.

export const api = globalThis.browser ?? globalThis.chrome;

const PREFIX = 'list:';
const key = (id) => PREFIX + id;

export const DEFAULT_SETTINGS = { keepAfterRestore: false, excludedSites: [] };

export async function getCollections() {
  const all = await api.storage.local.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith(PREFIX))
    .map(([, collection]) => collection)
    .sort((a, b) => b.createdAt - a.createdAt);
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

// Read-modify-write of one collection, serialised across the background script and every open
// page. `change` returns the new collection, the same one for no change, or null to delete it.
// An emptied collection is deleted too.
export function updateCollection(id, change) {
  return navigator.locks.request('tabstore-collections', async () => {
    const collection = await getCollection(id);
    if (!collection) return;
    const after = change(collection);
    if (after === collection) return;
    if (after?.tabs.length) await putCollections([after]);
    else await deleteCollections([id]);
  });
}

export function withAllCollections(change) {
  return navigator.locks.request('tabstore-collections', async () => {
    const { changed = [], deleted = [] } = change(await getCollections());
    await putCollections(changed);
    await deleteCollections(deleted);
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
