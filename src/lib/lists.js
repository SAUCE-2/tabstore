// The list model. Pure functions only: no browser APIs, so node:test covers all of it.
// A list is { id, name, createdAt, updatedAt, tabs: [{ id, url, title }] }. An empty name
// means "show the date and time". Functions never mutate; they return a new list.

export const randomId = () => crypto.randomUUID();

const toTab = ({ url, title }, id) => ({ id: id(), url, title: title ?? '' });

export function newList(tabs, { now = Date.now(), id = randomId } = {}) {
  return { id: id(), name: '', createdAt: now, updatedAt: now, tabs: tabs.map((t) => toTab(t, id)) };
}

// Pinned tabs stay open on purpose, TabStore's own page is never saved, and neither are tabs
// from excluded sites.
export function tabsToSave(tabs, pageUrl, excludedSites = []) {
  return tabs.filter((t) => !t.pinned && !t.url.startsWith(pageUrl) && !excludedSites.includes(siteOf(t.url)));
}

// The host name of an http(s) URL, or '' for anything else.
export function siteOf(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? hostname : '';
  } catch {
    return '';
  }
}

export function excludeSite(sites, url) {
  const site = siteOf(url);
  return !site || sites.includes(site) ? sites : [...sites, site].sort();
}

// Which of a window's tabs each "Save ..." menu item takes, relative to the tab it was used on.
// `tabs` are the window's tabs; a tab with no group has groupId -1 (or none in older browsers).
const SCOPES = {
  window: () => true,
  group: (t, tab) => tab.groupId > -1 && t.groupId === tab.groupId,
  selected: (t) => t.highlighted,
  this: (t, tab) => t.id === tab.id,
  others: (t, tab) => t.id !== tab.id,
  left: (t, tab) => t.index < tab.index,
  right: (t, tab) => t.index > tab.index,
};

export function tabsInScope(scope, tabs, tab) {
  return [...tabs].sort((a, b) => a.index - b.index).filter((t) => SCOPES[scope](t, tab));
}

export function removeTabs(list, tabIds, now = Date.now()) {
  return { ...list, tabs: list.tabs.filter((t) => !tabIds.has(t.id)), updatedAt: now };
}

export const removeTab = (list, tabId, now) => removeTabs(list, new Set([tabId]), now);

export function renameList(list, name, now = Date.now()) {
  name = name.trim();
  return name === list.name ? list : { ...list, name, updatedAt: now };
}

// Duplicates are exact URL matches; the first copy wins.
function keepFirst(list, seen, now) {
  const tabs = list.tabs.filter((t) => !seen.has(t.url) && seen.add(t.url));
  return tabs.length === list.tabs.length ? list : { ...list, tabs, updatedAt: now };
}

export function dedupeList(list, now = Date.now()) {
  return keepFirst(list, new Set(), now);
}

// Across all lists the copy in the oldest list wins. Lists left empty are deleted.
export function dedupeAll(lists, now = Date.now()) {
  const seen = new Set();
  const changed = [];
  const deleted = [];
  for (const list of byAge(lists)) {
    const after = keepFirst(list, seen, now);
    if (after === list) continue;
    if (after.tabs.length) changed.push(after);
    else deleted.push(list.id);
  }
  return { changed, deleted };
}

const byAge = (lists) => [...lists].sort((a, b) => a.createdAt - b.createdAt);

// Plain-text format: one "url | title" per line, a blank line between lists.
export function exportText(lists) {
  return byAge(lists)
    .map((list) => list.tabs.map((t) => `${t.url} | ${t.title}`).join('\n') + '\n')
    .join('\n');
}

export function importText(text, { now = Date.now(), id = randomId } = {}) {
  const blocks = text.split(/\r?\n\s*\r?\n/).map((b) => b.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  return blocks
    .filter((lines) => lines.length)
    .map((lines, i) =>
      newList(
        lines.map((line) => {
          const bar = line.search(/\s\|/);
          const url = bar === -1 ? line : line.slice(0, bar).trim();
          const title = bar === -1 ? '' : line.slice(bar + 2).trim();
          return { url, title: title || url };
        }),
        { now: now + i, id },
      ),
    );
}
