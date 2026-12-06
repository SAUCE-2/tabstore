// Everything that touches browser tabs. The background script and the TabStore page both call
// these, and the browser tests call them directly where a real toolbar click isn't possible.
import { excludeSite, newList, removeTabs, tabsInScope, tabsToSave } from './lists.js';
import { api, getList, getSettings, putLists, updateList, updateSettings } from './store.js';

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
  const toSave = tabsToSave(tabs, pageUrl(), (await getSettings()).excludedSites);
  await openPage(windowId);
  if (!toSave.length) return null;
  const list = newList(toSave);
  await putLists([list]);
  await api.tabs.remove(toSave.map((t) => t.id));
  return list;
}

export async function saveWindow(windowId) {
  return saveAndClose(windowId, await api.tabs.query({ windowId }));
}

// Saves part of a window, relative to `tab`: see tabsInScope for the scopes.
export async function saveTabs(scope, tab) {
  return saveAndClose(tab.windowId, tabsInScope(scope, await api.tabs.query({ windowId: tab.windowId }), tab));
}

export async function excludeSiteOf(url) {
  await updateSettings((s) => ({ excludedSites: excludeSite(s.excludedSites, url) }));
}

export async function saveAllWindows(windowId) {
  const windows = await api.windows.getAll({ populate: true, windowTypes: ['normal'] });
  return saveAndClose(windowId, windows.flatMap((w) => w.tabs));
}

// Opens the tabs in order. A URL the browser refuses to open (about:newtab in Firefox, file:,
// javascript:) is skipped and stays in the list, so nothing is lost. The tabs that opened leave
// the list unless "Keep lists after restoring" is on.
async function restoreTabs(listId, tabs, windowId) {
  const opened = new Set();
  for (const tab of tabs) {
    try {
      await api.tabs.create({ windowId, url: tab.url, active: false });
      opened.add(tab.id);
    } catch {
      // Refused by the browser: leave it in the list.
    }
  }
  if (opened.size && !(await getSettings()).keepAfterRestore) await updateList(listId, (l) => removeTabs(l, opened));
}

export async function restoreList(listId, windowId) {
  const list = await getList(listId);
  if (list) await restoreTabs(listId, list.tabs, windowId);
}

export async function openTab(listId, tabId, windowId) {
  const tab = (await getList(listId))?.tabs.find((t) => t.id === tabId);
  if (tab) await restoreTabs(listId, [tab], windowId);
}
