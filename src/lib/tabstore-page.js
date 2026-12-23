// What the TabStore page shows for the selected item and the search, and the words it uses.
// Pure functions over the collections, folders and buildTree's tree, no browser APIs.
import {
  deleteCollection,
  deleteFolder,
  flattenFolders,
  folderPath,
  pickTabs,
  searchCollections,
  treeCollections,
} from './collections.js';
import { findNode } from './sidebar.js';
import { removedTabCount } from './undo.js';

// The selected id that shows every collection, as in tabstore.html#all.
export const ALL = 'all';

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const savedAt = (collection) => dateFormat.format(collection.createdAt);
export const formatLabel = (collection) => collection.name || savedAt(collection);

// Whether `id` is ALL or a saved collection or folder.
export const isKnown = (id, collections, folders) => id === ALL || [...collections, ...folders].some((item) => item.id === id);

// The item to show: the selected one while it exists, else the first collection, else the first
// folder, else nothing ('').
export function shownId(selectedId, collections, folders, tree) {
  return isKnown(selectedId, collections, folders) ? selectedId : (collections[0]?.id ?? tree.folders[0]?.folder.id ?? '');
}

// What the main pane says when it lists nothing: 'failed' when the saved tabs couldn't be read, 'empty'
// only once they were read and there are none, or '' while they load or there is something to list.
export function blankState({ initialised, failed, hasContent }) {
  if (initialised && hasContent) return '';
  if (failed) return 'failed';
  return initialised ? 'empty' : '';
}

const whole = (collection) => ({ collection, tabs: collection.tabs });

// The collections in the main pane, each { collection, tabs } with the tabs to show: the search
// results while there is a search, else every collection, a folder's own collections or one.
function shownCollections(collections, folders, tree, id, query, folderNode) {
  if (query) return searchCollections(collections, folders, query);
  if (id === ALL) return treeCollections(tree).map(whole);
  return (folderNode ? folderNode.collections : collections.filter((c) => c.id === id)).map(whole);
}

// The page for item `id` and the search text. `folderNode` is the open folder's tree node, shown
// above its collections unless there is a search; `actionable` is whether the item menu applies,
// so a search that hides the open collection or folder hides its menu.
export function pageView(collections, folders, tree, id, query) {
  query = query.trim();
  const folderNode = findNode(id, tree);
  const shown = shownCollections(collections, folders, tree, id, query, folderNode);
  return {
    query,
    folderNode,
    selectedItem: folderNode ? folderNode.folder : collections.find((c) => c.id === id),
    shown,
    actionable: id !== ALL && (folderNode ? !query : shown.some(({ collection }) => collection.id === id)),
  };
}

// Picked tabs are { selected: Set of tab keys, anchor }, as clickSelection makes them, and arrive
// here grouped by collection, as pickTabs groups them.

// How many picked tabs an action can change: those in unlocked collections.
export const editableCount = (groups) => groups.reduce((n, c) => (c.locked ? n : n + c.tabs.length), 0);

export const samePicked = (a, b) => a.selected.size === b.selected.size && [...a.selected].every((id) => b.selected.has(id));

export const deletedTabsMessage = (before, patch) => `Deleted ${plural(removedTabCount(before, patch), 'tab')}.`;

// Whether every one of the picked tabs (at least one) is already in this collection, so moving
// them there would change nothing.
export const holdsAll = (collection, picked) => picked.size > 0 && picked.size === pickTabs([collection], picked).flatMap((c) => c.tabs).length;

// What moving the picked tabs to collection `targetId` (null for a new one) says it did, or '' when
// that collection is gone.
export function movedMessage(collections, picked, targetId) {
  const target = collections.find((c) => c.id === targetId);
  if (targetId && !target) return '';
  const moved = editableCount(pickTabs(collections.filter((c) => c !== target), picked));
  return `Moved ${plural(moved, 'tab')} to ${target ? formatLabel(target) : 'a new collection'}.`;
}

// What a click on a saved tab's row does, by the part it landed on: 'move' or 'remove' for the
// row's buttons (null: they handle their own clicks), 'pick' for its checkbox, 'open' for its link,
// '' elsewhere. 'open' opens the tab; { range, toggle } picks it, as clickSelection takes them.
// Clicking the row outside its link or buttons toggles it, just as clicking its checkbox does.
export function rowClick(part, { ctrlKey, metaKey, shiftKey }) {
  if (part === 'move' || part === 'remove') return null;
  const toggle = ctrlKey || metaKey;
  if (part === 'open' && !toggle && !shiftKey) return 'open';
  return { range: shiftKey, toggle: toggle || part !== 'open' };
}

// 'clear' for Escape and 'all' for Ctrl+A or Cmd+A, which act on the picked tabs; null otherwise.
export function pickingKey({ key, ctrlKey, metaKey, altKey, shiftKey }) {
  if (key === 'Escape') return 'clear';
  return key.toLowerCase() === 'a' && (ctrlKey || metaKey) && !altKey && !shiftKey ? 'all' : null;
}

// The folder that holds this folder or collection, or null at the top level or when it is gone.
export function parentFolderId(id, collections, folders) {
  const parentId = folders.some((f) => f.id === id) ? folderPath(folders, id).at(-1) : collections.find((c) => c.id === id)?.folderId;
  return folders.some((f) => f.id === parentId) ? parentId : null;
}

// Where "New folder" puts it: inside the open folder, or beside the open collection.
export const newFolderParentId = (id, collections, folders) =>
  folders.some((f) => f.id === id) ? id : parentFolderId(id, collections, folders);

// The updateTree patch that deletes a folder, moving what was in it up a level, or an unlocked
// collection. Empty for a locked or missing collection.
export function deletePatch({ collections, folders }, id) {
  if (folders.some((f) => f.id === id)) return deleteFolder(folders, collections, id);
  const collection = collections.find((c) => c.id === id);
  return collection && deleteCollection(collection) === null ? { deleted: [id] } : {};
}

// Whether an updateTree patch deletes this collection or folder.
export const deletesItem = (patch, id) => Boolean(patch.deleted?.includes(id) || patch.deletedFolders?.includes(id));

// What deletePatch did to the tree it was given, in words.
export function deletedMessage(before, patch, id) {
  const folder = before.folders.find((f) => f.id === id);
  if (!folder) return `Deleted “${formatLabel(before.collections.find((c) => c.id === id))}”.`;
  if (!patch.changed.length && !patch.changedFolders.length) return `Deleted “${folder.name}”.`;
  const parent = before.folders.find((f) => f.id === parentFolderId(id, before.collections, before.folders));
  return `Deleted “${folder.name}”. What was in it moved to ${parent ? `“${parent.name}”` : 'the top level'}.`;
}

// The "Move to" dialogue for a folder or collection, { title, current, options }: the top level and
// every folder, indented by depth, except a folder itself and the folders inside it.
export function moveChoices(id, collections, folders, tree) {
  const folder = folders.find((f) => f.id === id);
  const inside = (f) => f.id === id || folderPath(folders, f.id).includes(id);
  const options = flattenFolders(tree)
    .filter(({ folder }) => !inside(folder))
    .map(({ folder, depth }) => ({ value: folder.id, text: `${'\u00a0\u00a0\u00a0'.repeat(depth + 1)}${folder.name}` }));
  return {
    title: folder ? folder.name : formatLabel(collections.find((c) => c.id === id)),
    current: parentFolderId(id, collections, folders) || '',
    options: [{ value: '', text: 'Top level' }, ...options],
  };
}

// What a click in the item menu, opened for item `menuFor`, does: '' unless it is on an enabled
// action while the menu applies to the selected item, 'arm' for the first click on Delete, else
// 'run'. `button` is the clicked [data-action] button's { action, disabled, armedFor }.
export function menuClick(button, menuFor, { selectedId, actionable }) {
  if (!button?.action || button.disabled || menuFor !== selectedId || !actionable) return '';
  return button.action === 'delete' && button.armedFor !== selectedId ? 'arm' : 'run';
}

// What restoring in a private window (`where`, such as "an incognito window") says once it has
// opened `opened` tabs; '' when it opened no window.
export function privateWindowStatus(opened, where) {
  if (opened === null) return '';
  return opened ? `Opened ${plural(opened, 'tab')} in ${where}.` : `None of these tabs can open in ${where}.`;
}
