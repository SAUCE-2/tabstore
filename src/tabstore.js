import {
  currentWindowId,
  isFirefox,
  openTabs,
  privateWindowNeedsPermission,
  restoreCollection,
  restoreCollectionDefault,
  restoreCollectionInNewWindow,
  restoreCollectionInPrivateWindow,
  saveInto,
} from './lib/actions.js';
import {
  buildTree,
  clickSelection,
  dedupeAll,
  dedupeCollection,
  droppedLinks,
  deleteCollection,
  deleteFolder,
  deleteTabs,
  flattenFolders,
  folderPath,
  formatCopy,
  formatUrl,
  limitSelection,
  LINK_DRAG_TYPES,
  moveCollection,
  moveFolder,
  moveTab,
  moveTabs,
  newCollection,
  newFolder,
  pickTabs,
  renameCollection,
  renameFolder,
  reorderCollection,
  searchCollections,
  setLocked,
  setStarred,
  singleTabDisposition,
  starredFirst,
  treeCollections,
} from './lib/collections.js';
import { emptyFaviconCache, faviconSrc } from './lib/favicons.js';
import { shouldFocusSearch } from './lib/shortcuts.js';
import {
  FAVICONS_KEY,
  api,
  getFavicons,
  getSettings,
  getTree,
  onStorageChanged,
  touchesTree,
  updateCollection,
  updateTree,
} from './lib/store.js';
import { initSyncUi } from './lib/sync-ui.js';
import { applyUndo, captureUndo, removedTabCount } from './lib/undo.js';

const $ = (selector) => document.querySelector(selector);
const collectionTemplate = $('#collection-template').content;
const tabTemplate = $('#tab-template').content;
const nodeTemplate = $('#node-template').content;
const moveItemTemplate = $('#move-item-template').content;
const folderTemplate = $('#folder-template').content;
const contentTemplate = $('#content-template').content;
const menu = $('#item-menu');
const moveMenu = $('#move-menu');
const moveDialog = $('#move-dialog');
const moveItemMenu = $('#move-item-menu');
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const windowId = currentWindowId;
const label = (collection) => collection.name || dateFormat.format(collection.createdAt);

const extensionUrl = api.runtime.getURL('');

let collections = [];
let folders = [];
let tree = buildTree([], []);
let favicons = emptyFaviconCache();
let urlDisplay = 'full';
// The collection or folder shown in the main pane, and the one Restore and the item menu act on,
// or ALL for every collection (the sidebar's Collections heading). Kept in the URL hash, so a
// reload shows the same one.
const ALL = 'all';
let selectedId = location.hash.slice(1);
// The tree item that takes Tab focus (roving tabindex), and the folders that are open.
let focusedId = '';
// Whether the selected item is on screen, so Restore and the item menu can act on it.
let actionable = false;
const expanded = loadExpanded();

// The address bar opens the page with ?search=<text>. It fills the search box once, then leaves
// the URL, so a reload doesn't bring back a search that was since cleared.
const params = new URLSearchParams(location.search);
if (params.has('search')) {
  $('#search').value = params.get('search');
  history.replaceState(null, '', location.pathname + location.hash);
}

const selected = () => collections.find((c) => c.id === selectedId) ?? folders.find((f) => f.id === selectedId);
const isFolder = (id) => folders.some((f) => f.id === id);
const isLocked = (id) => Boolean(collections.find((c) => c.id === id)?.locked);
const folderOfSelected = () => {
  if (isFolder(selectedId)) return selectedId;
  const folderId = selected()?.folderId;
  return folderId && isFolder(folderId) ? folderId : null;
};

// Which folders are open is this browser's own view of the tree, so it stays out of
// storage.local (and out of sync). localStorage can be unavailable, so every use is guarded.
function loadExpanded() {
  try {
    return new Set(JSON.parse(localStorage.getItem('tabstore-expanded')) ?? []);
  } catch {
    return new Set();
  }
}

function setExpanded(id, open) {
  if (open) expanded.add(id);
  else expanded.delete(id);
  try {
    localStorage.setItem('tabstore-expanded', JSON.stringify([...expanded]));
  } catch {
    // Not remembered, which only costs re-opening folders after a reload.
  }
}

// Opens the folders above an item, so the tree shows it.
function reveal(id) {
  const collection = collections.find((c) => c.id === id);
  const folderId = collection ? collection.folderId : id;
  if (!folderId || !isFolder(folderId)) return;
  for (const ancestor of [...folderPath(folders, folderId), ...(collection ? [folderId] : [])]) setExpanded(ancestor, true);
}

// The tabs picked with the checkboxes or Ctrl/Cmd/Shift+click, which the selection bar acts on.
// Not to be confused with the selected collection above. Only tabs on screen stay picked, so while
// searching it can span several collections, and changing the search drops the tabs it hides.
let picked = { selected: new Set(), anchor: null };
// The selection bar's Delete takes two clicks, like the item menu's.
let deleteArmed = false;
const shownTabIds = () => [...document.querySelectorAll('.tabs li')].map((li) => li.dataset.id);
const pickedCollections = () => pickTabs(collections, picked.selected);

function pick(next) {
  const same = next.selected.size === picked.selected.size && [...next.selected].every((id) => picked.selected.has(id));
  if (!same) deleteArmed = false;
  picked = next;
  paintPicked();
}

const clearPicked = () => pick({ selected: new Set(), anchor: null });

function paintPicked() {
  for (const li of document.querySelectorAll('.tabs li')) {
    const on = picked.selected.has(li.dataset.id);
    li.classList.toggle('picked', on);
    li.querySelector('.pick').checked = on;
  }
  const count = picked.selected.size;
  $('#selection-bar').hidden = !count;
  for (const button of ['#restore', '#dedupe-all']) $(button).hidden = count > 0;
  $('#selection-count').textContent = `${count} selected`;
  const editable = pickedCollections()
    .filter((c) => !c.locked)
    .reduce((n, c) => n + c.tabs.length, 0);
  if (!editable) deleteArmed = false;
  for (const id of ['#move-selected', '#delete-selected']) {
    $(id).disabled = !editable;
  }
  $('#delete-selected .label').textContent = deleteArmed ? 'Confirm delete' : 'Delete';
  $('#delete-selected').toggleAttribute('data-armed', deleteArmed);
  if (count) menu.hidePopover();
  else moveMenu.hidePopover();
}

function select(id) {
  setSelected(id);
  reveal(id);
  focusedId = id;
  render();
}

function setSelected(id) {
  selectedId = id;
  history.replaceState(null, '', id ? `#${id}` : location.pathname);
}

function applyFavicon(container, src) {
  const img = container.querySelector('.favicon-img');
  const fallback = container.querySelector('.favicon-fallback');
  if (!src) {
    img.hidden = true;
    img.removeAttribute('src');
    fallback.removeAttribute('hidden');
    return;
  }
  img.addEventListener(
    'error',
    () => {
      img.hidden = true;
      img.removeAttribute('src');
      fallback.removeAttribute('hidden');
    },
    { once: true },
  );
  img.src = src;
  img.hidden = false;
  fallback.setAttribute('hidden', '');
}

function collectionSection(collection, tabs) {
  const section = collectionTemplate.cloneNode(true).firstElementChild;
  section.dataset.id = collection.id;
  const name = section.querySelector('.name');
  name.value = collection.name;
  name.placeholder = dateFormat.format(collection.createdAt);
  // Locked: the name is read-only, there are no delete buttons, and the badge says why.
  name.readOnly = Boolean(collection.locked);
  section.classList.toggle('locked', Boolean(collection.locked));
  section.querySelector('.locked-badge').hidden = !collection.locked;
  section.querySelector('.count').textContent = plural(collection.tabs.length, 'tab');
  section.querySelector('.tabs').append(
    ...tabs.map((tab) => {
      const li = tabTemplate.cloneNode(true).firstElementChild;
      li.dataset.id = tab.id;
      applyFavicon(li, faviconSrc(tab.url, { isFirefox, extensionUrl, cache: favicons }));
      const link = li.querySelector('.open');
      link.href = tab.url;
      link.textContent = tab.title || tab.url;
      li.querySelector('.pick').setAttribute('aria-label', `Select ${link.textContent}`);
      const urlEl = li.querySelector('.url');
      urlEl.textContent = formatUrl(tab.url, urlDisplay);
      urlEl.hidden = urlDisplay === 'none';
      if (collection.locked) {
        li.draggable = false;
        li.querySelector('.move').remove();
        li.querySelector('.remove').remove();
      }
      return li;
    }),
  );
  return section;
}

// A folder in the main pane: its name and its folders, each one opening on click. Its collections
// follow it as their own sections, with their tabs.
function folderSection(node) {
  const section = folderTemplate.cloneNode(true).firstElementChild;
  section.dataset.id = node.folder.id;
  section.querySelector('.name').value = node.folder.name;
  const items = node.folders.length + node.collections.length;
  section.querySelector('.count').textContent = `${plural(items, 'item')}, ${plural(node.tabCount, 'tab')}`;
  const content = (id, text, count) => {
    const li = contentTemplate.cloneNode(true).firstElementChild;
    const button = li.querySelector('.item');
    button.dataset.id = id;
    button.querySelector('.label').textContent = text;
    button.querySelector('.count').textContent = plural(count, 'tab');
    return li;
  };
  section.querySelector('.contents').append(
    ...node.folders.map((child) => content(child.folder.id, child.folder.name, child.tabCount)),
  );
  section.querySelector('.empty-folder').hidden = items > 0;
  return section;
}

// The tree node for a folder id, or the top level for none.
function findNode(id, level = tree) {
  if (!id) return level;
  for (const child of level.folders) {
    const found = child.folder.id === id ? child : findNode(id, child);
    if (found) return found;
  }
  return null;
}

function treeItem({ id, text, count, depth, folder, starred, locked, children }) {
  const li = nodeTemplate.cloneNode(true).firstElementChild;
  li.dataset.id = id;
  li.style.setProperty('--depth', depth);
  const labelEl = li.querySelector('.label');
  labelEl.id = `label-${id}`;
  labelEl.textContent = text;
  // Named by its label alone; otherwise a folder's name would include everything inside it.
  li.setAttribute('aria-labelledby', labelEl.id);
  li.querySelector('.count').textContent = count;
  if (id === selectedId) li.setAttribute('aria-selected', 'true');
  const nodeEl = li.querySelector('.node');
  // toggleAttribute, because SVG elements have no `hidden` property.
  nodeEl.querySelector('.star').toggleAttribute('hidden', !starred);
  nodeEl.querySelector('.lock').toggleAttribute('hidden', !locked);
  if (starred || locked) {
    nodeEl.title = [starred && 'Starred', locked && 'Locked'].filter(Boolean).join(', ');
  }
  nodeEl.draggable = true;
  nodeEl.dataset.drag = folder ? 'folder' : 'collection';
  nodeEl.dataset.drop = folder ? 'folder' : 'collection';
  if (!folder) li.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
  if (folder) {
    li.classList.add('is-folder');
    li.querySelector('.kind use').setAttribute('href', '#i-folder');
  }
  if (children) {
    const open = expanded.has(id);
    li.setAttribute('aria-expanded', String(open));
    // Closed folders render no children, so every rendered item is a visible one.
    if (open) {
      const group = document.createElement('ul');
      group.setAttribute('role', 'group');
      group.append(...children());
      li.append(group);
    }
  }
  return li;
}

function treeItems(level, depth = 0) {
  return [
    ...level.folders.map((node) => {
      const hasChildren = node.folders.length + node.collections.length > 0;
      const children = hasChildren && (() => treeItems(node, depth + 1));
      return treeItem({ id: node.folder.id, text: node.folder.name, count: node.tabCount, depth, folder: true, children });
    }),
    ...level.collections.map((c) => treeItem({ id: c.id, text: label(c), count: c.tabs.length, depth, starred: c.starred, locked: c.locked })),
  ];
}

const visibleItems = () => [...$('#tree').querySelectorAll('[role="treeitem"]')];
const itemOf = (id) => visibleItems().find((li) => li.dataset.id === id);

function render() {
  const query = $('#search').value.trim();
  // Keep whatever is being typed into a name, since a re-render would reset it.
  const focused = document.activeElement?.matches('#collections .name') && document.activeElement;
  const editing = focused && {
    id: sectionId(focused),
    value: focused.value,
    start: focused.selectionStart,
    end: focused.selectionEnd,
  };
  const treeFocused = $('#tree').contains(document.activeElement);
  const focusedTab = document.activeElement?.matches('.collection .open') && document.activeElement.closest('li').dataset.id;

  const showAll = selectedId === ALL;
  // A fallback selection is revealed, so its sidebar item (and the menu on it) is on screen.
  if (!showAll && !selected()) {
    setSelected(collections[0]?.id ?? tree.folders[0]?.folder.id ?? '');
    reveal(selectedId);
  }
  const folderNode = isFolder(selectedId) && findNode(selectedId);
  const whole = (collection) => ({ collection, tabs: collection.tabs });

  // While searching, every collection with a match is shown; otherwise the selected collection,
  // every collection in the selected folder, or every collection there is.
  const shown = query
    ? searchCollections(collections, folders, query)
    : showAll
      ? treeCollections(tree).map(whole)
      : folderNode
        ? folderNode.collections.map(whole)
        : collections.filter((c) => c.id === selectedId).map(whole);

  $('#total-tabs').textContent = plural(tree.tabCount, 'tab');
  if (showAll) $('#show-all').setAttribute('aria-current', 'true');
  else $('#show-all').removeAttribute('aria-current');
  $('#tree').replaceChildren(...treeItems(tree));
  // One item takes Tab focus: the last one focused if it is still visible, else the selected one.
  const tabStop = itemOf(focusedId) ?? itemOf(selectedId) ?? visibleItems()[0];
  if (tabStop) {
    tabStop.tabIndex = 0;
    focusedId = tabStop.dataset.id;
    if (treeFocused) tabStop.focus();
  }

  $('#collections').replaceChildren(
    ...(folderNode && !query ? [folderSection(folderNode)] : []),
    ...shown.map(({ collection, tabs }) => collectionSection(collection, tabs)),
  );

  $('#empty').hidden = collections.length + (showAll ? 0 : folders.length) > 0;
  // While a search hides the selected item, there is nothing on screen to act on. Restore acts on
  // one item, so the view of every collection has none.
  actionable = showAll ? false : folderNode ? !query : shown.some(({ collection }) => collection.id === selectedId);
  $('#restore').disabled = !actionable || Boolean(folderNode);
  if (!actionable || menu.dataset.target !== selectedId) menu.hidePopover();
  updateMenu();
  if (focusedTab) $(`.collection li[data-id="${focusedTab}"] .open`)?.focus();
  // Their list of collections would be out of date.
  moveMenu.hidePopover();
  moveItemMenu.hidePopover();
  pick(limitSelection(picked, shownTabIds()));
  if (moveDialog.open && moveDialog.dataset.target !== selectedId) moveDialog.close();

  if (editing) {
    const input = $(`#collections [data-id="${editing.id}"] .name`);
    if (input && !input.readOnly) {
      input.value = editing.value;
      input.focus();
      input.setSelectionRange(editing.start, editing.end);
    }
  }
}

async function loadSettings() {
  ({ urlDisplay } = await getSettings());
  document.body.dataset.urlDisplay = urlDisplay;
}

async function loadFavicons() {
  favicons = isFirefox ? await getFavicons() : emptyFaviconCache();
}

async function loadTree() {
  ({ collections, folders } = await getTree());
  collections = starredFirst(collections);
  tree = buildTree(folders, collections);
}

async function refresh() {
  await loadTree();
  render();
}


const STATUS_MS = 4000;
const UNDO_STATUS_MS = 9000;
const statusEl = $('#status');
let statusTimer = 0;
let statusDuration = 0;
let pendingUndo = null;

function clearStatus() {
  clearTimeout(statusTimer);
  statusTimer = 0;
  statusDuration = 0;
  pendingUndo = null;
  statusEl.replaceChildren();
}

function scheduleStatusClear(ms) {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(clearStatus, ms);
}

function showStatus(text, options = {}) {
  const { ms = options.onUndo ? UNDO_STATUS_MS : STATUS_MS, onUndo = null } =
    typeof options === 'number' ? { ms: options } : options;
  clearTimeout(statusTimer);
  statusDuration = ms;
  pendingUndo = onUndo;
  const message = document.createElement('span');
  message.className = 'status-text';
  message.textContent = text;
  if (onUndo) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'status-undo';
    button.textContent = 'Undo';
    button.addEventListener('click', async () => {
      const undo = pendingUndo;
      clearStatus();
      if (undo) await undo();
    });
    statusEl.replaceChildren(message, button);
  } else {
    statusEl.replaceChildren(message);
  }
  scheduleStatusClear(ms);
}

// Keep an undo toast open while hovered or focused from the keyboard.
statusEl.addEventListener('pointerenter', () => {
  if (pendingUndo) clearTimeout(statusTimer);
});
statusEl.addEventListener('pointerleave', () => {
  if (pendingUndo && !statusEl.contains(document.activeElement)) scheduleStatusClear(statusDuration);
});
statusEl.addEventListener('focusin', () => {
  if (pendingUndo) clearTimeout(statusTimer);
});
statusEl.addEventListener('focusout', (event) => {
  if (pendingUndo && !statusEl.contains(event.relatedTarget) && !statusEl.matches(':hover')) {
    scheduleStatusClear(statusDuration);
  }
});
statusEl.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && pendingUndo) {
    event.stopPropagation();
    clearStatus();
  }
});

async function restoreSnapshot(snapshot, restoreSelectedId) {
  await updateTree((current) => applyUndo(snapshot, current));
  if (restoreSelectedId) {
    await loadTree();
    if (collections.some((c) => c.id === restoreSelectedId) || folders.some((f) => f.id === restoreSelectedId)) {
      select(restoreSelectedId);
    } else {
      render();
    }
  }
}

async function applyDestructive(mutate, describe) {
  const prevSelected = selectedId;
  let outcome = null;
  await updateTree((before) => {
    const patch = mutate(before) ?? {};
    const snapshot = captureUndo(before, patch);
    outcome = { before, patch, snapshot };
    return patch;
  });
  const { before, patch, snapshot } = outcome;
  if (!snapshot) {
    const emptyMessage = describe.empty?.(before);
    if (emptyMessage) showStatus(emptyMessage);
    return false;
  }
  const restoreSelectedId =
    patch.deleted?.includes(prevSelected) || patch.deletedFolders?.includes(prevSelected) ? prevSelected : null;
  showStatus(describe.done(before, patch), {
    onUndo: () => restoreSnapshot(snapshot, restoreSelectedId),
  });
  return true;
}

const [aPrivateWindow, privateWindow] = isFirefox ? ['a private window', 'private window'] : ['an incognito window', 'incognito window'];
menu.querySelector('[data-action="restore-private-window"] .label').textContent = `Restore in a new ${privateWindow}`;

async function restoreInPrivateWindow(id) {
  if (await privateWindowNeedsPermission()) {
    showStatus('To restore in a private window, allow TabStore to run in private windows: open Add-ons and themes, choose TabStore and set “Run in Private Windows” to Allow.', 15_000);
    return;
  }
  try {
    const opened = await restoreCollectionInPrivateWindow(id);
    if (opened === null) return;
    showStatus(opened ? `Opened ${plural(opened, 'tab')} in ${aPrivateWindow}.` : `None of these tabs can open in ${aPrivateWindow}.`);
  } catch (error) {
    showStatus(`Couldn’t open ${aPrivateWindow}: ${error.message}`, 10_000);
  }
}

// The collection or folder a control in the main pane belongs to.
const sectionId = (el) => el.closest('section[data-id]').dataset.id;

// What an item on the page stands for, when it is dragged or moved: a saved tab, a collection, or
// a folder. Links dragged in from outside the page are 'outside' items: see outsideItem.
function dragItemOf(el) {
  const source = el.closest('[data-drag]') ?? (el.matches?.('[role="treeitem"]') ? el.querySelector(':scope > .node[data-drag]') : null);
  if (!source) return null;
  const { drag: kind } = source.dataset;
  if (kind === 'tab') return { kind, tabId: source.dataset.id, collectionId: sectionId(source) };
  return { kind, id: source.closest('[role="treeitem"]').dataset.id };
}

// Puts a saved tab, or the links an outside drag carried, into a collection just before the saved tab
// `beforeId` (null for the end), or into a new collection when `toId` is null.
function placeTab(item, toId, beforeId = null) {
  if (item.kind === 'outside') return saveDropped(item, toId, beforeId);
  return updateTree(({ collections }) => {
    if (toId) return moveTab(collections, item.collectionId, item.tabId, toId, beforeId);
    const fresh = newCollection([]);
    return moveTab([...collections, fresh], item.collectionId, item.tabId, fresh.id);
  });
}

function placeCollection(id, beforeId, folderId) {
  return updateTree(({ collections }) => {
    const target = collections.find((c) => c.id === id);
    if (!target) return {};
    const nextFolder = folderId === undefined ? (target.folderId ?? null) : (folderId || null);
    const moved = moveCollection(target, nextFolder);
    const siblings = collections.filter((c) => c.id !== id && (c.folderId ?? null) === nextFolder);
    const { changed } = reorderCollection([...siblings, moved], id, beforeId);
    if (changed.length) return { changed };
    return moved !== target ? { changed: [moved] } : {};
  });
}

// Moves a folder into another folder, or to the top level for null.
function placeFolder(id, parentId) {
  return updateTree(({ folders }) => {
    const before = folders.find((f) => f.id === id);
    const after = moveFolder(folders, id, parentId);
    return { changedFolders: after && after !== before ? [after] : [] };
  });
}

// Items are placed before an id, so "after" means before the next item in the list, or at the end.
const idOf = (li) => li?.dataset.id ?? null;
const nextId = (el) => idOf(el.closest('li').nextElementSibling);
const treeItemId = (el) => el.closest('[role="treeitem"]').dataset.id;

// Drop targets, by their data-drop attribute. `place` says where an item dropped on `el` lands:
// 'before' or 'after' it, or 'into' it, or nothing when `el` doesn't take that item.
const halfOf = (el, event) => {
  const { top, height } = el.getBoundingClientRect();
  return event.clientY < top + height / 2 ? 'before' : 'after';
};
const isTabLike = (item) => item.kind === 'tab' || item.kind === 'outside';
const dropTargets = {
  // A saved tab: tabs land before or after it.
  tab: {
    place: (item, el, event) => isTabLike(item) && !isLocked(sectionId(el)) && halfOf(el, event),
    drop: (item, el, place) => placeTab(item, sectionId(el), place === 'before' ? el.dataset.id : nextId(el)),
  },
  // An open collection in the main pane: tabs go in at the end.
  tabs: {
    place: (item, el) => isTabLike(item) && !isLocked(el.dataset.id) && 'into',
    drop: (item, el) => placeTab(item, el.dataset.id),
  },
  // A collection in the sidebar: tabs go in at the end, collections land before or after it.
  collection: {
    place: (item, el, event) =>
      item.kind === 'collection' ? halfOf(el, event) : item.kind !== 'folder' && !isLocked(treeItemId(el)) && 'into',
    drop: (item, el, place) => {
      const targetId = treeItemId(el);
      if (item.kind !== 'collection') return placeTab(item, targetId);
      const targetFolder = collections.find((c) => c.id === targetId)?.folderId ?? null;
      return placeCollection(item.id, place === 'before' ? targetId : nextId(el), targetFolder);
    },
  },
  // A folder in the sidebar: collections and other folders go inside it.
  folder: {
    place: (item, el) => (item.kind === 'collection' || (item.kind === 'folder' && item.id !== treeItemId(el))) && 'into',
    drop: (item, el) => {
      const targetId = treeItemId(el);
      if (item.kind === 'collection') return updateCollection(item.id, (c) => moveCollection(c, targetId));
      return placeFolder(item.id, targetId);
    },
  },
  // Empty space in the main pane: tabs make a new collection.
  new: {
    place: (item) => isTabLike(item) && 'into',
    drop: (item) => placeTab(item, null),
  },
  // The sidebar's heading and the empty space under the tree: tabs make a new collection, and
  // collections and folders move out of their folders to the top level.
  sidebar: {
    place: (item) => (isTabLike(item) || !isTopLevel(item)) && 'into',
    drop: (item) => {
      if (isTabLike(item)) return placeTab(item, null);
      if (item.kind === 'folder') return placeFolder(item.id, null);
      return placeCollection(item.id, null, null);
    },
  },
};
// Whether a dragged collection or folder already shows at the top level of the tree.
const isTopLevel = (item) => !itemOf(item.id)?.parentElement.closest('[role="treeitem"]');

// Native drag and drop. The page can't read a drag's data until the drop, so the item is kept here.
let dragged = null;
let marked = null;

// A drag of links from outside the page, such as a link on another page or an address-bar URL.
// Its data can only be read on the drop, so readOutside fills the item in then.
function outsideItem(event) {
  const types = event.dataTransfer?.types ?? [];
  return LINK_DRAG_TYPES.some((type) => types.includes(type)) ? { kind: 'outside' } : null;
}

// A link's source may allow only 'link', and a drop with an effect the source doesn't allow never fires.
const outsideEffect = (allowed) => (/copy|all|uninitialized/i.test(allowed) ? 'copy' : 'link');

const readOutside = (item, dataTransfer) => ({ ...item, links: droppedLinks((type) => dataTransfer.getData(type)) });

// Dropped links are saved; nothing closes, since a link needn't be an open tab.
async function saveDropped({ links }, toId, beforeId) {
  const saved = links.length ? await saveInto(links, toId, beforeId) : [];
  if (!saved.length) showStatus('Nothing saved: the drop had only TabStore pages, never-saved sites or pages the browser won’t reopen, or the collection is locked.');
}

function mark(el, place) {
  if (marked && marked !== el) delete marked.dataset.dropPlace;
  marked = el;
  if (el) el.dataset.dropPlace = place;
}

function dropTarget(event, item) {
  const el = item && event.target.closest?.('[data-drop]');
  const place = el && dropTargets[el.dataset.drop].place(item, el, event);
  return place ? { el, place } : null;
}

document.addEventListener('dragstart', (event) => {
  dragged = event.target.closest && dragItemOf(event.target);
  if (!dragged) return;
  const source = event.target.closest('[data-drag]');
  const url = source.querySelector('.open')?.href;
  // Firefox starts a drag only once it has some data.
  event.dataTransfer.setData('text/plain', url ?? source.textContent);
  if (url) event.dataTransfer.setData('text/uri-list', url);
  event.dataTransfer.effectAllowed = 'move';
  document.body.dataset.dragging = dragged.kind;
});

document.addEventListener('dragover', (event) => {
  const item = dragged ?? outsideItem(event);
  if (item?.kind === 'outside') document.body.dataset.dragging = 'outside';
  const target = dropTarget(event, item);
  mark(target?.el, target?.place);
  if (!target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = item.kind === 'outside' ? outsideEffect(event.dataTransfer.effectAllowed) : 'move';
});

document.addEventListener('drop', (event) => {
  let item = dragged ?? outsideItem(event);
  if (!item) return;
  const target = dropTarget(event, item);
  // Without this Firefox opens a dropped link.
  event.preventDefault();
  if (item.kind === 'outside') item = readOutside(item, event.dataTransfer);
  if (target) dropTargets[target.el.dataset.drop].drop(item, target.el, target.place);
  endDrag();
});

// An outside drag ends no drag here, so its marks go when it leaves the window.
document.addEventListener('dragleave', (event) => {
  if (!dragged && !event.relatedTarget) endDrag();
});

function endDrag() {
  dragged = null;
  mark(null);
  delete document.body.dataset.dragging;
}
document.addEventListener('dragend', endDrag);

// The keyboard alternative: Alt+Up and Alt+Down move a saved tab or a collection one place, and
// "Move to" (the arrow button) moves a saved tab into any collection.
document.addEventListener('keydown', (event) => {
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
  const item = dragItemOf(event.target);
  if (!item || (item.kind !== 'tab' && item.kind !== 'collection') || !event.target.matches('.open, [role="treeitem"]')) return;
  if (item.kind === 'tab' && isLocked(item.collectionId)) return;
  event.preventDefault();
  const li = event.target.closest('li');
  const neighbour = event.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
  if (!neighbour || neighbour.classList.contains('is-folder')) return;
  const beforeId = event.key === 'ArrowUp' ? idOf(neighbour) : nextId(neighbour);
  if (item.kind === 'tab') placeTab(item, item.collectionId, beforeId);
  else placeCollection(item.id, beforeId);
});

function moveChoice(text, icon) {
  const button = moveItemTemplate.cloneNode(true).firstElementChild;
  button.querySelector('use').setAttribute('href', `#${icon}`);
  button.querySelector('.label').textContent = text;
  return button;
}

let moving = null;
let moveButton = null;

document.addEventListener('click', (event) => {
  const button = event.target.closest('.move');
  if (!button) return;
  moving = dragItemOf(button);
  moveButton = button;
});

moveItemMenu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open' || !moving) return;
  const fresh = moveChoice('New collection', 'i-plus');
  fresh.dataset.to = '';
  moveItemMenu.replaceChildren(
    ...collections
      .filter((c) => c.id !== moving.collectionId)
      .map((c) => {
        const button = moveChoice(label(c), c.locked ? 'i-lock' : 'i-move');
        button.dataset.to = c.id;
        button.disabled = Boolean(c.locked);
        return button;
      }),
    fresh,
  );
  placePopover(moveItemMenu, moveButton, { align: 'left' });
});

moveItemMenu.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-to]');
  if (!button || button.disabled || !moving) return;
  moveItemMenu.hidePopover();
  placeTab(moving, button.dataset.to || null);
});

// Opening an item from the sidebar or a folder ends a search.
function open(id) {
  $('#search').value = '';
  select(id);
}

function toggle(id, open = !expanded.has(id)) {
  setExpanded(id, open);
  focusedId = id;
  render();
}

// Clicking an item opens it; the chevron opens or closes a folder without opening it. Opening a
// folder also expands it.
$('#tree').addEventListener('click', (event) => {
  const item = event.target.closest('[role="treeitem"]');
  if (!item) return;
  const { id } = item.dataset;
  if (event.target.closest('.node-menu')) {
    // Activated without a press (by assistive technology, say), the menu is still open.
    const wasOpen = (event.detail > 0 && menuWasOpenFor === id) || (menu.matches(':popover-open') && menu.dataset.target === id);
    menuWasOpenFor = null;
    if (wasOpen) return menu.hidePopover();
    return showItemMenu(id, (node) => node.querySelector('.node-menu').getBoundingClientRect());
  }
  if (event.target.closest('.chevron') && item.hasAttribute('aria-expanded')) return toggle(id);
  if (isFolder(id)) setExpanded(id, true);
  open(id);
});

// Each item's menu opens from its button, from a right-click (at the pointer), or from Shift+F10
// or the Menu key (under the item, with its first action focused; see the tree's keydown handler). Opening the menu opens the item,
// which redraws the tree, so the place to show it is measured on the redrawn item's row.
function showItemMenu(id, placeOn, { focusFirst = false, afterRelease = false } = {}) {
  open(id);
  const node = itemOf(id)?.querySelector(':scope > .node');
  if (!actionable || !node) return;
  const box = placeOn(node);
  const show = () => {
    if (selectedId !== id || !actionable) return;
    menu.hidePopover();
    menuAnchor = { getBoundingClientRect: () => box };
    menu.showPopover();
    // Placed assuming a narrower menu; keep the whole of it on screen.
    const overflow = menu.getBoundingClientRect().right - (innerWidth - 8);
    if (overflow > 0) menu.style.left = `${Math.max(8, menu.getBoundingClientRect().left - overflow)}px`;
    if (focusFirst) menu.querySelector('button:not([hidden]):not(:disabled)')?.focus();
  };
  // On Linux and macOS a right-click opens the menu on press, and Firefox closes a popover when
  // the button is released outside it, so it shows once the button is up.
  if (afterRelease) addEventListener('pointerup', () => setTimeout(show), { once: true, capture: true });
  else show();
}

// A press on an item's button while its menu is open closes the menu, and the click that follows
// must not open it again.
let menuWasOpenFor = null;
$('#tree').addEventListener('pointerdown', (event) => {
  const button = event.target.closest('.node-menu');
  menuWasOpenFor = button && menu.matches(':popover-open') ? menu.dataset.target : null;
});

$('#tree').addEventListener('contextmenu', (event) => {
  const item = event.target.closest('[role="treeitem"]');
  if (!item) return;
  event.preventDefault();
  const { id } = item.dataset;
  const { clientX: x, clientY: y } = event;
  showItemMenu(id, () => new DOMRect(x, y, 0, 0), { afterRelease: Boolean(event.buttons & 2) });
});

// Keyboard use follows the WAI-ARIA tree pattern: arrows move, Right and Left open, close and
// step in and out of folders, Home and End jump, Enter or Space opens, and typing a letter jumps to
// the next item whose name starts with it. Shift+F10 or the Menu key opens the item's menu.
const typeahead = { text: '', timer: 0 };
$('#tree').addEventListener('keydown', (event) => {
  const item = event.target.closest('[role="treeitem"]');
  if (!item || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    return showItemMenu(item.dataset.id, (node) => node.getBoundingClientRect(), { focusFirst: true });
  }
  const items = visibleItems();
  const index = items.indexOf(item);
  const { id } = item.dataset;
  const isOpen = item.getAttribute('aria-expanded') === 'true';
  const move = (to) => {
    if (!to) return;
    focusedId = to.dataset.id;
    for (const li of items) li.tabIndex = li === to ? 0 : -1;
    to.focus();
  };
  const keys = {
    ArrowDown: () => move(items[index + 1]),
    ArrowUp: () => move(items[index - 1]),
    Home: () => move(items[0]),
    End: () => move(items.at(-1)),
    ArrowRight: () => {
      if (item.getAttribute('aria-expanded') === 'false') toggle(id, true);
      else if (isOpen) move(items[index + 1]);
    },
    ArrowLeft: () => (isOpen ? toggle(id, false) : move(item.parentElement.closest('[role="treeitem"]'))),
    Enter: () => open(id),
    ' ': () => open(id),
  };
  if (keys[event.key]) {
    event.preventDefault();
    keys[event.key]();
  } else if (event.key.length === 1 && event.key.trim() && event.key !== '/') {
    clearTimeout(typeahead.timer);
    typeahead.text += event.key.toLowerCase();
    typeahead.timer = setTimeout(() => (typeahead.text = ''), 600);
    // A repeated single letter cycles through the items that start with it.
    const start = typeahead.text.length === 1 ? index + 1 : index;
    const ordered = [...items.slice(start), ...items.slice(0, start)];
    move(ordered.find((li) => li.querySelector('.label').textContent.toLowerCase().startsWith(typeahead.text)));
  }
});

$('#tree').addEventListener('focusin', (event) => {
  const item = event.target.closest('[role="treeitem"]');
  if (item) focusedId = item.dataset.id;
});

// A new folder goes where you are: inside the open folder, or beside the open collection. It opens
// with its name selected, ready to type over.
$('#new-folder').addEventListener('click', async () => {
  const folder = newFolder('New folder', folderOfSelected());
  await updateTree(() => ({ changedFolders: [folder] }));
  await loadTree();
  select(folder.id);
  const input = $(`#collections .folder[data-id="${folder.id}"] .name`);
  input.focus();
  input.select();
});

// A click on a tab's title opens it. Its checkbox toggles it; anywhere else on the row picks it, with
// Ctrl/Cmd to toggle and Shift for a range, the same on the title.
$('#collections').addEventListener('click', async (event) => {
  // closest(), because a click on a button's icon lands on the <svg> inside it.
  const target = event.target.closest('a, button, input');
  if (target?.matches('.item')) {
    open(target.dataset.id);
    return;
  }
  const row = event.target.closest('.tabs li');
  if (!row || target?.matches('.move')) return;
  if (target?.matches('.remove')) {
    const collectionId = sectionId(target);
    const tabId = row.dataset.id;
    await applyDestructive(
      ({ collections }) => deleteTabs(collections.filter((c) => c.id === collectionId), new Set([tabId])),
      { done: (before, patch) => `Deleted ${plural(removedTabCount(before, patch), 'tab')}.` },
    );
    return;
  }
  const toggle = event.ctrlKey || event.metaKey;
  const range = event.shiftKey;
  const checkbox = Boolean(target?.matches('.pick'));
  // The checkbox ticks itself; preventing that would undo the tick paintPicked() makes.
  if (!checkbox) event.preventDefault();
  if (target?.matches('.open') && !toggle && !range) {
    await openTabs(sectionId(target), new Set([row.dataset.id]), await windowId(), singleTabDisposition(await getSettings()));
    return;
  }
  pick(clickSelection(picked, shownTabIds(), row.dataset.id, { range, toggle: toggle || checkbox }));
});

// Shift+click would otherwise select the text between the two clicks.
$('#collections').addEventListener('mousedown', (event) => {
  if (event.shiftKey && event.target.closest('.tabs li')) event.preventDefault();
});

// "/" focuses search, Esc clears the picked tabs and Ctrl/Cmd+A picks every tab on screen,
// except while typing.
addEventListener('keydown', (event) => {
  if (shouldFocusSearch(event)) {
    event.preventDefault();
    $('#search').focus();
    return;
  }
  if (event.target.matches?.('input:not(.pick), textarea')) return;
  if (event.key === 'Escape' && picked.selected.size && !document.querySelector(':popover-open') && !moveDialog.open) {
    clearPicked();
  } else if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
    const order = shownTabIds();
    if (!order.length) return;
    event.preventDefault();
    pick({ selected: new Set(order), anchor: picked.anchor });
  }
});

$('#clear-selection').addEventListener('click', clearPicked);

// Opened tabs leave their collections unless "Keep collections after restoring" is on.
$('#open-selected').addEventListener('click', async () => {
  const groups = pickedCollections();
  const win = await windowId();
  clearPicked();
  for (const c of groups) await openTabs(c.id, new Set(c.tabs.map((t) => t.id)), win);
});

async function copyCollections(targetCollections) {
  const count = targetCollections.reduce((sum, c) => sum + c.tabs.length, 0);
  try {
    const { copyFormat } = await getSettings();
    const { text, html } = formatCopy(targetCollections, copyFormat);
    if (html && typeof ClipboardItem === 'function' && typeof navigator.clipboard.write === 'function') {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
    } else {
      await navigator.clipboard.writeText(text);
    }
    showStatus(`Copied ${plural(count, 'link')}.`);
  } catch {
    showStatus('Couldn’t copy to the clipboard.');
  }
}

$('#copy-selected').addEventListener('click', () => copyCollections(pickedCollections()));

$('#delete-selected').addEventListener('click', async () => {
  if (!deleteArmed) {
    deleteArmed = true;
    paintPicked();
    return;
  }
  const ids = new Set(picked.selected);
  clearPicked();
  await applyDestructive(({ collections }) => deleteTabs(collections, ids), {
    done: (before, patch) => `Deleted ${plural(removedTabCount(before, patch), 'tab')}.`,
  });
});

// Lists "New collection" and every collection. One that already holds every picked tab is disabled.
moveMenu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  placePopover(moveMenu, $('#move-selected'));
  const fresh = moveChoice('New collection', 'i-plus');
  fresh.dataset.target = '';
  const targets = collections.map((c) => {
    const button = moveChoice(label(c), c.locked ? 'i-lock' : 'i-move');
    button.dataset.target = c.id;
    button.disabled = Boolean(c.locked) || [...picked.selected].every((id) => c.tabs.some((t) => t.id === id));
    return button;
  });
  moveMenu.replaceChildren(fresh, document.createElement('hr'), ...targets);
});

moveMenu.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-target]');
  if (!button || button.disabled) return;
  const targetId = button.dataset.target || null;
  const target = targetId && collections.find((c) => c.id === targetId);
  if (targetId && !target) return;
  const name = target ? label(target) : 'a new collection';
  const ids = picked.selected;
  const moved = pickTabs(
    collections.filter((c) => c.id !== targetId && !c.locked),
    ids,
  ).reduce((n, c) => n + c.tabs.length, 0);
  moveMenu.hidePopover();
  clearPicked();
  await updateTree(({ collections }) => moveTabs(collections, ids, targetId));
  showStatus(`Moved ${plural(moved, 'tab')} to ${name}.`);
});

function renameFolderTo(id, name) {
  return updateTree(({ folders }) => {
    const folder = folders.find((f) => f.id === id);
    const after = folder && renameFolder(folder, name);
    return { changedFolders: after && after !== folder ? [after] : [] };
  });
}

function rename(input) {
  const id = sectionId(input);
  if (input.closest('.folder')) {
    // An emptied folder name goes back to the old one.
    if (!input.value.trim()) input.value = folders.find((f) => f.id === id)?.name ?? '';
    return renameFolderTo(id, input.value);
  }
  return updateCollection(id, (c) => renameCollection(c, input.value));
}

$('#collections').addEventListener('change', (event) => {
  if (event.target.matches('.name')) rename(event.target);
});

$('#collections').addEventListener('keydown', (event) => {
  if (!event.target.matches('.name') || event.key !== 'Enter') return;
  rename(event.target);
  event.target.blur();
});

$('#search').addEventListener('input', render);

$('#restore').addEventListener('click', async () => restoreCollectionDefault(selectedId, await windowId()));

$('#dedupe-all').addEventListener('click', () =>
  applyDestructive(({ collections }) => dedupeAll(collections), {
    done: (before, patch) => `Removed ${plural(removedTabCount(before, patch), 'duplicate')}.`,
    empty: ({ collections }) => (collections.length ? 'No duplicates found.' : ''),
  }),
);

$('#options').addEventListener('click', () => api.runtime.openOptionsPage());

// Menus are popovers in the top layer, so each is placed by hand: under its button, or above it
// when the button is near the bottom of the window.
function placePopover(popover, button, { align = 'right' } = {}) {
  const box = button.getBoundingClientRect();
  const below = innerHeight - box.bottom > 200 || box.top < innerHeight - box.bottom;
  popover.style.top = below ? `${box.bottom + 4}px` : 'auto';
  popover.style.bottom = below ? 'auto' : `${innerHeight - box.top + 4}px`;
  popover.style.maxHeight = `${(below ? innerHeight - box.bottom : box.top) - 12}px`;
  // Align right edges for toolbar menus unless that would push a narrow-screen menu off the left edge.
  if (align === 'right' && box.right >= Math.min(innerWidth - 8, 240)) {
    popover.style.left = '';
    popover.style.right = `${Math.max(8, innerWidth - box.right)}px`;
  } else {
    popover.style.right = '';
    popover.style.left = `${Math.max(8, Math.min(box.left, innerWidth - 240))}px`;
  }
}

// The item menu remembers the item it opened for and closes if the selection changes under it.
const deleteItem = menu.querySelector('[data-action="delete"]');
// Where the menu shows: under an item's button, at the pointer, or under the item. See showItemMenu.
let menuAnchor = null;
// Placed before it shows, so it never flashes in the wrong spot. A folder gets only the items
// that apply to folders.
menu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  if (!menuAnchor) return event.preventDefault();
  menu.dataset.target = selectedId;
  // Here rather than on close: a quick close and reopen can come as a single toggle event.
  delete deleteItem.dataset.armedFor;
  deleteItem.querySelector('.label').textContent = 'Delete';
  const folder = isFolder(selectedId);
  for (const el of menu.querySelectorAll('[data-for="collection"]')) el.hidden = folder;
  if (!api.windows) {
    for (const action of ['restore-new-window', 'restore-private-window']) {
      menu.querySelector(`[data-action="${action}"]`).hidden = true;
    }
  }
  placePopover(menu, menuAnchor, { align: 'left' });
});
menu.addEventListener('toggle', (event) => {
  if (event.newState === 'closed') {
    // Opened from the keyboard, focus went into the menu; send it back to the tree.
    if (menuAnchor && menu.contains(document.activeElement)) itemOf(selectedId)?.focus();
    menuAnchor = null;
  }
});

// The "Move to" dialog lists the top level and every folder, indented, except the item itself
// and, for a folder, the folders inside it.
function openMoveDialog(id) {
  const folder = folders.find((f) => f.id === id);
  const collectionFolder = collections.find((c) => c.id === id)?.folderId;
  const current = folder ? (folderPath(folders, id).at(-1) ?? '') : (collectionFolder && isFolder(collectionFolder) ? collectionFolder : '');
  const inside = (f) => f.id === id || folderPath(folders, f.id).includes(id);
  const option = (value, text) => Object.assign(document.createElement('option'), { value, textContent: text, selected: value === current });
  $('#move-target').replaceChildren(
    option('', 'Top level'),
    ...flattenFolders(tree)
      .filter(({ folder: f }) => !folder || !inside(f))
      .map(({ folder: f, depth }) => option(f.id, `${'   '.repeat(depth + 1)}${f.name}`)),
  );
  $('#move-title').textContent = `Move “${folder ? folder.name : label(selected())}”`;
  moveDialog.dataset.target = id;
  moveDialog.returnValue = '';
  moveDialog.showModal();
}

moveDialog.addEventListener('close', async () => {
  const id = moveDialog.dataset.target;
  if (moveDialog.returnValue !== 'move' || !id) return;
  const target = $('#move-target').value || null;
  if (isFolder(id)) await placeFolder(id, target);
  else await updateCollection(id, (c) => moveCollection(c, target));
  await loadTree();
  if (selectedId === id) select(id);
  else render();
});

// The Star and Lock items say what they'll do, and a locked collection's Rename, Remove duplicates
// and Delete are disabled.
function updateMenu() {
  const collection = selected();
  const item = (action) => menu.querySelector(`[data-action="${action}"]`);
  item('star').querySelector('.label').textContent = collection?.starred ? 'Unstar' : 'Star';
  const lock = item('lock');
  lock.querySelector('.label').textContent = collection?.locked ? 'Unlock' : 'Lock';
  lock.querySelector('use').setAttribute('href', collection?.locked ? '#i-unlock' : '#i-lock');
  for (const action of ['rename', 'dedupe', 'delete']) {
    item(action).disabled = Boolean(collection?.locked);
  }
}

const menuActions = {
  'restore-here': async (id) => restoreCollection(id, await windowId()),
  'restore-new-window': (id) => restoreCollectionInNewWindow(id),
  'restore-private-window': restoreInPrivateWindow,
  copy: (id) => {
    const collection = collections.find((c) => c.id === id);
    if (collection) return copyCollections([collection]);
  },
  rename: (id) => {
    const input = $(`#collections [data-id="${id}"] .name`);
    input?.focus();
    input?.select();
  },
  move: (id) => openMoveDialog(id),
  star: (id) => {
    const starred = !selected()?.starred;
    return updateCollection(id, (c) => setStarred(c, starred));
  },
  lock: (id) => {
    const locked = !selected()?.locked;
    return updateCollection(id, (c) => setLocked(c, locked));
  },
  dedupe: (id) =>
    applyDestructive(
      ({ collections }) => {
        const collection = collections.find((c) => c.id === id);
        if (!collection) return {};
        const after = dedupeCollection(collection);
        return after === collection ? {} : { changed: [after] };
      },
      {
        done: (before, patch) => `Removed ${plural(removedTabCount(before, patch), 'duplicate')}.`,
        empty: ({ collections }) => (collections.some((c) => c.id === id && !c.locked) ? 'No duplicates found.' : ''),
      },
    ),
  // A deleted item's place in the main pane goes to the folder it was in.
  delete: async (id) => {
    const prevSelected = selectedId;
    const folder = folders.find((f) => f.id === id);
    if (!folder) {
      const collection = collections.find((c) => c.id === id);
      if (!collection || collection.locked) return;
      setSelected(collection.folderId ?? '');
      let deletedCollection = null;
      let snapshot = null;
      await updateTree((before) => {
        const target = before.collections.find((c) => c.id === id);
        if (!target || deleteCollection(target) !== null) return {};
        const patch = { deleted: [id] };
        deletedCollection = target;
        snapshot = captureUndo(before, patch);
        return patch;
      });
      if (!snapshot) {
        setSelected(prevSelected);
        render();
        return;
      }
      showStatus(`Deleted “${label(deletedCollection)}”.`, {
        onUndo: () => restoreSnapshot(snapshot, prevSelected === id ? id : null),
      });
      return;
    }
    const parent = folders.find((f) => f.id === folderPath(folders, id).at(-1));
    setSelected(parent?.id ?? '');
    let deletedFolder = null;
    let moved = false;
    let parentAfter = null;
    let snapshot = null;
    await updateTree((before) => {
      const target = before.folders.find((f) => f.id === id);
      if (!target) return {};
      const patch = deleteFolder(before.folders, before.collections, id);
      deletedFolder = target;
      moved = patch.changed.length + patch.changedFolders.length > 0;
      const parentId = folderPath(before.folders, id).at(-1);
      parentAfter = before.folders.find((f) => f.id === parentId) ?? null;
      snapshot = captureUndo(before, patch);
      return patch;
    });
    if (!snapshot) {
      setSelected(prevSelected);
      render();
      return;
    }
    const message = moved
      ? `Deleted “${deletedFolder.name}”. What was in it moved to ${parentAfter ? `“${parentAfter.name}”` : 'the top level'}.`
      : `Deleted “${deletedFolder.name}”.`;
    showStatus(message, {
      onUndo: () => restoreSnapshot(snapshot, prevSelected === id ? id : null),
    });
  },
};

menu.addEventListener('click', (event) => {
  const item = event.target.closest('[data-action]');
  const action = item?.dataset.action;
  // A click on the icon inside a disabled item can still reach here in some browsers.
  if (!action || item.disabled || menu.dataset.target !== selectedId || !actionable) return;
  // Two clicks instead of confirm(): the first arms the item, and the menu stays open.
  // Armed for one item, so a selection that changes in between never deletes another.
  if (action === 'delete' && deleteItem.dataset.armedFor !== selectedId) {
    deleteItem.dataset.armedFor = selectedId;
    deleteItem.querySelector('.label').textContent = 'Confirm delete';
    return;
  }
  const id = selectedId;
  menu.hidePopover();
  menuActions[action](id);
});

// Their position is fixed at opening, so a resize would leave them in the wrong place.
addEventListener('resize', () => {
  menu.hidePopover();
  moveMenu.hidePopover();
  moveItemMenu.hidePopover();
});

$('#show-all').addEventListener('click', () => open(ALL));

// A save points an open page at its new collection, which may arrive before the storage change.
addEventListener('hashchange', async () => {
  const id = location.hash.slice(1);
  if (id && id !== ALL && !collections.some((c) => c.id === id) && !isFolder(id)) {
    await loadTree();
    if (location.hash.slice(1) !== id) return;
  }
  select(id);
});

onStorageChanged(async (changes) => {
  let needsRender = false;
  if ('settings' in changes) {
    await loadSettings();
    needsRender = true;
  }
  if (isFirefox && FAVICONS_KEY in changes) {
    await loadFavicons();
    needsRender = true;
  }
  if (touchesTree(changes)) await refresh();
  else if (needsRender) render();
});

await Promise.all([loadSettings(), loadTree(), loadFavicons()]);
reveal(selectedId);
render();
await initSyncUi();
document.documentElement.dataset.ready = 'true';
