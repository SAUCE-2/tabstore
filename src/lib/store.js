// Lists live in storage.local, one key per list ("list:<id>"), so a change to one list never
// rewrites the others and each key maps to one remote file once sync exists.

export const api = globalThis.browser ?? globalThis.chrome;

const PREFIX = 'list:';
const key = (id) => PREFIX + id;

export const DEFAULT_SETTINGS = { keepAfterRestore: false };

export async function getLists() {
  const all = await api.storage.local.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith(PREFIX))
    .map(([, list]) => list)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function getList(id) {
  return (await api.storage.local.get(key(id)))[key(id)];
}

export async function putLists(lists) {
  if (lists.length) await api.storage.local.set(Object.fromEntries(lists.map((l) => [key(l.id), l])));
}

export async function deleteLists(ids) {
  if (ids.length) await api.storage.local.remove(ids.map(key));
}

// Read-modify-write of one list, serialised across the background script and every open page.
// `change` returns the new list, the same list for no change, or null to delete it. An emptied
// list is deleted too.
export function updateList(id, change) {
  return navigator.locks.request('tabstore-lists', async () => {
    const list = await getList(id);
    if (!list) return;
    const after = change(list);
    if (after === list) return;
    if (after?.tabs.length) await putLists([after]);
    else await deleteLists([id]);
  });
}

export function withAllLists(change) {
  return navigator.locks.request('tabstore-lists', async () => {
    const { changed = [], deleted = [] } = change(await getLists());
    await putLists(changed);
    await deleteLists(deleted);
  });
}

export async function getSettings() {
  const { settings } = await api.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

export async function setSettings(patch) {
  await api.storage.local.set({ settings: { ...(await getSettings()), ...patch } });
}

export function onStorageChanged(callback) {
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') callback(changes);
  });
}
