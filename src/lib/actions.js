// Everything that touches browser tabs. The background script and the TabStore page both call
// these, and the browser tests call them directly where a real toolbar click isn't possible.
import {
  addTabs,
  excludeSite,
  newCollection,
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
  putCollections,
  updateCollection,
  updateSettings,
} from './store.js';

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
// When `skipDuplicates` is on, tabs whose URL is already saved (or repeated in this batch) are
// not added to the new collection, but those browser tabs still close because their URLs are
// already stored. Excluded sites and unsaveable pinned tabs stay open.
async function saveAndClose(windowId, tabs) {
  const settings = await getSettings();
  const eligible = tabsToSave(tabs, api.runtime.getURL(''), settings.excludedSites, {
    savePinnedTabs: settings.savePinnedTabs,
  });
  await openPage(windowId);
  if (!eligible.length) return null;
  const toSave = settings.skipDuplicates ? skipSavedDuplicates(eligible, await getCollections()) : eligible;
  let collection = null;
  if (toSave.length) {
    collection = newCollection(toSave);
    await putCollections([collection]);
    if (isFirefox) await cacheFavicons(toSave);
  }
  await api.tabs.remove(eligible.map((t) => t.id));
  return collection;
}

export async function saveWindow(windowId) {
  return saveAndClose(windowId, await api.tabs.query({ windowId }));
}

export async function runToolbarAction(tab) {
  const { toolbarAction } = await getSettings();
  const tabs = await api.tabs.query({ windowId: tab.windowId });
  return saveAndClose(tab.windowId, tabsInScope(toolbarScope(toolbarAction, tabs), tabs, tab));
}

export async function saveAllWindows(windowId) {
  const windows = await api.windows.getAll({ populate: true, windowTypes: ['normal'] });
  return saveAndClose(windowId, windows.flatMap((w) => w.tabs));
}

// Saves part of a window, relative to `tab`: see tabsInScope for the scopes.
export async function saveTabs(scope, tab) {
  return saveAndClose(tab.windowId, tabsInScope(scope, await api.tabs.query({ windowId: tab.windowId }), tab));
}

// Dispatches a manifest keyboard command. `tab` comes from commands.onCommand; if omitted, falls
// back to the active tab in the last-focused window.
export async function runCommand(command, tab) {
  const resolved = resolveCommand(command);
  if (!resolved) return null;
  const current = tab ?? (await api.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!current) return null;
  if (resolved.action === 'open') return openPage(current.windowId);
  if (resolved.action === 'saveWindow') return saveWindow(current.windowId);
  if (resolved.action === 'saveAllWindows') return saveAllWindows(current.windowId);
  if (resolved.action === 'saveTabs') return saveTabs(resolved.scope, current);
  return null;
}

// Saves the chosen open tabs in `windowId` into a new collection (optionally named) or appends
// them to an existing unlocked collection, opens TabStore and closes the saved tabs.
export async function saveChosenTabs(windowId, tabIds, { collectionId = null, name = '' } = {}) {
  const settings = await getSettings();
  const picked = new Set(tabIds);
  const toSave = tabsToSave(
    tabsInScope('window', await api.tabs.query({ windowId })),
    api.runtime.getURL(''),
    settings.excludedSites,
    { savePinnedTabs: settings.savePinnedTabs },
  ).filter((t) => picked.has(t.id));
  if (!toSave.length) return null;
  let saved = null;
  if (collectionId == null) {
    saved = newCollection(toSave, { name });
    await putCollections([saved]);
  } else {
    await updateCollection(collectionId, (c) => {
      const after = addTabs(c, toSave);
      if (after !== c) saved = after;
      return after;
    });
    if (!saved) return null;
  }
  if (isFirefox) await cacheFavicons(toSave);
  await openPage(windowId);
  await api.tabs.remove(toSave.map((t) => t.id));
  return saved;
}

// Saves tabs, or links ({ url, title }), into a collection just before the saved tab `beforeId`
// (null for the end), or into a new collection when `collectionId` is null. TabStore's own pages,
// never-saved sites and (unless savePinnedTabs is on) pinned tabs are left out, like a save.
// Returns what was saved.
export async function saveInto(tabs, collectionId, beforeId = null) {
  const settings = await getSettings();
  const eligible = tabsToSave(tabs, api.runtime.getURL(''), settings.excludedSites, {
    savePinnedTabs: settings.savePinnedTabs,
  });
  const toSave = settings.skipDuplicates ? skipSavedDuplicates(eligible, await getCollections()) : eligible;
  if (!toSave.length) return [];
  if (collectionId == null) {
    await putCollections([newCollection(toSave)]);
    return toSave;
  }
  let saved = false;
  await updateCollection(collectionId, (c) => {
    const after = addTabs(c, toSave, beforeId);
    saved = after !== c;
    return after;
  });
  return saved ? toSave : [];
}

export async function excludeSiteOf(url) {
  await updateSettings((s) => ({ excludedSites: excludeSite(s.excludedSites, url) }));
}

// Firefox calls them private windows and Chromium incognito windows. runtime.getBrowserInfo is
// Firefox only.
export const isFirefox = Boolean(api.runtime.getBrowserInfo);

// Chromium loses a newly created tab's URL if tabs.discard() runs before its first navigation
// commits, so wait until the tab has a committed URL (and is still in the background) to discard.
function discardWhenCommitted(tabId) {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    api.tabs.onUpdated.removeListener(onUpdated);
    api.tabs.onRemoved.removeListener(onRemoved);
  };
  const tryDiscard = (tab) => {
    if (done || !tab) return;
    if (tab.active) return finish();
    if (!tab.url || tab.url === 'about:blank') return;
    finish();
    if (!tab.discarded) api.tabs.discard(tabId).catch(() => {});
  };
  const onUpdated = (id, _info, tab) => {
    if (id === tabId) tryDiscard(tab);
  };
  const onRemoved = (id) => {
    if (id === tabId) finish();
  };
  const timer = setTimeout(finish, 15_000);
  api.tabs.onUpdated.addListener(onUpdated);
  api.tabs.onRemoved.addListener(onRemoved);
  api.tabs.get(tabId).then(tryDiscard, finish);
}

async function createBackgroundTab(tab, windowId, discard) {
  if (discard && isFirefox) {
    try {
      return await api.tabs.create(tabCreateOptions(tab, windowId, { active: false, discard: true, isFirefox: true }));
    } catch {
      // Fall back to a normal tab if Firefox refuses to create this URL discarded; a disallowed
      // URL still fails here and stays in the collection.
      return api.tabs.create(tabCreateOptions(tab, windowId, { active: false }));
    }
  }
  const created = await api.tabs.create(tabCreateOptions(tab, windowId, { active: false }));
  if (discard && created?.id != null) discardWhenCommitted(created.id);
  return created;
}

// Where a restored tab opens, named after the address bar's onInputEntered dispositions. The
// TabStore page itself is never replaced: a tab meant for it opens next to it instead.
const OPEN = {
  newBackgroundTab: (tab, windowId, { discard }) => createBackgroundTab(tab, windowId, discard),
  newForegroundTab: (tab, windowId) => api.tabs.create(tabCreateOptions(tab, windowId, { active: true })),
  currentTab: async (tab, windowId) => {
    const [current] = await api.tabs.query({ windowId, active: true });
    if (!current || current.url?.startsWith(pageUrl())) return OPEN.newForegroundTab(tab, windowId);
    return api.tabs.update(current.id, { url: tab.url });
  },
};

// Opens the tabs in order and returns the browser tabs it opened. A URL the browser refuses to open
// (about:newtab in Firefox, file:, javascript:) is skipped and stays in the collection, so nothing
// is lost. The tabs that opened leave the collection unless it is locked or "Keep collections after
// restoring" is on.
async function restoreTabs(collection, tabs, windowId, where = 'newBackgroundTab', { activateFirst = false } = {}) {
  const settings = await getSettings();
  const opened = new Set();
  const created = [];
  for (const tab of tabs) {
    try {
      const target = activateFirst && !created.length ? 'newForegroundTab' : where;
      created.push(await OPEN[target](tab, windowId, { discard: settings.discardRestoredTabs }));
      opened.add(tab.id);
    } catch {
      // Refused by the browser: leave it in the collection.
    }
  }
  if (opened.size && !collection.locked && !settings.keepAfterRestore) {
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
  const windowTabs = restoreTarget === 'new-window-unless-only' ? await api.tabs.query({ windowId }) : [];
  if (shouldRestoreInNewWindow(restoreTarget, windowTabs, pageUrl())) {
    return restoreCollectionInNewWindow(collectionId);
  }
  return restoreCollection(collectionId, windowId);
}

// The new window starts with the browser's new tab page, which closes once a tab has restored.
export async function restoreCollectionInNewWindow(collectionId) {
  const collection = await getCollection(collectionId);
  if (!collection) return;
  const { id, tabs } = await api.windows.create({ focused: true });
  const [start] = tabs ?? (await api.tabs.query({ windowId: id }));
  const [first] = await restoreTabs(collection, collection.tabs, id, 'newBackgroundTab', { activateFirst: true });
  if (!first) return;
  await api.tabs.update(first.id, { active: true });
  await api.tabs.remove(start.id);
}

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
