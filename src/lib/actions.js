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
import { discardStep, findPageTab, pageAddress } from './tab-plan.js';

export { isFirefox };
export const pageUrl = () => api.runtime.getURL('tabstore.html');

// Firefox for Android has no windows API, and every tab there has a windowId of its own, so asking
// for that window's tabs would give only the one.
const windowQuery = (windowId) => (windowId == null || !api.windows ? {} : { windowId });

// The tabs in a window. On Firefox for Android, every tab that is private if and only if the tab with
// this windowId is, as private tabs would have a window of their own elsewhere.
async function windowTabs(windowId) {
  const tabs = await api.tabs.query(windowQuery(windowId));
  const from = api.windows ? undefined : tabs.find((t) => t.windowId === windowId);
  return from ? tabs.filter((t) => t.incognito === from.incognito) : tabs;
}

export async function currentWindowId() {
  return api.windows ? (await api.windows.getCurrent()).id : undefined;
}

// The active tab in the last-focused window, for keyboard commands and the address bar, which
// Firefox for Android doesn't have.
export async function activeTab() {
  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

// One tab-saving action at a time so repeated clicks or shortcuts while tabs are closing
// never save the same open tabs into duplicate collections.
const SAVE_LOCK = 'tabstore-save';
const trySaveLock = (fn, fallback = null) =>
  navigator.locks.request(SAVE_LOCK, { ifAvailable: true }, (lock) => (lock ? fn() : fallback));
const queueSaveLock = (fn) => navigator.locks.request(SAVE_LOCK, fn);

// A restore takes its tabs out of the collection only once they have all opened, and holds this lock
// on the collection until then. Meanwhile the collection doesn't count as having its tabs saved: a
// save that skipped them as duplicates would close the only copy the restore leaves.
const RESTORE_LOCK = 'tabstore-restore:';
const whileRestoring = (collectionId, fn) => navigator.locks.request(RESTORE_LOCK + collectionId, { mode: 'shared' }, fn);

// The collections whose tabs are saved for good, for skipping duplicates. The locks are read before
// the collections, so a restore that ends in between has already taken its tabs out. Read the browser
// tabs to save before calling this, so a restore that starts later can't have opened any of them.
async function settledCollections() {
  const { held } = await navigator.locks.query();
  const restoring = new Set(held.map(({ name }) => name));
  return (await getCollections()).filter((c) => !restoring.has(RESTORE_LOCK + c.id));
}

// Firefox for Android does not support pinned tabs.
async function createPage(windowId, url) {
  const options = { ...windowQuery(windowId), url, active: true };
  try {
    return await api.tabs.create({ ...options, pinned: true, index: 0 });
  } catch {
    return api.tabs.create(options);
  }
}

// Firefox reports a newly created TabStore tab as about:blank until its navigation commits.
// Remembering its id lets a back-to-back openPage reuse it instead of opening a second tab.
const pendingPages = new Set();

function rememberPendingPage(page, base) {
  if (!page.url?.startsWith(base) && !page.pendingUrl?.startsWith(base)) pendingPages.add(page.id);
}

// Switch to this window's TabStore tab, or open a new pinned one. Each window gets its own.
// With `search`, the page (re)loads with that text in its search box. With `collectionId`, the page
// shows that collection; an open page only changes its URL hash, so it does not reload.
export async function openPage(windowId, options, knownTabs) {
  const base = pageUrl();
  const url = pageAddress(base, options);
  const tabs = knownTabs || (await windowTabs(windowId));
  for (const t of tabs) if (t.url && t.url !== 'about:blank') pendingPages.delete(t.id);
  const existing = findPageTab(tabs, base, pendingPages);
  const page = existing || (await createPage(windowId, url));
  if (existing) await api.tabs.update(page.id, url !== base ? { active: true, url } : { active: true });
  else rememberPendingPage(page, base);
  if (api.windows && windowId != null) await api.windows.update(windowId, { focused: true });
  return page;
}

// Which of `tabs` a save takes: `eligible` leave the window (see tabsToSave for the ones left out),
// and `toSave` are stored. With skipDuplicates on, URLs already saved or repeated are not stored
// again, but those tabs still close because their URLs are stored.
async function chooseTabs(tabs, settings) {
  const resolved = settings || (await getSettings());
  const eligible = tabsToSave(tabs, api.runtime.getURL(''), resolved.excludedSites, {
    savePinnedTabs: resolved.savePinnedTabs,
    isFirefox,
  });
  return { eligible, toSave: resolved.skipDuplicates ? skipSavedDuplicates(eligible, await settledCollections()) : eligible };
}

// Writes `tabs` as a new collection, or nothing when there are none.
async function writeNew(tabs, name) {
  if (!tabs.length) return null;
  const collection = newCollection(tabs, { name });
  await putCollections([collection]);
  return collection;
}

// Adds `tabs` before the saved tab `beforeId` (null for the end). Resolves to the collection after,
// or null when it is missing or locked.
async function writeAppend(collectionId, tabs, beforeId = null) {
  let after = null;
  await updateCollection(collectionId, (c) => {
    if (c.locked) return c;
    after = tabs.length ? addTabs(c, tabs, beforeId) : c;
    return after;
  });
  return after;
}

// TabStore opens on the new collection before the saved tabs close, so the window keeps a tab.
async function showAndClose(windowId, collection, tabIds, knownTabs) {
  await openPage(windowId, { collectionId: collection?.id }, knownTabs);
  await api.tabs.remove(tabIds);
}

async function saveAndClose(windowId, tabs, { settings, allTabs } = {}) {
  const { eligible, toSave } = await chooseTabs(tabs, settings);
  if (!eligible.length) {
    await openPage(windowId, undefined, allTabs);
    return null;
  }
  const collection = await writeNew(toSave);
  await Promise.all([showAndClose(windowId, collection, eligible.map((t) => t.id), allTabs), toSave.length ? cacheFavicons(toSave) : null]);
  return collection;
}

export function saveWindow(windowId) {
  return trySaveLock(async () => {
    const [settings, tabs] = await Promise.all([getSettings(), windowTabs(windowId)]);
    return saveAndClose(windowId, tabs, { settings, allTabs: tabs });
  });
}

export function runToolbarAction(tab) {
  return trySaveLock(async () => {
    const [settings, tabs] = await Promise.all([getSettings(), windowTabs(tab.windowId)]);
    return saveAndClose(tab.windowId, tabsInScope(toolbarScope(settings.toolbarAction, tabs), tabs, tab), { settings, allTabs: tabs });
  });
}

// Every normal window with its tabs, or this window's on Firefox for Android, which has no windows API.
async function normalWindows(windowId) {
  if (!api.windows) return [{ tabs: await windowTabs(windowId) }];
  return api.windows.getAll({ populate: true, windowTypes: ['normal'] });
}

// Saves every normal window that has eligible tabs into its own collection. Opens TabStore in
// `windowId`, showing the first new collection, before closing tabs across windows so the browser
// does not exit.
export function saveAllWindows(windowId) {
  return trySaveLock(async () => {
    const [settings, windows] = await Promise.all([getSettings(), normalWindows(windowId)]);
    const targetTabs = windows.find((w) => w.id === windowId)?.tabs;
    const { collections, savedTabs, tabIds } = planWindowCollections(
      windows.map((w) => w.tabs),
      api.runtime.getURL(''),
      {
        excludedSites: settings.excludedSites,
        savePinnedTabs: settings.savePinnedTabs,
        isFirefox,
        skipDuplicates: settings.skipDuplicates,
        existing: settings.skipDuplicates ? await settledCollections() : [],
      },
    );
    if (!tabIds.length) {
      await openPage(windowId, undefined, targetTabs);
      return [];
    }
    await putCollections(collections);
    await Promise.all([showAndClose(windowId, collections[0], tabIds, targetTabs), savedTabs.length ? cacheFavicons(savedTabs) : null]);
    return collections;
  }, []);
}

// Saves part of a window, relative to `tab`: see tabsInScope for the scopes.
export function saveTabs(scope, tab) {
  return trySaveLock(async () => {
    const [settings, tabs] = await Promise.all([getSettings(), windowTabs(tab.windowId)]);
    return saveAndClose(tab.windowId, tabsInScope(scope, tabs, tab), { settings, allTabs: tabs });
  });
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
export function saveChosenTabs(windowId, tabIds, { collectionId = null, name = '', closeTabs = true } = {}) {
  return queueSaveLock(async () => {
    const [settings, allTabs] = await Promise.all([getSettings(), windowTabs(windowId)]);
    const picked = new Set(tabIds);
    const chosen = tabsInScope('window', allTabs).filter((t) => picked.has(t.id));
    const { eligible, toSave } = await chooseTabs(chosen, settings);
    if (!eligible.length) return { ok: false, collection: null };
    const collection = collectionId == null ? await writeNew(toSave, name) : await writeAppend(collectionId, toSave);
    if (collectionId != null && collection === null) return { ok: false, collection: null };
    const cache = toSave.length ? cacheFavicons(toSave) : null;
    await (closeTabs ? Promise.all([showAndClose(windowId, collection, eligible.map((t) => t.id), allTabs), cache]) : cache);
    return { ok: true, collection };
  });
}

// Saves tabs, or links ({ url, title }), into a collection just before the saved tab `beforeId`
// (null for the end), or into a new collection when `collectionId` is null. Leaves out what a save
// does (see chooseTabs) and returns what was saved.
export async function saveInto(tabs, collectionId, beforeId = null) {
  const { toSave } = await chooseTabs(tabs);
  if (!toSave.length) return [];
  const saved = collectionId == null ? await writeNew(toSave) : await writeAppend(collectionId, toSave, beforeId);
  if (saved) await cacheFavicons(toSave);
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
  currentTab: replaceCurrentTab,
};

// Resolves once the browser has left the page that was there. Until then the tab reports the old
// address, so a save would store that and close the tab: if it closes first, or takes too long, this
// rejects and the saved tab stays in its collection. Starting waits for a running save, which could
// otherwise close the tab as the page that was there.
async function replaceCurrentTab(tab, windowId) {
  const { opened, before } = await queueSaveLock(async () => {
    const [current] = await api.tabs.query({ ...windowQuery(windowId), active: true });
    if (!current || current.url.startsWith(pageUrl())) return { opened: await OPEN.newForegroundTab(tab, windowId) };
    return { opened: await api.tabs.update(current.id, { url: tab.url }), before: current.url };
  });
  if (before === undefined || before === tab.url) return opened;
  const replaced = await tabReady(opened.id, ({ url }) => url !== before);
  if (!replaced) throw new Error(`Never left ${before}`);
  return replaced;
}

// Opens the tabs in order and returns the browser tabs it opened. A URL the browser refuses to open
// (about:newtab in Firefox, file:, javascript:) is skipped and stays in the collection, so nothing
// is lost. The tabs that opened leave the collection unless it is locked or "Keep collections after
// restoring" is on.
async function restoreTabs(collection, tabs, windowId, where = 'newBackgroundTab', { activateFirst = false } = {}) {
  const { discardRestoredTabs: discard, keepAfterRestore } = await getSettings();
  return openAndRemove(collection, tabs, windowId, { where, activateFirst, discard, keep: collection.locked || keepAfterRestore });
}

async function openAndRemove(collection, tabs, windowId, { keep, ...how }) {
  if (keep) return (await openInOrder(tabs, windowId, how)).created;
  return whileRestoring(collection.id, async () => {
    const { created, opened } = await openInOrder(tabs, windowId, how);
    const remove = () => updateCollection(collection.id, (c) => removeTabs(c, opened));
    if (opened.size) await (how.where === 'currentTab' ? removeIfStillOpen(created, remove) : remove());
    return created;
  });
}

// A save that read the browser tabs before one was replaced stores the old page and closes it.
const removeIfStillOpen = ([replaced], remove) =>
  queueSaveLock(async () => {
    if (await api.tabs.get(replaced.id).catch(() => null)) await remove();
  });

// Resolves to the browser tabs it `created` and the ids of the saved tabs that `opened`.
async function openInOrder(tabs, windowId, { where, activateFirst, discard }) {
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
  return { created, opened };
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
  // A save made meanwhile may have closed it already.
  if (first) await api.tabs.remove(start.id).catch(() => {});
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
