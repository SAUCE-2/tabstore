// The collection model. Pure functions only: no browser APIs, so node:test covers all of it.
// A collection is { id, name, createdAt, updatedAt, folderId?, position?, locked?, starred?,
// tabs: [{ id, url, title }] }. An empty name means "show the date and time". A folder is
// { id, name, parentId, createdAt, updatedAt }. A missing folderId or parentId, or a null one,
// means the top level. Functions never mutate; they return new objects, or the same one when
// nothing changes.
//
// A locked collection can't be renamed, deleted or have tabs added, moved or removed, by hand, by
// removing duplicates or by restoring it: restoring a locked collection always keeps its tabs.
// Only unlocking (and starring) changes it. A starred collection is listed first in the sidebar.

const randomId = () => crypto.randomUUID();

const toTab = ({ url, title }, id) => ({ id: id(), url, title: title ?? '' });

export function newCollection(tabs, { name = '', now = Date.now(), id = randomId } = {}) {
  return { id: id(), name: name.trim(), createdAt: now, updatedAt: now, tabs: tabs.map((t) => toTab(t, id)) };
}

// Which saveable open tabs start checked in the popup: if more than one is highlighted in the
// browser, only the highlighted ones; otherwise all of them.
export function defaultPopupSelection(tabs) {
  const highlighted = tabs.filter((t) => t.highlighted);
  const picked = highlighted.length > 1 ? highlighted : tabs;
  return new Set(picked.map((t) => t.id));
}

// TabStore's own pages (anything under `extensionUrl`) are never saved, and neither are tabs
// from excluded sites or pages TabStore couldn't reopen. Pinned tabs stay open unless
// `savePinnedTabs` is on.
export function tabsToSave(tabs, extensionUrl, excludedSites = [], { savePinnedTabs = false, isFirefox = false } = {}) {
  return tabs.filter(
    (t) =>
      (savePinnedTabs || !t.pinned) &&
      !t.url.startsWith(extensionUrl) &&
      !excludedSites.includes(siteOf(t.url)) &&
      canReopen(t.url, { isFirefox }),
  );
}

// Firefox won't let an extension open privileged pages (every about: page but about:blank,
// chrome:, resource:) or file:, data: and blob: URLs. No browser opens javascript: URLs.
const REFUSED = new Set(['javascript:']);
const FIREFOX_REFUSED = new Set([...REFUSED, 'about:', 'chrome:', 'resource:', 'file:', 'data:', 'blob:']);

// Whether the browser lets TabStore open `url`, so a saved tab could be restored.
export function canReopen(url, { isFirefox = false } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  if (isFirefox && parsed.protocol === 'about:' && parsed.pathname.toLowerCase() === 'blank') return true;
  return !(isFirefox ? FIREFOX_REFUSED : REFUSED).has(parsed.protocol);
}

// Returns the tabs whose URLs are not already in `collections` or earlier in `tabs`.
export function skipSavedDuplicates(tabs, collections) {
  const seen = new Set(collections.flatMap((c) => c.tabs.map((t) => t.url)));
  return tabs.filter((t) => !seen.has(t.url) && seen.add(t.url));
}

// Links dropped from outside the page, such as links on other pages or address-bar URLs, come as
// text/x-moz-url (URL and title on alternate lines) or text/uri-list.
export const LINK_DRAG_TYPES = ['text/x-moz-url', 'text/uri-list'];

const isUrl = (text) => URL.canParse(text);

// The links in a drop, as [{ url, title }]. `getData` is the drop's dataTransfer.getData.
export function droppedLinks(getData) {
  const mozUrl = getData('text/x-moz-url').split(/\r?\n/);
  const links = [];
  for (let i = 0; i < mozUrl.length; i += 2) {
    const url = mozUrl[i].trim();
    if (isUrl(url)) links.push({ url, title: mozUrl[i + 1]?.trim() || url });
  }
  if (links.length) return links;
  return getData('text/uri-list')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && isUrl(line))
    .map((url) => ({ url, title: url }));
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

// How a saved tab's URL is shown on the TabStore page: the full URL, its domain, or hidden.
// Non-http(s) and malformed URLs fall back to the full URL in domain mode.
export function formatUrl(url, mode = 'full') {
  if (mode === 'none') return '';
  if (mode !== 'domain') return url;
  const host = siteOf(url);
  return host ? host.replace(/^www\.(?=.+\.)/, '') : url;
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

// Which save scope the toolbar button uses: 'window' saves the window, 'current' saves the
// active tab, and 'smart' saves the highlighted tabs when more than one is highlighted,
// otherwise the whole window.
export const TOOLBAR_ACTIONS = ['window', 'smart', 'current', 'popup'];

// Resolves the toolbar button action from stored settings, mapping the legacy `useActionPopup`
// flag (which previously took precedence over `toolbarAction`) to 'popup'.
export function resolveToolbarAction(settings = {}) {
  if (settings?.toolbarAction === 'popup' || settings?.useActionPopup) return 'popup';
  return TOOLBAR_ACTIONS.includes(settings?.toolbarAction) ? settings.toolbarAction : 'window';
}

export function toolbarScope(action, tabs) {
  if (action === 'current') return 'this';
  if (action === 'smart' && tabs.filter((t) => t.highlighted).length > 1) return 'selected';
  return 'window';
}

// Plans saving tabs from multiple windows as one collection per window that has tabs to save.
// Respects excluded sites, `savePinnedTabs` and `skipDuplicates` (deduplicating against both
// `existing` collections and earlier windows in the same batch). Returns `{ collections, savedTabs,
// tabIds }`, where `tabIds` are all eligible tabs to close (including duplicates when
// `skipDuplicates` is on) and `savedTabs` are the browser tabs actually saved.
export function planWindowCollections(
  windowTabLists,
  extensionUrl,
  { excludedSites = [], savePinnedTabs = false, isFirefox = false, skipDuplicates = false, existing = [], now = Date.now(), id = randomId } = {},
) {
  const seen = skipDuplicates ? new Set(existing.flatMap((c) => c.tabs.map((t) => t.url))) : null;
  const collections = [];
  const savedTabs = [];
  const tabIds = [];
  for (const windowTabs of windowTabLists) {
    const eligible = tabsToSave(tabsInScope('window', windowTabs), extensionUrl, excludedSites, { savePinnedTabs, isFirefox });
    if (!eligible.length) continue;
    for (const tab of eligible) tabIds.push(tab.id);
    const toSave = seen ? eligible.filter((t) => !seen.has(t.url) && seen.add(t.url)) : eligible;
    if (toSave.length) {
      collections.push(newCollection(toSave, { now: now + collections.length, id }));
      savedTabs.push(...toSave);
    }
  }
  return { collections, savedTabs, tabIds };
}

const queryWords = (query) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

// For each folder id, its own name and its ancestors' names (top level first), matching the tree.
function folderNamesById(folders) {
  const parents = effectiveParents(folders);
  const byId = new Map(folders.map((f) => [f.id, f.name]));
  const names = new Map();
  for (const { id } of folders) {
    const path = [];
    for (let at = id; at && byId.has(at); at = parents.get(at)) path.unshift(byId.get(at));
    names.set(id, path);
  }
  return names;
}

// Search, shared by the TabStore page and the address bar: a tab matches when every word of the
// query appears in its title, URL or optional context (collection and ancestor folder names),
// ignoring case. An empty query matches every tab.
export function matchesQuery(tab, query, context = []) {
  const words = queryWords(query);
  if (!words.length) return true;
  const extra = typeof context === 'string' ? [context] : context;
  const text = [tab.title, tab.url, ...extra].filter(Boolean).join('\n').toLowerCase();
  return words.every((word) => text.includes(word));
}

// Collections that match `query`, each pared down to its matching tabs. A tab matches when every
// word appears in its title, URL, collection name or ancestor folder names.
export function searchCollections(collections, folders, query) {
  const words = queryWords(query);
  if (!words.length) return collections.map((collection) => ({ collection, tabs: collection.tabs }));
  const folderNames = folderNamesById(folders);
  const results = [];
  for (const collection of collections) {
    const contextText = [...(folderNames.get(collection.folderId) ?? []), collection.name].filter(Boolean).join('\n').toLowerCase();
    const remaining = words.filter((word) => !contextText.includes(word));
    const tabs = remaining.length
      ? collection.tabs.filter((tab) => {
          const text = `${tab.title ?? ''}\n${tab.url ?? ''}`.toLowerCase();
          return remaining.every((word) => text.includes(word));
        })
      : collection.tabs;
    if (tabs.length) results.push({ collection, tabs });
  }
  return results;
}

const byNewest = (collections) => [...collections].sort((a, b) => b.createdAt - a.createdAt);

// Saved tabs that match, as { collection, tab }, newest collection first, one per URL, at most `limit`.
export function findTabs(collections, query, limit = Infinity, folders = []) {
  const found = new Map();
  for (const { collection, tabs } of searchCollections(byNewest(collections), folders, query)) {
    for (const tab of tabs) {
      if (found.size >= limit) return [...found.values()];
      if (!found.has(tab.url)) found.set(tab.url, { collection, tab });
    }
  }
  return [...found.values()];
}

// The saved tab with exactly this URL, as { collection, tab }, from the newest collection that has one.
export function findTabByUrl(collections, url) {
  for (const collection of byNewest(collections)) {
    const tab = collection.tabs.find((t) => t.url === url);
    if (tab) return { collection, tab };
  }
}

// An address bar suggestion's text. Chromium parses it as XML, so it gets <dim> and <url> and its
// own text escaped; Firefox shows it as plain text, so markup would show up literally.
export function omniboxDescription(tab, { markup }) {
  const title = tab.title || tab.url;
  return markup ? `${escapeXml(title)} <dim>-</dim> <url>${escapeXml(tab.url)}</url>` : `${title} - ${tab.url}`;
}

const XML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const escapeXml = (text) => text.replace(/[&<>"']/g, (c) => XML_ENTITIES[c]);

// Collections are listed by `position`, smallest first. A collection that was never moved has none
// and sits at -createdAt, so new collections come first. Each collection keeps its own position,
// rather than one shared list of ids, so a move changes only the collection moved.
const positionOf = (c) => c.position ?? -c.createdAt;
const byPosition = (a, b) => positionOf(a) - positionOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function sortCollections(collections) {
  return [...collections].sort(byPosition);
}

// Reorders a collection to just before `beforeId`, or to the end for null. Returns { changed }.
export function reorderCollection(collections, id, beforeId, now = Date.now()) {
  const sorted = sortCollections(collections);
  const from = sorted.findIndex((c) => c.id === id);
  const rest = sorted.filter((c) => c.id !== id);
  const at = beforeId == null ? rest.length : rest.findIndex((c) => c.id === beforeId);
  if (from === -1 || at === -1 || at === from) return { changed: [] };
  const [before, after] = [rest[at - 1], rest[at]];
  const position = !before ? positionOf(after) - 1 : !after ? positionOf(before) + 1 : (positionOf(before) + positionOf(after)) / 2;
  if (!before || !after || (position > positionOf(before) && position < positionOf(after))) {
    return { changed: [{ ...sorted[from], position, updatedAt: now }] };
  }
  // No number left between the two neighbours: number every collection again.
  rest.splice(at, 0, sorted[from]);
  return { changed: rest.map((c, i) => ({ ...c, position: i, updatedAt: now })) };
}

// Puts `tabs` into the collection just before the tab `beforeId`, or at the end for null.
function insertTabs(collection, tabs, beforeId, now) {
  const rest = collection.tabs.filter((t) => !tabs.some((x) => x.id === t.id));
  const at = rest.findIndex((t) => t.id === beforeId);
  rest.splice(at === -1 ? rest.length : at, 0, ...tabs);
  return { ...collection, tabs: rest, updatedAt: now };
}

// Moves a saved tab to just before `beforeId` in collection `toId`, which may be the one it is
// in. Returns { changed, deleted }: a collection the move empties is deleted.
export function moveTab(collections, fromId, tabId, toId, beforeId = null, now = Date.now()) {
  const from = collections.find((c) => c.id === fromId);
  const to = collections.find((c) => c.id === toId);
  const tab = from?.tabs.find((t) => t.id === tabId);
  if (!tab || !to || from.locked || to.locked || tabId === beforeId) return { changed: [], deleted: [] };
  if (from === to) {
    const after = insertTabs(from, [tab], beforeId, now);
    const same = after.tabs.every((t, i) => t === from.tabs[i]);
    return { changed: same ? [] : [after], deleted: [] };
  }
  const left = removeTab(from, tabId, now);
  const changed = [insertTabs(to, [tab], beforeId, now)];
  if (left.tabs.length) changed.push(left);
  return { changed, deleted: left.tabs.length ? [] : [fromId] };
}

// Adds tabs that are open in the browser, as new saved tabs, just before `beforeId`.
export function addTabs(collection, tabs, beforeId = null, { now = Date.now(), id = randomId } = {}) {
  if (collection.locked) return collection;
  return insertTabs(collection, tabs.map((t) => toTab(t, id)), beforeId, now);
}

export function setLocked(collection, locked, now = Date.now()) {
  return Boolean(collection.locked) === locked ? collection : { ...collection, locked, updatedAt: now };
}

export function setStarred(collection, starred, now = Date.now()) {
  return Boolean(collection.starred) === starred ? collection : { ...collection, starred, updatedAt: now };
}

// Starred collections first; otherwise the order is kept (sort() is stable).
export const starredFirst = (collections) => [...collections].sort((a, b) => Boolean(b.starred) - Boolean(a.starred));

// Unlocked collections in sidebar order (starred first, then by position), for append targets.
export const unlockedCollections = (collections) => starredFirst(sortCollections(collections.filter((c) => !c.locked)));

// What store.updateCollection takes as "delete it": null, unless the collection is locked.
export const deleteCollection = (collection) => (collection.locked ? collection : null);

export function removeTabs(collection, tabIds, now = Date.now()) {
  if (collection.locked) return collection;
  return { ...collection, tabs: collection.tabs.filter((t) => !tabIds.has(t.id)), updatedAt: now };
}

export const removeTab = (collection, tabId, now) => removeTabs(collection, new Set([tabId]), now);

export function renameCollection(collection, name, now = Date.now()) {
  name = name.trim();
  return collection.locked || name === collection.name ? collection : { ...collection, name, updatedAt: now };
}

// Duplicates are exact URL matches; the first copy wins.
// A locked collection keeps its duplicates but still marks its URLs as seen.
function keepFirst(collection, seen, now) {
  if (collection.locked) {
    for (const t of collection.tabs) seen.add(t.url);
    return collection;
  }
  const tabs = collection.tabs.filter((t) => !seen.has(t.url) && seen.add(t.url));
  return tabs.length === collection.tabs.length ? collection : { ...collection, tabs, updatedAt: now };
}

export function dedupeCollection(collection, now = Date.now()) {
  return keepFirst(collection, new Set(), now);
}

// Across all collections the copy in a locked collection wins, then the copy in the oldest one.
// Collections left empty are deleted.
export function dedupeAll(collections, now = Date.now()) {
  const seen = new Set();
  const changed = [];
  const deleted = [];
  const lockedFirst = byAge(collections).sort((a, b) => Boolean(b.locked) - Boolean(a.locked));
  for (const collection of lockedFirst) {
    const after = keepFirst(collection, seen, now);
    if (after === collection) continue;
    if (after.tabs.length) changed.push(after);
    else deleted.push(collection.id);
  }
  return { changed, deleted };
}

const byAge = (collections) => [...collections].sort((a, b) => a.createdAt - b.createdAt);

export const COPY_FORMATS = ['url-title', 'title-url', 'url', 'markdown', 'rich'];

const escapeMarkdownText = (text) => text.replace(/\r?\n/g, ' ').replace(/[\\[\]<>]/g, '\\$&');
const escapeMarkdownUrl = (url) => url.replace(/[()<>\\\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

const LINE_FORMATS = {
  'url-title': (t) => `${t.url} | ${t.title}`,
  'title-url': (t) => `${t.title || t.url} | ${t.url}`,
  url: (t) => t.url,
  markdown: (t) => `[${escapeMarkdownText(t.title || t.url)}](${escapeMarkdownUrl(t.url)})`,
};

// Plain-text formatting for copying or exporting, oldest collection first, a blank line between
// collections. Unknown formats fall back to "url | title".
export function formatText(collections, format = 'url-title') {
  const line = LINE_FORMATS[format] ?? LINE_FORMATS['url-title'];
  return byAge(collections)
    .filter((collection) => collection.tabs.length)
    .map((collection) => collection.tabs.map(line).join('\n') + '\n')
    .join('\n');
}

export function formatHtml(collections) {
  return byAge(collections)
    .filter((collection) => collection.tabs.length)
    .map(
      (collection) =>
        `<ul>${collection.tabs.map((t) => `<li><a href="${escapeXml(t.url)}">${escapeXml(t.title || t.url)}</a></li>`).join('')}</ul>`,
    )
    .join('\n');
}

// Clipboard payload for the chosen format: plain text always, plus HTML for rich links.
export function formatCopy(collections, format = 'url-title') {
  return {
    text: formatText(collections, format === 'rich' ? 'url-title' : format),
    html: format === 'rich' ? formatHtml(collections) : null,
  };
}

// Plain-text format: one "url | title" per line, a blank line between collections.
export function exportText(collections) {
  return formatText(collections, 'url-title');
}

const hasControlChar = (text) => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

// Only http(s) URLs with a host and no whitespace or control characters are imported.
function isImportableUrl(text) {
  if (typeof text !== 'string' || /\s/.test(text) || hasControlChar(text) || !/^https?:\/\//i.test(text)) {
    return false;
  }
  try {
    const { protocol, hostname } = new URL(text);
    return (protocol === 'http:' || protocol === 'https:') && Boolean(hostname);
  } catch {
    return false;
  }
}

export function importText(text, { now = Date.now(), id = randomId } = {}) {
  if (typeof text !== 'string') return [];
  const blocks = text.split(/\r?\n\s*\r?\n/).map((block) =>
    block
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const bar = line.search(/\s\|/);
        const url = bar === -1 ? line : line.slice(0, bar).trim();
        const title = bar === -1 ? '' : line.slice(bar + 2).trim();
        return { url, title: title || url };
      })
      .filter((tab) => isImportableUrl(tab.url)),
  );
  return blocks.filter((tabs) => tabs.length).map((tabs, i) => newCollection(tabs, { now: now + i, id }));
}

export const BACKUP_VERSION = 1;

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const finiteNumber = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// Lossless JSON backup of folders and collections, preserving names, hierarchy, timestamps,
// manual order, and starred/locked flags.
export function exportJson({ collections = [], folders = [] } = {}) {
  const orderedFolders = [...folders]
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((f) => ({
      id: f.id,
      name: f.name,
      parentId: f.parentId ?? null,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt ?? f.createdAt,
    }));
  const orderedCollections = sortCollections(collections)
    .filter((c) => c.tabs?.length)
    .map((c) => {
      const record = {
        id: c.id,
        name: c.name ?? '',
        createdAt: c.createdAt,
        updatedAt: c.updatedAt ?? c.createdAt,
      };
      if (c.folderId != null) record.folderId = c.folderId;
      if (Number.isFinite(c.position)) record.position = c.position;
      if (c.starred) record.starred = true;
      if (c.locked) record.locked = true;
      record.tabs = c.tabs.map((t) => ({ id: t.id, url: t.url, title: t.title ?? '' }));
      return record;
    });
  return `${JSON.stringify({ v: BACKUP_VERSION, folders: orderedFolders, collections: orderedCollections }, null, 2)}\n`;
}

// Parses a JSON backup, validating every record and URL and remapping all IDs so importing never
// overwrites existing records or creates duplicate IDs.
export function importJson(text, { now = Date.now(), id = randomId } = {}) {
  if (typeof text !== 'string') throw new Error('Invalid JSON backup.');
  let parsed;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    throw new Error('Invalid JSON backup.');
  }
  if (!isPlainObject(parsed)) throw new Error('Unsupported backup format.');
  if (typeof parsed.v === 'number' && parsed.v > BACKUP_VERSION) {
    throw new Error('This backup was created by a newer version of TabStore.');
  }
  if (parsed.v !== BACKUP_VERSION) throw new Error('Unsupported backup format.');
  if (!Array.isArray(parsed.collections)) throw new Error('Invalid backup format.');
  if (parsed.folders !== undefined && !Array.isArray(parsed.folders)) throw new Error('Invalid backup format.');

  const validFolders = [];
  const seenFolderIds = new Set();
  for (const raw of parsed.folders ?? []) {
    if (!isPlainObject(raw)) continue;
    if (typeof raw.id !== 'string' || !raw.id.trim() || seenFolderIds.has(raw.id)) continue;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) continue;
    seenFolderIds.add(raw.id);
    const createdAt = finiteNumber(raw.createdAt) ?? now;
    const updatedAt = finiteNumber(raw.updatedAt) ?? createdAt;
    const parentId = typeof raw.parentId === 'string' && raw.parentId ? raw.parentId : null;
    validFolders.push({ id: raw.id, name, parentId, createdAt, updatedAt });
  }

  // Resolve missing parents and break cycles before remapping IDs.
  const parents = effectiveParents(validFolders);
  const folderIds = new Map(validFolders.map((f) => [f.id, id()]));
  const folders = validFolders.map((f) => {
    const parent = parents.get(f.id);
    return {
      id: folderIds.get(f.id),
      name: f.name,
      parentId: parent ? folderIds.get(parent) : null,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
    };
  });

  const collections = [];
  for (const raw of parsed.collections) {
    if (!isPlainObject(raw) || !Array.isArray(raw.tabs)) continue;
    const validTabs = [];
    for (const tab of raw.tabs) {
      if (!isPlainObject(tab) || typeof tab.url !== 'string') continue;
      const url = tab.url.trim();
      if (!isImportableUrl(url)) continue;
      validTabs.push({ url, title: typeof tab.title === 'string' ? tab.title : '' });
    }
    if (!validTabs.length) continue;
    const createdAt = finiteNumber(raw.createdAt) ?? now + collections.length;
    const updatedAt = finiteNumber(raw.updatedAt) ?? createdAt;
    const collection = {
      id: id(),
      name: typeof raw.name === 'string' ? raw.name.trim() : '',
      createdAt,
      updatedAt,
      tabs: validTabs.map((t) => ({ id: id(), url: t.url, title: t.title })),
    };
    if (typeof raw.folderId === 'string' && folderIds.has(raw.folderId)) {
      collection.folderId = folderIds.get(raw.folderId);
    }
    const position = finiteNumber(raw.position);
    if (position !== null) collection.position = position;
    if (raw.starred === true) collection.starred = true;
    if (raw.locked === true) collection.locked = true;
    collections.push(collection);
  }

  return { folders, collections };
}

// Parses either a JSON backup or plain-text links. When format is 'auto', JSON objects are parsed
// as backups (falling back to plain text only if JSON parsing fails and valid links are present).
export function parseImport(text, { format = 'auto', now = Date.now(), id = randomId } = {}) {
  if (format === 'json') return importJson(text, { now, id });
  if (format === 'text') return { folders: [], collections: importText(text, { now, id }) };
  if (typeof text !== 'string') return { folders: [], collections: [] };
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    let isJson = false;
    try {
      JSON.parse(trimmed);
      isJson = true;
    } catch {
      // Malformed JSON, or plain text whose first line starts with "{".
    }
    if (isJson) return importJson(trimmed, { now, id });
    const collections = importText(text, { now, id });
    if (collections.length) return { folders: [], collections };
    throw new Error('Invalid JSON backup.');
  }
  return { folders: [], collections: importText(text, { now, id }) };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function formatImportSummary({ tabs = 0, collections = 0, folders = 0 } = {}) {
  if (collections > 0 && folders > 0) {
    return `Imported ${plural(tabs, 'tab')} in ${plural(collections, 'collection')} and ${plural(folders, 'folder')}.`;
  }
  if (collections > 0) return `Imported ${plural(tabs, 'tab')} in ${plural(collections, 'collection')}.`;
  if (folders > 0) return `Imported ${plural(folders, 'folder')}.`;
  return '';
}

// Selecting saved tabs on the TabStore page. A selection is { selected: Set of tab ids, anchor },
// and `order` is the ids of the tabs on screen, top to bottom, across every collection shown.
// A plain click selects only that tab, `toggle` (Ctrl/Cmd+click, or the checkbox) adds or removes
// it, and `range` (Shift+click) selects from the anchor, the last tab clicked without Shift, to it.
// A range with toggle adds to the selection; without, it replaces it.
export function clickSelection({ selected, anchor }, order, id, { range = false, toggle = false } = {}) {
  if (range && order.includes(anchor) && order.includes(id)) {
    const [from, to] = [order.indexOf(anchor), order.indexOf(id)].sort((a, b) => a - b);
    const span = order.slice(from, to + 1);
    return { selected: new Set(toggle ? [...selected, ...span] : span), anchor };
  }
  if (!toggle) return { selected: new Set([id]), anchor: id };
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  return { selected: next, anchor: id };
}

// Only tabs on screen stay selected, so an action never touches a tab the user can't see.
export function limitSelection({ selected, anchor }, order) {
  const shown = new Set(order);
  return { selected: new Set([...selected].filter((id) => shown.has(id))), anchor: shown.has(anchor) ? anchor : null };
}

// The collections that hold any of the tabs, each cut down to those tabs.
export function pickTabs(collections, tabIds) {
  return collections.map((c) => ({ ...c, tabs: c.tabs.filter((t) => tabIds.has(t.id)) })).filter((c) => c.tabs.length);
}

// Removes the tabs from every unlocked collection, in the { changed, deleted } shape updateTree
// takes. Collections left empty are deleted.
export function deleteTabs(collections, tabIds, now = Date.now()) {
  const changed = [];
  const deleted = [];
  for (const collection of collections) {
    if (collection.locked || !collection.tabs.some((t) => tabIds.has(t.id))) continue;
    const after = removeTabs(collection, tabIds, now);
    if (after.tabs.length) changed.push(after);
    else deleted.push(collection.id);
  }
  return { changed, deleted };
}

// Moves the tabs from unlocked collections to the end of unlocked collection `targetId`, in the
// order of `collections`, or into a new collection when `targetId` is null. Tabs already in the
// target stay where they are. Collections left empty are deleted.
export function moveTabs(collections, tabIds, targetId, { now = Date.now(), id = randomId } = {}) {
  const target = collections.find((c) => c.id === targetId);
  if (targetId !== null && (!target || target.locked)) return { changed: [], deleted: [] };
  const sources = collections.filter((c) => c.id !== targetId && !c.locked);
  const moving = pickTabs(sources, tabIds).flatMap((c) => c.tabs);
  if (!moving.length) return { changed: [], deleted: [] };
  const { changed, deleted } = deleteTabs(sources, tabIds, now);
  const into = target ? { ...target, tabs: [...target.tabs, ...moving], updatedAt: now } : { ...newCollection([], { now, id }), tabs: moving };
  return { changed: [...changed, into], deleted };
}

// Folders. Each folder and each collection only records its own parent, so moving something
// rewrites one record and sync can merge records one at a time. Two devices can still produce a
// parent that no longer exists or a loop (each moved a folder into the other): buildTree shows
// both at the top level rather than lose them.

export function newFolder(name, parentId = null, { now = Date.now(), id = randomId } = {}) {
  return { id: id(), name: name.trim(), parentId, createdAt: now, updatedAt: now };
}

// A folder always has a name, so an empty one keeps the old name.
export function renameFolder(folder, name, now = Date.now()) {
  name = name.trim();
  return !name || name === folder.name ? folder : { ...folder, name, updatedAt: now };
}

export function moveCollection(collection, folderId, now = Date.now()) {
  folderId ||= null;
  return folderId === (collection.folderId ?? null) ? collection : { ...collection, folderId, updatedAt: now };
}

// The folder's ancestors, top level first, as the tree shows them.
export function folderPath(folders, id) {
  const parents = effectiveParents(folders);
  const path = [];
  for (let at = parents.get(id); at; at = parents.get(at)) path.unshift(at);
  return path;
}

// A folder can't move into itself or into a folder inside it.
export function moveFolder(folders, id, parentId, now = Date.now()) {
  parentId ||= null;
  const folder = folders.find((f) => f.id === id);
  if (!folder || parentId === (folder.parentId ?? null)) return folder;
  if (parentId && (parentId === id || folderPath(folders, parentId).includes(id))) return folder;
  return { ...folder, parentId, updatedAt: now };
}

// Deleting a folder keeps what was in it: its folders and collections move up to its parent.
export function deleteFolder(folders, collections, id, now = Date.now()) {
  const parentId = effectiveParents(folders).get(id) ?? null;
  return {
    changed: collections.filter((c) => c.folderId === id).map((c) => moveCollection(c, parentId, now)),
    changedFolders: folders.filter((f) => f.parentId === id && f.id !== id).map((f) => ({ ...f, parentId, updatedAt: now })),
    deletedFolders: [id],
  };
}

// Each folder's parent as shown: null for the top level, and also when the parent is gone or the
// folder is part of a loop.
function effectiveParents(folders) {
  const stored = new Map(folders.map((f) => [f.id, f.parentId ?? null]));
  const parents = new Map();
  for (const { id } of folders) {
    // Walk up until the top level, a missing folder, this folder again (a loop through it), or a
    // loop further up, which leaves this folder where it is.
    const seen = new Set();
    let at = stored.get(id);
    while (at && stored.has(at) && at !== id && !seen.has(at)) {
      seen.add(at);
      at = stored.get(at);
    }
    const parent = stored.get(id);
    parents.set(id, at === id || !stored.has(parent) ? null : parent);
  }
  return parents;
}

// The sidebar tree: { folders, collections } at each level, where each folder node is
// { folder, folders, collections, tabCount }. Folders sort by name, collections newest first.
export function buildTree(folders, collections) {
  const parents = effectiveParents(folders);
  const nodes = new Map(folders.map((folder) => [folder.id, { folder, folders: [], collections: [], tabCount: 0 }]));
  const root = { folders: [], collections: [] };
  const levelOf = (id) => (id && nodes.has(id) ? nodes.get(id) : root);
  for (const node of nodes.values()) levelOf(parents.get(node.folder.id)).folders.push(node);
  for (const collection of collections) levelOf(collection.folderId).collections.push(collection);
  const byName = (a, b) => a.folder.name.localeCompare(b.folder.name) || a.folder.createdAt - b.folder.createdAt;
  const sort = (level) => {
    level.folders.sort(byName);
    level.collections.sort((a, b) => Boolean(b.starred) - Boolean(a.starred) || byPosition(a, b));
    let tabs = level.collections.reduce((sum, c) => sum + c.tabs.length, 0);
    for (const child of level.folders) tabs += sort(child);
    level.tabCount = tabs;
    return tabs;
  };
  sort(root);
  return root;
}

// Every collection in tree order, as the sidebar lists them: each folder's contents before the
// collections beside it.
export function treeCollections(level) {
  return [...level.folders.flatMap(treeCollections), ...level.collections];
}

// Every folder in tree order with its depth (0 for the top level), for a "Move to" list.
export function flattenFolders(level, depth = 0) {
  return level.folders.flatMap((node) => [{ folder: node.folder, depth }, ...flattenFolders(node, depth + 1)]);
}

// Whether the collection's Restore button should open a new window, given the user's default
// restore target and the tabs currently open in the window.
export function shouldRestoreInNewWindow(restoreTarget, windowTabs, tabStoreUrl) {
  if (restoreTarget === 'new-window') return true;
  if (restoreTarget === 'new-window-unless-only') {
    const onlyTabStore = windowTabs.length === 1 && Boolean(windowTabs[0]?.url?.startsWith(tabStoreUrl));
    return !onlyTabStore;
  }
  return false;
}

// Where clicking a single saved tab on the TabStore page opens it.
export function singleTabDisposition(settings = {}) {
  return settings.focusClickedTab ? 'newForegroundTab' : 'newBackgroundTab';
}

// Options for tabs.create when restoring a tab. Firefox can create a background tab already
// discarded (and accepts `title` only then); Chromium rejects those fields and discards after.
export function tabCreateOptions(tab, windowId, { active = false, discard = false, isFirefox = false } = {}) {
  const options = { ...(windowId != null ? { windowId } : {}), url: tab.url, active };
  if (discard && !active && isFirefox) {
    options.discarded = true;
    if (tab.title) options.title = tab.title;
  }
  return options;
}
