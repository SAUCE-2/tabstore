// The address bar keyword (`omnibox.keyword` in the manifest): typing "ts" and a space, then some
// words, suggests saved tabs whose title, URL, collection name or folder has every word. Picking one opens it like the
// TabStore page does; pressing Enter on the typed text opens the TabStore page searching for it.
// Firefox for Android has no address bar API, so the background script checks for it first.
import { findTabByUrl, findTabs, omniboxDescription } from './collections.js';
import { isFirefox, openPage, openTab } from './actions.js';
import { api, getCollections, getTree } from './store.js';

// Firefox shows only the first six suggestions; Chromium shows fewer than that anyway.
const LIMIT = 6;

// Firefox shows descriptions as plain text; Chromium parses them as XML.
const markup = !isFirefox;

// The first row, for the typed text itself. Chromium puts the typed text in place of %s; Firefox
// doesn't document that, so its row doesn't repeat the text.
export const defaultSuggestion = {
  description: markup ? 'Search TabStore for <match>%s</match>' : 'Search your saved tabs in TabStore',
};

// A suggestion's content is the saved tab's URL: the browser shows it in the address bar while the
// suggestion is highlighted, and hands it back to onInputEntered when it is picked.
export async function suggestions(text) {
  const { collections, folders } = await getTree();
  return findTabs(collections, text.trim(), LIMIT, folders).map(({ tab }) => ({
    content: tab.url,
    description: omniboxDescription(tab, { markup }),
  }));
}

// `text` is a picked suggestion's URL, or whatever was typed. `disposition` is where the browser
// asks for it to open: currentTab, newForegroundTab or newBackgroundTab.
export async function enter(text, disposition) {
  const [current] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  if (!current) return;
  const found = findTabByUrl(await getCollections(), text.trim());
  if (found) await openTab(found.collection.id, found.tab.id, current.windowId, disposition);
  else await openPage(current.windowId, { search: text.trim() });
}
