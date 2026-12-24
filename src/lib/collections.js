// The collection model. Pure functions only: no browser APIs, so node:test covers all of it.
// A collection is { id, name, createdAt, updatedAt, folderId?, position?, locked?, starred?,
// tabs: [{ id, url, title }] }. An empty name means "show the date and time". A folder is
// { id, name, parentId, createdAt, updatedAt }. A missing folderId, or a null folderId or parentId,
// means the top level. Functions never mutate; they return new objects, or the same one when
// nothing changes.
//
// A tab id is unique within its collection. Whatever copies a saved tab gives the copy a new id, but
// two collections can still hold the same one: sync merges each collection by itself, so a tab moved
// in one browser while its old collection is edited in another ends up in both. Picked tabs are
// therefore named by collection and tab (see tabKey), never by tab id alone.
//
// A locked collection can't be renamed, deleted or have tabs added, moved or removed, by hand, by
// removing duplicates or by restoring it: restoring a locked collection always keeps its tabs.
// Only unlocking (and starring) changes it. A starred collection is listed first in the sidebar.

export const randomId = () => crypto.randomUUID();

const toTab = ({ url, title }, id) => ({ id: id(), url, title: title || '' });

export function newCollection(tabs, { name = '', now = Date.now(), id = randomId } = {}) {
  return { id: id(), name: name.trim(), createdAt: now, updatedAt: now, tabs: tabs.map((t) => toTab(t, id)) };
}

// Which of a window's `saveable` tabs start checked in the popup: if more than one of `windowTabs` is
// highlighted, saveable or not, only the highlighted ones; otherwise all of them.
export function defaultPopupSelection(windowTabs, saveable) {
  const several = windowTabs.filter((t) => t.highlighted).length > 1;
  return new Set(saveable.filter((t) => t.highlighted || !several).map((t) => t.id));
}

// Until a new tab's first page arrives, Chromium reports its URL as '' (or about:blank) and where it
// is going as `pendingUrl`. Firefox reports only about:blank, which a loading tab shares with a
// really blank one.
const isBlank = (url) => !url || /^about:blank(?:[?#]|$)/i.test(url);

// The tab at the address to save it under. The title of a blank page isn't the title of the page
// that is coming, so it is dropped.
const atDestination = (tab) => (isBlank(tab.url) ? { ...tab, url: tab.pendingUrl, title: '' } : tab);

// Which open tabs a save takes, each with the URL to store. A tab that is still loading its first
// page is saved at the address it is going to if the browser gives it; a tab with no address but
// about:blank is never saved, and so never closed. TabStore's own pages (anything under
// `extensionUrl`) are never saved either, and neither are tabs from excluded sites or pages TabStore
// couldn't reopen. Pinned tabs stay open unless `savePinnedTabs` is on.
export function tabsToSave(tabs, extensionUrl, excludedSites = [], { savePinnedTabs = false, isFirefox = false } = {}) {
  return tabs.map(atDestination).filter(
    (t) =>
      (savePinnedTabs || !t.pinned) &&
      !isBlank(t.url) &&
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
export function canReopen(url, { isFirefox } = {}) {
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

// The links in a drop, as [{ url, title }]. `getData` is the drop's dataTransfer.getData.
export function droppedLinks(getData) {
  const mozUrl = getData('text/x-moz-url').split(/\r?\n/);
  const links = [];
  for (let i = 0; i < mozUrl.length; i += 2) {
    const url = mozUrl[i].trim();
    if (URL.canParse(url)) links.push({ url, title: mozUrl[i + 1]?.trim() || url });
  }
  if (links.length) return links;
  return getData('text/uri-list')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => !line.startsWith('#') && URL.canParse(line))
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
export function resolveToolbarAction({ toolbarAction, useActionPopup } = {}) {
  if (useActionPopup) return 'popup';
  return TOOLBAR_ACTIONS.includes(toolbarAction) ? toolbarAction : 'window';
}

export const DEFAULT_SETTINGS = {
  keepAfterRestore: false,
  discardRestoredTabs: false,
  restoreTarget: 'current',
  focusClickedTab: false,
  urlDisplay: 'full',
  toolbarAction: 'window',
  skipDuplicates: false,
  savePinnedTabs: false,
  excludedSites: [],
  copyFormat: 'url-title',
};

// Returns stored settings filled in with defaults and with any legacy `useActionPopup` dropped.
export function normaliseSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : undefined;
  const merged = { ...DEFAULT_SETTINGS, ...source, toolbarAction: resolveToolbarAction(source) };
  delete merged.useActionPopup;
  return merged;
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
  { excludedSites, savePinnedTabs, isFirefox, skipDuplicates, existing = [], now = Date.now(), id = randomId } = {},
) {
  const collections = [];
  const savedTabs = [];
  const tabIds = [];
  for (const windowTabs of windowTabLists) {
    const eligible = tabsToSave(tabsInScope('window', windowTabs), extensionUrl, excludedSites, { savePinnedTabs, isFirefox });
    tabIds.push(...eligible.map((t) => t.id));
    const toSave = skipDuplicates ? skipSavedDuplicates(eligible, [...existing, ...collections]) : eligible;
    if (toSave.length) {
      collections.push(newCollection(toSave, { now: now + collections.length, id }));
      savedTabs.push(...toSave);
    }
  }
  return { collections, savedTabs, tabIds };
}

// For each folder id, its ancestors' names and its own (top level first, a line each), as the tree
// shows them.
function folderNamesById(folders) {
  const parents = effectiveParents(folders);
  const names = new Map(folders.map((f) => [f.id, f.name]));
  return new Map(folders.map(({ id }) => [id, [...ancestors(parents, id), id].map((at) => names.get(at)).join('\n')]));
}

// Search, shared by the TabStore page and the address bar. Collections that match `query`, each
// pared down to its matching tabs: a tab matches when every word of the query appears in its
// title, URL, collection name or ancestor folder names, ignoring case. Words don't span fields.
export function searchCollections(collections, folders, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const folderNames = folderNamesById(folders);
  return collections.flatMap((collection) => {
    const context = [folderNames.get(collection.folderId), collection.name].join('\n').toLowerCase();
    const remaining = words.filter((word) => !context.includes(word));
    const tabs = collection.tabs.filter((tab) => remaining.every((word) => `${tab.title}\n${tab.url}`.toLowerCase().includes(word)));
    return tabs.length ? [{ collection, tabs }] : [];
  });
}

const byNewest = (collections) => [...collections].sort((a, b) => b.createdAt - a.createdAt);

// Saved tabs that match, as { collection, tab }, newest collection first, one per URL, at most `limit`.
export function findTabs(collections, query, limit = Infinity, folders = []) {
  const found = new Map();
  for (const { collection, tabs } of searchCollections(byNewest(collections), folders, query)) {
    for (const tab of tabs) if (!found.has(tab.url)) found.set(tab.url, { collection, tab });
  }
  return [...found.values()].slice(0, limit);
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
// Ids compare by code unit, not by locale, so every device breaks a tie the same way.
const compareIds = (a, b) => (a > b) - (a < b);
const byPosition = (a, b) => positionOf(a) - positionOf(b) || compareIds(a.id, b.id);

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
  // Halfway between the new neighbours, or one past the only neighbour at either end.
  const [before, after] = [rest[at - 1], rest[at]];
  const low = before ? positionOf(before) : positionOf(after) - 2;
  const high = after ? positionOf(after) : positionOf(before) + 2;
  const position = (low + high) / 2;
  if (low < position && position < high) return { changed: [{ ...sorted[from], position, updatedAt: now }] };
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

// The changed collections in the { changed, deleted } shape store.updateTree takes: a collection
// left empty is deleted.
const toUpdate = (changed) => ({ changed: changed.filter((c) => c.tabs.length), deleted: changed.filter((c) => !c.tabs.length).map((c) => c.id) });

// Tabs to add to a collection that holds `present`, with a new id for each whose id is taken there.
function withFreeIds(tabs, present, id) {
  const taken = new Set(present.map((t) => t.id));
  return tabs.map((t) => {
    const free = taken.has(t.id) ? { ...t, id: id() } : t;
    taken.add(free.id);
    return free;
  });
}

// Moves a saved tab to just before `beforeId` in collection `toId`, which may be the one it is
// in. A collection the move empties is deleted.
export function moveTab(collections, fromId, tabId, toId, beforeId = null, now = Date.now(), id = randomId) {
  const [from, to] = [fromId, toId].map((id) => collections.find((c) => c.id === id && !c.locked));
  const tab = from?.tabs.find((t) => t.id === tabId);
  if (!tab || !to) return toUpdate([]);
  if (from === to) {
    if (tabId === beforeId) return toUpdate([]);
    const after = insertTabs(from, [tab], beforeId, now);
    return toUpdate(after.tabs.every((t, i) => t === from.tabs[i]) ? [] : [after]);
  }
  return toUpdate([insertTabs(to, withFreeIds([tab], to.tabs, id), beforeId, now), removeTab(from, tabId, now)]);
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

// The sidebar lists starred collections first, then by position.
const sidebarOrder = (collections) => starredFirst(sortCollections(collections));

// Unlocked collections in sidebar order, for append targets.
export const unlockedCollections = (collections) => sidebarOrder(collections.filter((c) => !c.locked));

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
  const tabs = collection.tabs.filter((t) => (collection.locked || !seen.has(t.url)) && seen.add(t.url));
  return tabs.length === collection.tabs.length ? collection : { ...collection, tabs, updatedAt: now };
}

export function dedupeCollection(collection, now = Date.now()) {
  return keepFirst(collection, new Set(), now);
}

// Across all collections the copy in a locked collection wins, then the copy in the oldest one.
// Collections left empty are deleted.
export function dedupeAll(collections, now = Date.now()) {
  const seen = new Set();
  const lockedFirst = byAge(collections).sort((a, b) => Boolean(b.locked) - Boolean(a.locked));
  return toUpdate(lockedFirst.map((c) => keepFirst(c, seen, now)).filter((after, i) => after !== lockedFirst[i]));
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

// Each collection that has tabs, oldest first, as its tabs formatted by `line`.
const linesByCollection = (collections, line) => byAge(collections).filter((c) => c.tabs.length).map((c) => c.tabs.map(line));

// Plain-text formatting for copying or exporting, oldest collection first, a blank line between
// collections. Unknown formats fall back to "url | title".
export function formatText(collections, format = 'url-title') {
  const line = LINE_FORMATS[format] || LINE_FORMATS['url-title'];
  return linesByCollection(collections, line).map((lines) => `${lines.join('\n')}\n`).join('\n');
}

export function formatHtml(collections) {
  const item = (t) => `<li><a href="${escapeXml(t.url)}">${escapeXml(t.title || t.url)}</a></li>`;
  return linesByCollection(collections, item).map((items) => `<ul>${items.join('')}</ul>`).join('\n');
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

// Imports are where outside text enters the model, so this is the one place it is checked. Only
// URLs with no whitespace or control characters, that the browser can parse, come in: from plain
// text http(s) ones, and from a JSON backup also the local files, browser pages, extension pages
// and page sources that can be saved. Schemes that carry their own content or script (javascript:, data:, blob:,
// vbscript:) never do.
const WEB_URL = /^https?:\/\/\S*$/i;
const BACKUP_URL = /^(?:(?:view-source:)?https?:\/\/|file:|about:|(?:chrome|edge|brave|opera|vivaldi|chrome-extension|moz-extension):\/\/)\S*$/i;
const isImportableUrl = (url, allowed) => allowed.test(url) && ![...url].some((c) => c < ' ' || c === '\x7f') && URL.canParse(url);

// A "url | title" line; with no title, the URL is the title.
function readLine(line) {
  const bar = line.search(/\s\|/);
  const url = bar === -1 ? line : line.slice(0, bar).trim();
  const title = bar === -1 ? '' : line.slice(bar + 2).trim();
  return { url, title: title || url };
}

// Plain text: a "url | title" line per tab, a blank line between collections. Lines without an
// importable URL, such as headings and notes, are left out.
export function importText(text, { now = Date.now(), id = randomId } = {}) {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.split(/\r?\n/).map((line) => readLine(line.trim())).filter((tab) => isImportableUrl(tab.url, WEB_URL)))
    .filter((tabs) => tabs.length)
    .map((tabs, i) => newCollection(tabs, { now: now + i, id }));
}

export const BACKUP_VERSION = 1;

// JSON backup of every saved tab (importJson says which it brings back): folders oldest first, then collections in sidebar order (leaving out empty
// ones), with names, hierarchy, timestamps, manual order and starred and locked flags.
export function exportJson({ collections, folders }) {
  const backup = {
    v: BACKUP_VERSION,
    folders: [...folders].sort((a, b) => a.createdAt - b.createdAt || compareIds(a.id, b.id)).map(backupFolder),
    collections: sortCollections(collections).filter((c) => c.tabs.length).map(backupCollection),
  };
  return `${JSON.stringify(backup, null, 2)}\n`;
}

const backupFolder = ({ id, name, parentId, createdAt, updatedAt }) => ({ id, name, parentId, createdAt, updatedAt });

// Optional fields that aren't set stay undefined, which JSON leaves out.
const backupCollection = (c) => ({
  id: c.id,
  name: c.name,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
  folderId: c.folderId || undefined,
  position: c.position,
  starred: c.starred || undefined,
  locked: c.locked || undefined,
  tabs: c.tabs.map(({ id, url, title }) => ({ id, url, title })),
});

const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);
const textOf = (value) => (typeof value === 'string' ? value : '');

// The parsed JSON, or undefined when the text isn't JSON.
function parseJson(text) {
  try {
    return JSON.parse(text.trim());
  } catch {
    return undefined;
  }
}

// Parses a JSON backup. Records missing what they need and URLs TabStore wouldn't import are left
// out (`skipped` counts the tabs), and every record gets a new id, so importing never overwrites
// what is saved.
export function importJson(text, { now = Date.now(), id = randomId } = {}) {
  const backup = parseJson(text);
  if (backup === undefined) throw new Error('Invalid JSON backup.');
  return readBackup(backup, { now, id });
}

function readBackup(backup, { now, id }) {
  if (typeof backup?.v === 'number' && backup.v > BACKUP_VERSION) {
    throw new Error('This backup was created by a newer version of TabStore.');
  }
  if (backup?.v !== BACKUP_VERSION) throw new Error('Unsupported backup format.');
  const { folders = [], collections } = backup;
  if (!Array.isArray(folders) || !Array.isArray(collections)) throw new Error('Invalid backup format.');
  const valid = readFolders(folders, now);
  // A parent that is missing or part of a loop becomes the top level before ids change.
  const parents = effectiveParents(valid);
  const newIds = new Map(valid.map((f) => [f.id, id()]));
  const read = readCollections(collections, newIds, { now, id });
  return {
    folders: valid.map((f) => ({ ...f, id: newIds.get(f.id), parentId: parents.get(f.id) && newIds.get(parents.get(f.id)) })),
    collections: read,
    skipped: collections.flatMap(rawTabs).length - read.flatMap(rawTabs).length,
  };
}

// The folders that have an id and a name, the first of each id.
function readFolders(raw, now) {
  const folders = new Map();
  for (const folder of raw) {
    const name = textOf(folder?.name).trim();
    if (!textOf(folder?.id).trim() || !name || folders.has(folder.id)) continue;
    const createdAt = finiteOr(folder.createdAt, now);
    folders.set(folder.id, { id: folder.id, name, parentId: folder.parentId, createdAt, updatedAt: finiteOr(folder.updatedAt, createdAt) });
  }
  return [...folders.values()];
}

const rawTabs = (collection) => (Array.isArray(collection?.tabs) ? collection.tabs : []);

// The collections that have an importable tab. One with no creation time sorts as imported now,
// in the order of the backup.
function readCollections(raw, newIds, { now, id }) {
  const collections = [];
  for (const collection of raw) {
    const tabs = rawTabs(collection).flatMap(readTab);
    if (tabs.length) collections.push(readCollection(collection, tabs, { now: now + collections.length, newIds, id }));
  }
  return collections;
}

function readCollection(raw, tabs, { now, newIds, id }) {
  const createdAt = finiteOr(raw.createdAt, now);
  return {
    ...newCollection(tabs, { name: textOf(raw.name), now: createdAt, id }),
    updatedAt: finiteOr(raw.updatedAt, createdAt),
    ...(newIds.has(raw.folderId) && { folderId: newIds.get(raw.folderId) }),
    ...(Number.isFinite(raw.position) && { position: raw.position }),
    ...(raw.starred === true && { starred: true }),
    ...(raw.locked === true && { locked: true }),
  };
}

// A backup tab with an importable URL, as [{ url, title }], or [] without one.
function readTab(tab) {
  const url = textOf(tab?.url).trim();
  return isImportableUrl(url, BACKUP_URL) ? [{ url, title: textOf(tab.title) }] : [];
}

// Parses either a JSON backup or plain-text links. In 'auto', text that starts "{" is a backup,
// unless it isn't JSON and has links in it.
export function parseImport(text, { format = 'auto', now = Date.now(), id = randomId } = {}) {
  const options = { now, id };
  if (format === 'json') return importJson(text, options);
  const braced = format === 'auto' && text.trim().startsWith('{');
  const backup = braced ? parseJson(text) : undefined;
  if (backup !== undefined) return readBackup(backup, options);
  const collections = importText(text, options);
  if (braced && !collections.length) throw new Error('Invalid JSON backup.');
  return { folders: [], collections, skipped: 0 };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function formatImportSummary({ tabs, collections, folders }) {
  const parts = [collections && `${plural(tabs, 'tab')} in ${plural(collections, 'collection')}`, folders && plural(folders, 'folder')];
  const imported = parts.filter(Boolean).join(' and ');
  return imported ? `Imported ${imported}.` : '';
}

// Names one saved tab across all collections.
export const tabKey = (collectionId, tabId) => `${collectionId}/${tabId}`;

// Selecting saved tabs on the TabStore page. A selection is { selected: Set of tab keys, anchor },
// and `order` is the keys of the tabs on screen, top to bottom, across every collection shown.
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

// The collections that hold any of the picked tabs (a Set of tab keys), each cut down to those tabs.
export function pickTabs(collections, picked) {
  return collections.map((c) => ({ ...c, tabs: c.tabs.filter((t) => picked.has(tabKey(c.id, t.id))) })).filter((c) => c.tabs.length);
}

// Removes the picked tabs from unlocked collections. Collections left empty are deleted.
export function deleteTabs(collections, picked, now = Date.now()) {
  const unlocked = new Map(collections.filter((c) => !c.locked).map((c) => [c.id, c]));
  const holding = pickTabs([...unlocked.values()], picked);
  return toUpdate(holding.map(({ id, tabs }) => removeTabs(unlocked.get(id), new Set(tabs.map((t) => t.id)), now)));
}

// Moves the picked tabs from unlocked collections to the end of unlocked collection `targetId`, in the
// order of `collections`, or into a new collection when `targetId` is null. Tabs already in the
// target stay where they are. Collections left empty are deleted.
export function moveTabs(collections, picked, targetId, { now = Date.now(), id = randomId } = {}) {
  const target = collections.find((c) => c.id === targetId && !c.locked);
  if (targetId !== null && !target) return toUpdate([]);
  const sources = collections.filter((c) => c.id !== targetId && !c.locked);
  const moving = pickTabs(sources, picked).flatMap((c) => c.tabs);
  if (!moving.length) return toUpdate([]);
  const { changed, deleted } = deleteTabs(sources, picked, now);
  const to = target || newCollection([], { now, id });
  return { changed: [...changed, insertTabs(to, withFreeIds(moving, to.tabs, id), null, now)], deleted };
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
  return folderId === (collection.folderId || null) ? collection : { ...collection, folderId, updatedAt: now };
}

// The ids of the folders above `id`, top level first, given each folder's effective parent.
function ancestors(parents, id) {
  const path = [];
  for (let at = parents.get(id); at; at = parents.get(at)) path.unshift(at);
  return path;
}

// The folder's ancestors, top level first, as the tree shows them.
export function folderPath(folders, id) {
  return ancestors(effectiveParents(folders), id);
}

// A folder can't move into itself or into a folder inside it.
export function moveFolder(folders, id, parentId, now = Date.now()) {
  parentId ||= null;
  const folder = folders.find((f) => f.id === id);
  if (!folder || parentId === folder.parentId) return folder;
  if (parentId && (parentId === id || folderPath(folders, parentId).includes(id))) return folder;
  return { ...folder, parentId, updatedAt: now };
}

// Deleting a folder keeps what was in it: its folders and collections move up to its parent.
export function deleteFolder(folders, collections, id, now = Date.now()) {
  const parentId = effectiveParents(folders).get(id) || null;
  return {
    changed: collections.filter((c) => c.folderId === id).map((c) => moveCollection(c, parentId, now)),
    changedFolders: folders.filter((f) => f.parentId === id && f.id !== id).map((f) => ({ ...f, parentId, updatedAt: now })),
    deletedFolders: [id],
  };
}

// Each folder's parent as shown: null for the top level, and also when the parent is gone or the
// folder is part of a loop.
function effectiveParents(folders) {
  const stored = new Map(folders.map((f) => [f.id, f.parentId]));
  const parents = new Map();
  for (const { id } of folders) {
    // Walk up until the top level, a missing folder, this folder again (a loop through it), or a
    // loop further up, which leaves this folder where it is.
    const seen = new Set();
    let at = stored.get(id);
    while (stored.has(at) && at !== id && !seen.has(at)) {
      seen.add(at);
      at = stored.get(at);
    }
    const parent = stored.get(id);
    parents.set(id, at === id || !stored.has(parent) ? null : parent);
  }
  return parents;
}

// The sidebar tree: { folders, collections } at each level, where each folder node is
// { folder, folders, collections, tabCount }. Folders sort by name, collections in sidebar order.
export function buildTree(folders, collections) {
  const parents = effectiveParents(folders);
  const nodes = new Map(folders.map((folder) => [folder.id, { folder, folders: [], collections: [] }]));
  const root = { folders: [], collections: [] };
  const levelOf = (id) => (nodes.has(id) ? nodes.get(id) : root);
  for (const node of nodes.values()) levelOf(parents.get(node.folder.id)).folders.push(node);
  for (const collection of collections) levelOf(collection.folderId).collections.push(collection);
  const byName = (a, b) => a.folder.name.localeCompare(b.folder.name) || a.folder.createdAt - b.folder.createdAt;
  // Sorts each level and counts the tabs in it and below it.
  const sort = (level) => {
    level.folders.sort(byName);
    level.collections = sidebarOrder(level.collections);
    const own = level.collections.reduce((sum, c) => sum + c.tabs.length, 0);
    level.tabCount = level.folders.reduce((sum, child) => sum + sort(child), own);
    return level.tabCount;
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
  const onlyTabStore = windowTabs.length === 1 && windowTabs[0].url.startsWith(tabStoreUrl);
  return restoreTarget === 'new-window' || (restoreTarget === 'new-window-unless-only' && !onlyTabStore);
}

// Where clicking a single saved tab on the TabStore page opens it.
export function singleTabDisposition(settings = {}) {
  return settings.focusClickedTab ? 'newForegroundTab' : 'newBackgroundTab';
}

// Options for tabs.create when restoring a tab. Firefox can create a background tab already
// discarded (and accepts `title` only then); Chromium rejects those fields and discards after.
export function tabCreateOptions(tab, windowId, { active = false, discard, isFirefox } = {}) {
  const options = { ...(windowId != null ? { windowId } : {}), url: tab.url, active };
  if (discard && !active && isFirefox) {
    options.discarded = true;
    if (tab.title) options.title = tab.title;
  }
  return options;
}
