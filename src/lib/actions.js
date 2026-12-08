// Everything that touches browser tabs. The background script and the TabStore page both call
// these, and the browser tests call them directly where a real toolbar click isn't possible.
import {
  addTabs,
  excludeSite,
  newCollection,
  planWindowCollections,
  removeTabs,
  shouldRestoreInNewWindow,
  siteOf,
  skipSavedDuplicates,
  tabCreateOptions,
  tabsInScope,
  tabsToSave,
  toolbarScope,
} from './collections.js';
import { resolveCommand } from './shortcuts.js';
import {
  api,
  cacheFavicons,
  getCollection,
  getCollections,
  getSettings,
  isFirefox,
  putCollections,
  updateCollection,
  updateSettings,
} from './store.js';
import { discardStep, pageAddress } from './tab-plan.js';

export { isFirefox };
export const pageUrl = () => api.runtime.getURL('tabstore.html');

// Firefox for Android has no windows API; omit windowId when none is available.
const windowQuery = (windowId) => (windowId == null ? {} : { windowId });
const windowTabs = (windowId) => api.tabs.query(windowQuery(windowId));

export async function currentWindowId() {
  return api.windows ? (await api.windows.getCurrent()).id : undefined;
}

// The active tab in the last-focused window, for keyboard commands and the address bar, which
// Firefox for Android doesn't have.
export async function activeTab() {
  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

// Firefox for Android does not support pinned tabs.
async function createPage(windowId, url) {
  const options = { ...windowQuery(windowId), url };
  try {
    return await api.tabs.create({ ...options, pinned: true, index: 0 });
  } catch {
    return api.tabs.create(options);
  }
}

// Switch to this window's TabStore tab, or open a new pinned one. Each window gets its own.
// With `search`, the page (re)loads with that text in its search box. With `collectionId`, the page
// shows that collection; an open page only changes its URL hash, so it does not reload.
export async function openPage(windowId, options) {
  const url = pageAddress(pageUrl(), options);
  const existing = (await windowTabs(windowId)).find((t) => t.url.startsWith(pageUrl()));
  const page = existing || (await createPage(windowId, url));
  await api.tabs.update(page.id, existing && url !== pageUrl() ? { active: true, url } : { active: true });
  if (api.windows && windowId != null) await api.windows.update(windowId, { focused: true });
  return page;
}

// Which of `tabs` a save takes: `eligible` leave the window, and `toSave` are stored. TabStore's own
// pages, never-saved sites, pages TabStore couldn't reopen and (unless savePinnedTabs is on) pinned
// tabs are not eligible. With skipDuplicates on, URLs already saved or repeated are not stored
// again, but those tabs still close because their URLs are stored.
async function chooseTabs(tabs) {
  const settings = await getSettings();
  const eligible = tabsToSave(tabs, api.runtime.getURL(''), settings.excludedSites, {
    savePinnedTabs: settings.savePinnedTabs,
    isFirefox,
  });
  return { eligible, toSave: settings.skipDuplicates ? skipSavedDuplicates(eligible, await getCollections()) : eligible };
}

// Stores `tabs` as a new collection, or nothing when there are none.
async function storeNew(tabs, name) {
  if (!tabs.length) return null;
  const collection = newCollection(tabs, { name });
  await putCollections([collection]);
  await cacheFavicons(tabs);
  return collection;
}

// Adds `tabs` before the saved tab `beforeId` (null for the end). Resolves to the collection after,
// or null when it is missing or locked.
async function appendTabs(collectionId, tabs, beforeId = null) {
  let after = null;
  await updateCollection(collectionId, (c) => {
    if (c.locked) return c;
    after = tabs.length ? addTabs(c, tabs, beforeId) : c;
    return after;
  });
  if (after) await cacheFavicons(tabs);
  return after;
}

// TabStore opens on the new collection before the saved tabs close, so the window keeps a tab.
async function showAndClose(windowId, collection, tabIds) {
  await openPage(windowId, { collectionId: collection?.id });
  await api.tabs.remove(tabIds);
}

async function saveAndClose(windowId, tabs) {
  const { eligible, toSave } = await chooseTabs(tabs);
  if (!eligible.length) {
    await openPage(windowId);
    return null;
  }
  const collection = await storeNew(toSave);
  await showAndClose(windowId, collection, eligible.map((t) => t.id));
  return collection;
}

export async function saveWindow(windowId) {
  return saveAndClose(windowId, await windowTabs(windowId));
}

export async function runToolbarAction(tab) {
  const { toolbarAction } = await getSettings();
  const tabs = await windowTabs(tab.windowId);
  return saveAndClose(tab.windowId, tabsInScope(toolbarScope(toolbarAction, tabs), tabs, tab));
}

// Every normal window's tabs, or this window's on Firefox for Android, which has no windows API.
async function windowTabLists(windowId) {
  if (!api.windows) return [await windowTabs(windowId)];
  const windows = await api.windows.getAll({ populate: true, windowTypes: ['normal'] });
  return windows.map((w) => w.tabs);
}

// Saves every normal window that has eligible tabs into its own collection. Opens TabStore in
// `windowId`, showing the first new collection, before closing tabs across windows so the browser
// does not exit.
export async function saveAllWindows(windowId) {
  const [settings, tabLists] = await Promise.all([getSettings(), windowTabLists(windowId)]);
  const { collections, savedTabs, tabIds } = planWindowCollections(tabLists, api.runtime.getURL(''), {
    excludedSites: settings.excludedSites,
    savePinnedTabs: settings.savePinnedTabs,
    isFirefox,
    skipDuplicates: settings.skipDuplicates,
    existing: settings.skipDuplicates ? await getCollections() : [],
  });
  if (!tabIds.length) {
    await openPage(windowId);
    return [];
  }
  await putCollections(collections);
  await cacheFavicons(savedTabs);
  await showAndClose(windowId, collections[0], tabIds);
  return collections;
}

// Saves part of a window, relative to `tab`: see tabsInScope for the scopes.
export async function saveTabs(scope, tab) {
  return saveAndClose(tab.windowId, tabsInScope(scope, await windowTabs(tab.windowId), tab));
}

const COMMAND_ACTIONS = {
  open: (tab) => openPage(tab.windowId),
  saveWindow: (tab) => saveWindow(tab.windowId),
  saveAllWindows: (tab) => saveAllWindows(tab.windowId),
  saveTabs: (tab, scope) => saveTabs(scope, tab),
};

// Dispatches a manifest keyboard command. `tab` comes from commands.onCommand; if omitted, falls
// back to the active tab in the last-focused window.
export async function runCommand(command, tab) {
  const resolved = resolveCommand(command);
  if (!resolved) return null;
  const current = tab || (await activeTab());
  return current ? COMMAND_ACTIONS[resolved.action](current, resolved.scope) : null;
}

// Saves the chosen open tabs in `windowId` into a new collection (optionally named) or appends
// them to an existing unlocked collection. When `closeTabs` is true, opens TabStore on that
// collection and closes the chosen tabs. See chooseTabs for which tabs are saved and closed.
export async function saveChosenTabs(windowId, tabIds, { collectionId = null, name = '', closeTabs = true } = {}) {
  const picked = new Set(tabIds);
  const chosen = tabsInScope('window', await windowTabs(windowId)).filter((t) => picked.has(t.id));
  const { eligible, toSave } = await chooseTabs(chosen);
  if (!eligible.length) return { ok: false, collection: null };
  const collection = collectionId == null ? await storeNew(toSave, name) : await appendTabs(collectionId, toSave);
  const ok = collectionId == null || collection !== null;
  if (ok && closeTabs) await showAndClose(windowId, collection, eligible.map((t) => t.id));
  return { ok, collection };
}

// Saves tabs, or links ({ url, title }), into a collection just before the saved tab `beforeId`
// (null for the end), or into a new collection when `collectionId` is null. Leaves out what a save
// does (see chooseTabs) and returns what was saved.
export async function saveInto(tabs, collectionId, beforeId = null) {
  const { toSave } = await chooseTabs(tabs);
  if (!toSave.length) return [];
  const saved = collectionId == null ? await storeNew(toSave) : await appendTabs(collectionId, toSave, beforeId);
  return saved ? toSave : [];
}

export async function excludeSiteOf(url) {
  await updateSettings((s) => ({ excludedSites: excludeSite(s.excludedSites, url) }));
}

// Resolves with the tab once `ready(tab)` holds, or with null if it closes first or 15 seconds pass.
function tabReady(tabId, ready) {
  return new Promise((resolve) => {
    const finish = (tab) => {
      clearTimeout(timer);
      api.tabs.onUpdated.removeListener(onUpdated);
      api.tabs.onRemoved.removeListener(onRemoved);
      resolve(tab);
    };
    const check = (tab) => {
      if (ready(tab)) finish(tab);
    };
    const onUpdated = (id, _info, tab) => {
      if (id === tabId) check(tab);
    };
    const onRemoved = (id) => {
      if (id === tabId) finish(null);
    };
    const timer = setTimeout(finish, 15_000, null);
    api.tabs.onUpdated.addListener(onUpdated);
    api.tabs.onRemoved.addListener(onRemoved);
    api.tabs.get(tabId).then(check, () => finish(null));
  });
}

async function discardWhenCommitted(tabId) {
  const tab = await tabReady(tabId, (t) => discardStep(t) !== 'wait');
  if (tab && discardStep(tab) === 'discard') await api.tabs.discard(tabId).catch(() => {});
}

// Firefox can create a tab already discarded; Chromium discards it once it has loaded.
async function createBackgroundTab(tab, windowId, discard) {
  const options = tabCreateOptions(tab, windowId, { active: false });
  if (!discard) return api.tabs.create(options);
  if (isFirefox) {
    // Fall back to a normal tab if Firefox refuses to create this URL discarded; a disallowed
    // URL still fails here and stays in the collection.
    const discarded = tabCreateOptions(tab, windowId, { active: false, discard, isFirefox });
    return api.tabs.create(discarded).catch(() => api.tabs.create(options));
  }
  const created = await api.tabs.create(options);
  discardWhenCommitted(created.id);
  return created;
}

// Where a restored tab opens, named after the address bar's onInputEntered dispositions. The
// TabStore page itself is never replaced: a tab meant for it opens next to it instead.
const OPEN = {
  newBackgroundTab: (tab, windowId, { discard }) => createBackgroundTab(tab, windowId, discard),
  newForegroundTab: (tab, windowId) => api.tabs.create(tabCreateOptions(tab, windowId, { active: true })),
  currentTab: async (tab, windowId) => {
    const [current] = await api.tabs.query({ ...windowQuery(windowId), active: true });
    if (!current || current.url.startsWith(pageUrl())) return OPEN.newForegroundTab(tab, windowId);
    return api.tabs.update(current.id, { url: tab.url });
  },
};

// Opens the tabs in order and returns the browser tabs it opened. A URL the browser refuses to open
// (about:newtab in Firefox, file:, javascript:) is skipped and stays in the collection, so nothing
// is lost. The tabs that opened leave the collection unless it is locked or "Keep collections after
// restoring" is on.
async function restoreTabs(collection, tabs, windowId, where = 'newBackgroundTab', { activateFirst = false } = {}) {
  const { discardRestoredTabs: discard, keepAfterRestore } = await getSettings();
  const opened = new Set();
  const created = [];
  for (const tab of tabs) {
    const target = activateFirst && !created.length ? 'newForegroundTab' : where;
    try {
      created.push(await OPEN[target](tab, windowId, { discard }));
      opened.add(tab.id);
    } catch {
      // Refused by the browser: leave it in the collection.
    }
  }
  if (opened.size && !collection.locked && !keepAfterRestore) {
    await updateCollection(collection.id, (c) => removeTabs(c, opened));
  }
  return created;
}

export async function restoreCollection(collectionId, windowId) {
  const collection = await getCollection(collectionId);
  if (collection) await restoreTabs(collection, collection.tabs, windowId);
}

// Restores a collection using the user's default restore target setting.
export async function restoreCollectionDefault(collectionId, windowId) {
  const { restoreTarget } = await getSettings();
  const inNewWindow = shouldRestoreInNewWindow(restoreTarget, await windowTabs(windowId), pageUrl());
  return inNewWindow ? restoreCollectionInNewWindow(collectionId) : restoreCollection(collectionId, windowId);
}

// The new window starts with the browser's new tab page, which closes once a tab has restored. The
// first tab opens in the foreground, so "Unload restored tabs" doesn't unload it.
export async function restoreCollectionInNewWindow(collectionId) {
  if (!api.windows) return restoreCollection(collectionId);
  const collection = await getCollection(collectionId);
  if (!collection) return;
  const { id, tabs: [start] } = await api.windows.create({ focused: true });
  const [first] = await restoreTabs(collection, collection.tabs, id, 'newBackgroundTab', { activateFirst: true });
  if (first) await api.tabs.remove(start.id);
}

// Firefox opens a private window for an extension only if the user allowed it to run in private
// windows. Chromium opens an incognito window for any extension.
export async function privateWindowNeedsPermission() {
  return Boolean(api.windows) && isFirefox && !(await api.extension.isAllowedIncognitoAccess());
}

// Opens the collection's web pages in a new private window and returns how many it opened. They
// stay in the collection: a private window leaves no history to find them in once it closes, and
// Chromium hides the window from an extension that isn't allowed in incognito, so there is no
// telling which tabs opened. Only http(s) URLs go in, because Firefox fails the whole window on a
// URL it won't open (file:, about:config).
export async function restoreCollectionInPrivateWindow(collectionId) {
  if (!api.windows) return null;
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
  if (collection) await restoreTabs(collection, collection.tabs.filter((t) => tabIds.has(t.id)), windowId, where);
}

export const openTab = (collectionId, tabId, windowId, where) => openTabs(collectionId, new Set([tabId]), windowId, where);
