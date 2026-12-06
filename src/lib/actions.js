// Everything that touches browser tabs. The background script and the TabStore page both call
// these, and the browser tests call them directly where a real toolbar click isn't possible.
import { excludeSite, newCollection, removeTabs, siteOf, tabsInScope, tabsToSave } from './collections.js';
import { api, getCollection, getSettings, putCollections, updateCollection, updateSettings } from './store.js';

export const pageUrl = () => api.runtime.getURL('tabstore.html');

// Switch to this window's TabStore tab, or open a new pinned one. Each window gets its own.
export async function openPage(windowId) {
  // Filtered here: extension URLs aren't valid match patterns for tabs.query in Chromium.
  const existing = (await api.tabs.query({ windowId })).find((t) => t.url?.startsWith(pageUrl()));
  const page = existing ?? (await api.tabs.create({ windowId, url: pageUrl(), pinned: true, index: 0, active: false }));
  await api.tabs.update(page.id, { active: true });
  await api.windows.update(windowId, { focused: true });
  return page;
}

// The page opens first, so the window still has a tab once the saved ones close.
async function saveAndClose(windowId, tabs) {
  const toSave = tabsToSave(tabs, api.runtime.getURL(''), (await getSettings()).excludedSites);
  await openPage(windowId);
  if (!toSave.length) return null;
  const collection = newCollection(toSave);
  await putCollections([collection]);
  await api.tabs.remove(toSave.map((t) => t.id));
  return collection;
}

export async function saveWindow(windowId) {
  return saveAndClose(windowId, await api.tabs.query({ windowId }));
}

export async function saveAllWindows(windowId) {
  const windows = await api.windows.getAll({ populate: true, windowTypes: ['normal'] });
  return saveAndClose(windowId, windows.flatMap((w) => w.tabs));
}

// Saves part of a window, relative to `tab`: see tabsInScope for the scopes.
export async function saveTabs(scope, tab) {
  return saveAndClose(tab.windowId, tabsInScope(scope, await api.tabs.query({ windowId: tab.windowId }), tab));
}

export async function excludeSiteOf(url) {
  await updateSettings((s) => ({ excludedSites: excludeSite(s.excludedSites, url) }));
}

// Opens the tabs in order and returns the browser tabs it opened. A URL the browser refuses to open
// (about:newtab in Firefox, file:, javascript:) is skipped and stays in the collection, so nothing
// is lost. The tabs that opened leave the collection unless "Keep collections after restoring" is on.
async function restoreTabs(collectionId, tabs, windowId) {
  const opened = new Set();
  const created = [];
  for (const tab of tabs) {
    try {
      created.push(await api.tabs.create({ windowId, url: tab.url, active: false }));
      opened.add(tab.id);
    } catch {
      // Refused by the browser: leave it in the collection.
    }
  }
  if (opened.size && !(await getSettings()).keepAfterRestore) await updateCollection(collectionId, (c) => removeTabs(c, opened));
  return created;
}

export async function restoreCollection(collectionId, windowId) {
  const collection = await getCollection(collectionId);
  if (collection) await restoreTabs(collectionId, collection.tabs, windowId);
}

// The new window starts with the browser's new tab page, which closes once a tab has restored.
export async function restoreCollectionInNewWindow(collectionId) {
  const collection = await getCollection(collectionId);
  if (!collection) return;
  const { id, tabs } = await api.windows.create({ focused: true });
  const [start] = tabs ?? (await api.tabs.query({ windowId: id }));
  const [first] = await restoreTabs(collectionId, collection.tabs, id);
  if (!first) return;
  await api.tabs.update(first.id, { active: true });
  await api.tabs.remove(start.id);
}

// Firefox calls them private windows and Chromium incognito windows. runtime.getBrowserInfo is
// Firefox only.
export const isFirefox = Boolean(api.runtime.getBrowserInfo);

// Firefox opens a private window for an extension only if the user allowed it to run in private
// windows. Chromium opens an incognito window for any extension.
export async function privateWindowNeedsPermission() {
  return isFirefox && !(await api.extension.isAllowedIncognitoAccess());
}

// Opens the collection's web pages in a new private window and returns how many it opened. They
// stay in the collection: a private window leaves no history to find them in once it closes, and
// Chromium hides the window from an extension that isn't allowed in incognito, so there is no
// telling which tabs opened. Only http(s) URLs go in, because Firefox fails the whole window on a
// URL it won't open (file:, about:config).
export async function restoreCollectionInPrivateWindow(collectionId) {
  const collection = await getCollection(collectionId);
  if (!collection) return null;
  const url = collection.tabs.map((t) => t.url).filter(siteOf);
  if (url.length) await api.windows.create({ incognito: true, focused: true, url });
  return url.length;
}

// Opens some of a collection's tabs, in the collection's order.
export async function openTabs(collectionId, tabIds, windowId) {
  const tabs = (await getCollection(collectionId))?.tabs.filter((t) => tabIds.has(t.id)) ?? [];
  if (tabs.length) await restoreTabs(collectionId, tabs, windowId);
}
