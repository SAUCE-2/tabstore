// Pure decisions behind actions.js: no browser APIs, so node:test covers all of it.

// The TabStore page at `base`, with `search` in its search box and `collectionId` open.
export function pageAddress(base, { search, collectionId } = {}) {
  const query = search === undefined ? '' : `?${new URLSearchParams({ search })}`;
  return `${base}${query}${collectionId ? `#${collectionId}` : ''}`;
}

// Finds this window's TabStore tab among `tabs`, including one Firefox just created whose URL is
// still about:blank (tracked by id in `pendingIds`).
export function findPageTab(tabs, base, pendingIds = null) {
  return tabs.find(
    (t) =>
      t.url?.startsWith(base) ||
      t.pendingUrl?.startsWith(base) ||
      Boolean(pendingIds?.has(t.id) && (!t.url || t.url === 'about:blank')),
  );
}

// Chromium loses a new tab's URL if it is discarded before its first navigation commits. Given a
// restored background tab's latest state: 'wait' for that, then 'discard' it, or 'skip' a tab
// someone switched to or that is already discarded.
export function discardStep(tab) {
  if (tab.active) return 'skip';
  if (!tab.url || tab.url === 'about:blank') return 'wait';
  return tab.discarded ? 'skip' : 'discard';
}

// Without a windows API (Firefox for Android), tabs.query({}) returns private and normal tabs
// together. Keep only the tabs that match the tab for `windowId`, or the active tab when none is
// given (defaulting to normal tabs if none is active), so private and normal tabs never mix.
export function tabsMatchingPrivacy(tabs, windowId) {
  const from = (windowId == null ? undefined : tabs.find((t) => t.windowId === windowId)) ?? tabs.find((t) => t.active);
  const isPrivate = Boolean(from?.incognito);
  return tabs.filter((t) => Boolean(t.incognito) === isPrivate);
}
