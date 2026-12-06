// Everything that touches browser tabs. The background script and the TabStore page both call
// these, and the browser tests call them directly where a real toolbar click isn't possible.
import { addTabs, excludeSite, newCollection, removeTabs, siteOf, tabsInScope, tabsToSave } from './collections.js';
import { api, getCollection, getSettings, putCollections, updateCollection, updateSettings } from './store.js';

export const pageUrl = () => api.runtime.getURL('tabstore.html');

// Switch to this window's TabStore tab, or open a new pinned one. Each window gets its own.
// With `search`, the page (re)loads with that text in its search box.
export async function openPage(windowId, search) {
  // Filtered here: extension URLs aren't valid match patterns for tabs.query in Chromium.
  const existing = (await api.tabs.query({ windowId })).find((t) => t.url?.startsWith(pageUrl()));
  const url = search === undefined ? pageUrl() : `${pageUrl()}?${new URLSearchParams({ search })}`;
  const page = existing ?? (await api.tabs.create({ windowId, url, pinned: true, index: 0, active: false }));
  await api.tabs.update(page.id, existing && search !== undefined ? { active: true, url } : { active: true });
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

// Saves one open browser tab into a collection, just before the saved tab `beforeId` (null for the
// end), or into a new collection when `collectionId` is null, then closes it, as saving does.
// Pinned tabs, TabStore's own pages and tabs from never-saved sites are refused, like a save.
export async function saveOpenTab(tabId, collectionId, beforeId = null) {
  let tab;
  try {
    tab = await api.tabs.get(tabId);
  } catch {
    return false;
  }
  if (!tabsToSave([tab], api.runtime.getURL(''), (await getSettings()).excludedSites).length) return false;
  if (collectionId == null) await putCollections([newCollection([tab])]);
  else {
    let saved = false;
    await updateCollection(collectionId, (c) => {
      const after = addTabs(c, [tab], beforeId);
      saved = after !== c;
      return after;
    });
    if (!saved) return false;
  }
  await api.tabs.remove(tabId).catch(() => {});
  return true;
}

export async function excludeSiteOf(url) {
  await updateSettings((s) => ({ excludedSites: excludeSite(s.excludedSites, url) }));
}

// Where a restored tab opens, named after the address bar's onInputEntered dispositions. The
// TabStore page itself is never replaced: a tab meant for it opens next to it instead.
const OPEN = {
  newBackgroundTab: (url, windowId) => api.tabs.create({ windowId, url, active: false }),
  newForegroundTab: (url, windowId) => api.tabs.create({ windowId, url, active: true }),
  currentTab: async (url, windowId) => {
    const [current] = await api.tabs.query({ windowId, active: true });
    if (!current || current.url?.startsWith(pageUrl())) return OPEN.newForegroundTab(url, windowId);
    return api.tabs.update(current.id, { url });
  },
};

// Opens the tabs in order and returns the browser tabs it opened. A URL the browser refuses to open
// (about:newtab in Firefox, file:, javascript:) is skipped and stays in the collection, so nothing
// is lost. The tabs that opened leave the collection unless it is locked or "Keep collections after
// restoring" is on.
async function restoreTabs(collection, tabs, windowId, where = 'newBackgroundTab') {
  const opened = new Set();
  const created = [];
  for (const tab of tabs) {
    try {
      created.push(await OPEN[where](tab.url, windowId));
      opened.add(tab.id);
    } catch {
      // Refused by the browser: leave it in the collection.
    }
  }
  if (opened.size && !collection.locked && !(await getSettings()).keepAfterRestore) {
    await updateCollection(collection.id, (c) => removeTabs(c, opened));
  }
  return created;
}

export async function restoreCollection(collectionId, windowId) {
  const collection = await getCollection(collectionId);
  if (collection) await restoreTabs(collection, collection.tabs, windowId);
}

// The new window starts with the browser's new tab page, which closes once a tab has restored.
export async function restoreCollectionInNewWindow(collectionId) {
  const collection = await getCollection(collectionId);
  if (!collection) return;
  const { id, tabs } = await api.windows.create({ focused: true });
  const [start] = tabs ?? (await api.tabs.query({ windowId: id }));
  const [first] = await restoreTabs(collection, collection.tabs, id);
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
// `where` is one of OPEN's keys: a background tab from the TabStore page, any of them from the
// address bar.
export async function openTabs(collectionId, tabIds, windowId, where) {
  const collection = await getCollection(collectionId);
  const tabs = collection?.tabs.filter((t) => tabIds.has(t.id)) ?? [];
  if (tabs.length) await restoreTabs(collection, tabs, windowId, where);
}

export const openTab = (collectionId, tabId, windowId, where) => openTabs(collectionId, new Set([tabId]), windowId, where);
