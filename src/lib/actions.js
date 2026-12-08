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

export { isFirefox };
export const pageUrl = () => api.runtime.getURL('tabstore.html');

// Firefox for Android has no windows API; omit windowId when none is available.
const windowQuery = (windowId) => (windowId == null ? {} : { windowId });

export async function currentWindowId() {
  return api.windows ? (await api.windows.getCurrent()).id : undefined;
}

// Switch to this window's TabStore tab, or open a new pinned one. Each window gets its own.
// With `search`, the page (re)loads with that text in its search box. With `collectionId`, the page
// shows that collection; an open page only changes its URL hash, so it does not reload.
export async function openPage(windowId, { search, collectionId } = {}) {
  // Filtered here: extension URLs aren't valid match patterns for tabs.query in Chromium.
  const existing = (await api.tabs.query(windowQuery(windowId))).find((t) => t.url?.startsWith(pageUrl()));
  const query = search === undefined ? '' : `?${new URLSearchParams({ search })}`;
  const hash = collectionId ? `#${collectionId}` : '';
  const url = `${pageUrl()}${query}${hash}`;
  let page = existing;
  if (!page) {
    try {
      page = await api.tabs.create({ ...windowQuery(windowId), url, pinned: true, index: 0, active: false });
    } catch {
      // Firefox for Android does not support pinned tabs.
      page = await api.tabs.create({ ...windowQuery(windowId), url, active: false });
    }
  }
  const navigate = existing && (query || hash);
  await api.tabs.update(page.id, navigate ? { active: true, url } : { active: true });
  if (api.windows && windowId != null) await api.windows.update(windowId, { focused: true });
  return page;
}

// The page opens before the saved tabs close, so the window still has a tab, and shows the new
// collection. When `skipDuplicates` is on, tabs whose URL is already saved (or repeated in this batch) are
// not added to the new collection, but those browser tabs still close because their URLs are
// already stored. Excluded sites, unsaveable pinned tabs and pages TabStore couldn't reopen
// (canReopen) stay open.
async function saveAndClose(windowId, tabs) {
  const settings = await getSettings();
  const eligible = tabsToSave(tabs, api.runtime.getURL(''), settings.excludedSites, {
    savePinnedTabs: settings.savePinnedTabs,
    isFirefox,
  });
  if (!eligible.length) {
    await openPage(windowId);
    return null;
  }
  const toSave = settings.skipDuplicates ? skipSavedDuplicates(eligible, await getCollections()) : eligible;
  let collection = null;
  if (toSave.length) {
    collection = newCollection(toSave);
    await putCollections([collection]);
    if (isFirefox) await cacheFavicons(toSave);
  }
  await openPage(windowId, { collectionId: collection?.id });
  await api.tabs.remove(eligible.map((t) => t.id));
  return collection;
}

export async function saveWindow(windowId) {
  return saveAndClose(windowId, await api.tabs.query(windowQuery(windowId)));
}

export async function runToolbarAction(tab) {
  const { toolbarAction } = await getSettings();
  const windowId = tab?.windowId;
  const tabs = await api.tabs.query(windowQuery(windowId));
  return saveAndClose(windowId, tabsInScope(toolbarScope(toolbarAction, tabs), tabs, tab));
}

// Saves every normal window that has eligible tabs into its own collection. Opens TabStore in
// `windowId`, showing the first new collection, before closing tabs across windows so the browser
// does not exit.
export async function saveAllWindows(windowId) {
  const [settings, windows] = await Promise.all([
    getSettings(),
    api.windows
      ? api.windows.getAll({ populate: true, windowTypes: ['normal'] })
      : api.tabs.query(windowQuery(windowId)).then((tabs) => [{ tabs }]),
  ]);
  const existing = settings.skipDuplicates ? await getCollections() : [];
  const { collections, savedTabs, tabIds } = planWindowCollections(
    windows.map((w) => w.tabs ?? []),
    api.runtime.getURL(''),
    {
      excludedSites: settings.excludedSites,
      savePinnedTabs: settings.savePinnedTabs,
      isFirefox,
      skipDuplicates: settings.skipDuplicates,
      existing,
    },
  );
  if (!tabIds.length) {
    await openPage(windowId);
    return [];
  }
  if (collections.length) {
    await putCollections(collections);
    if (isFirefox) await cacheFavicons(savedTabs);
  }
  await openPage(windowId, { collectionId: collections[0]?.id });
  await api.tabs.remove(tabIds);
  return collections;
}

// Saves part of a window, relative to `tab`: see tabsInScope for the scopes.
export async function saveTabs(scope, tab) {
  return saveAndClose(tab.windowId, tabsInScope(scope, await api.tabs.query(windowQuery(tab.windowId)), tab));
}

// Dispatches a manifest keyboard command. `tab` comes from commands.onCommand; if omitted, falls
// back to the active tab in the last-focused window.
export async function runCommand(command, tab) {
  const resolved = resolveCommand(command);
  if (!resolved) return null;
  const current = tab ?? (await api.tabs.query(api.windows ? { active: true, lastFocusedWindow: true } : { active: true }))[0];
  if (!current) return null;
  if (resolved.action === 'open') return openPage(current.windowId);
  if (resolved.action === 'saveWindow') return saveWindow(current.windowId);
  if (resolved.action === 'saveAllWindows') return saveAllWindows(current.windowId);
  if (resolved.action === 'saveTabs') return saveTabs(resolved.scope, current);
  return null;
}

// Saves the chosen open tabs in `windowId` into a new collection (optionally named) or appends
// them to an existing unlocked collection. When `closeTabs` is true, opens TabStore on that
// collection and closes the chosen tabs; when `skipDuplicates` is on, already-saved URLs are not saved again (and still
// close if `closeTabs` is true).
export async function saveChosenTabs(windowId, tabIds, { collectionId = null, name = '', closeTabs = true } = {}) {
  const settings = await getSettings();
  const picked = new Set(tabIds);
  const eligible = tabsToSave(
    tabsInScope('window', await api.tabs.query(windowQuery(windowId))),
    api.runtime.getURL(''),
    settings.excludedSites,
    { savePinnedTabs: settings.savePinnedTabs, isFirefox },
  ).filter((t) => picked.has(t.id));
  if (!eligible.length) return { ok: false, collection: null };

  const toSave = settings.skipDuplicates ? skipSavedDuplicates(eligible, await getCollections()) : eligible;
  let collection = null;
  if (collectionId == null) {
    if (toSave.length) {
      collection = newCollection(toSave, { name });
      await putCollections([collection]);
    }
  } else if (toSave.length) {
    await updateCollection(collectionId, (c) => {
      const after = addTabs(c, toSave);
      if (after !== c) collection = after;
      return after;
    });
    if (!collection) return { ok: false, collection: null };
  } else {
    const target = await getCollection(collectionId);
    if (!target || target.locked) return { ok: false, collection: null };
    collection = target;
  }
  if (isFirefox && toSave.length) await cacheFavicons(toSave);
  if (closeTabs) {
    await openPage(windowId, { collectionId: collection?.id });
    await api.tabs.remove(eligible.map((t) => t.id));
  }
  return { ok: true, collection };
}

// Saves tabs, or links ({ url, title }), into a collection just before the saved tab `beforeId`
// (null for the end), or into a new collection when `collectionId` is null. TabStore's own pages,
// never-saved sites, pages TabStore couldn't reopen and (unless savePinnedTabs is on) pinned tabs
// are left out, like a save.
// Returns what was saved.
export async function saveInto(tabs, collectionId, beforeId = null) {
  const settings = await getSettings();
  const eligible = tabsToSave(tabs, api.runtime.getURL(''), settings.excludedSites, {
    savePinnedTabs: settings.savePinnedTabs,
    isFirefox,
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
    if (!tab.discarded && api.tabs.discard) api.tabs.discard(tabId).catch(() => {});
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
    const [current] = await api.tabs.query({ ...windowQuery(windowId), active: true });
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
  const windowTabs = restoreTarget === 'new-window-unless-only' ? await api.tabs.query(windowQuery(windowId)) : [];
  if (api.windows && shouldRestoreInNewWindow(restoreTarget, windowTabs, pageUrl())) {
    return restoreCollectionInNewWindow(collectionId);
  }
  return restoreCollection(collectionId, windowId);
}

// The new window starts with the browser's new tab page, which closes once a tab has restored.
export async function restoreCollectionInNewWindow(collectionId) {
  if (!api.windows) return restoreCollection(collectionId);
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
  const tabs = collection?.tabs.filter((t) => tabIds.has(t.id)) ?? [];
  if (tabs.length) await restoreTabs(collection, tabs, windowId, where);
}

export const openTab = (collectionId, tabId, windowId, where) => openTabs(collectionId, new Set([tabId]), windowId, where);
