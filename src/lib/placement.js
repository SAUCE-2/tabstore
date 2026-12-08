// Where a dragged or keyboard-moved item lands on the TabStore page, and the updateTree patches
// that put it there. Pure functions, no browser APIs. A moving item is { kind: 'tab', tabId,
// collectionId }, { kind: 'outside' } for links dragged in from another page, or
// { kind: 'collection' | 'folder', id }.
import { moveCollection, moveFolder, moveTab, newCollection, reorderCollection } from './collections.js';

export const isTabLike = (item) => item.kind === 'tab' || item.kind === 'outside';

// Each drop zone (data-drop) and where an item lands on it. `at` describes the zone:
// { id, locked, half, topLevel }, with the id of the collection or tree item the zone belongs to,
// whether that collection is locked, 'before' or 'after' for the half under the pointer, and
// whether the dragged item is already at the top level of the sidebar.
const PLACES = {
  tab: (item, at) => isTabLike(item) && !at.locked && at.half,
  tabs: (item, at) => isTabLike(item) && !at.locked && 'into',
  collection: (item, at) => (item.kind === 'collection' ? at.half : isTabLike(item) && !at.locked && 'into'),
  folder: (item, at) => (item.kind === 'collection' || (item.kind === 'folder' && item.id !== at.id)) && 'into',
  new: (item) => isTabLike(item) && 'into',
  sidebar: (item, at) => (isTabLike(item) || !at.topLevel) && 'into',
};

// 'before', 'after' or 'into' for a drop on this zone, or null when the item can't go there.
export const dropPlace = (zone, item, at) => PLACES[zone](item, at) || null;

// The patch that moves a saved tab to just before `beforeId` in collection `toId` (the end for
// null), or into a new collection when toId is null.
export function placeTab(collections, { collectionId, tabId }, toId, beforeId = null) {
  if (toId) return moveTab(collections, collectionId, tabId, toId, beforeId);
  const fresh = newCollection([]);
  return moveTab([...collections, fresh], collectionId, tabId, fresh.id);
}

// The patch that moves collection `id` into folder `folderId` (null for the top level, undefined
// to keep its folder), just before `beforeId` among the collections there or at the end for null.
export function placeCollection(collections, id, beforeId, folderId) {
  const target = collections.find((c) => c.id === id);
  if (!target) return {};
  const moved = moveCollection(target, folderId === undefined ? target.folderId : folderId);
  const siblings = collections.filter((c) => c.id !== id && (c.folderId ?? null) === (moved.folderId ?? null));
  const { changed } = reorderCollection([...siblings, moved], id, beforeId);
  if (changed.length) return { changed };
  return moved === target ? {} : { changed: [moved] };
}

// The patch that moves folder `id` into `parentId` (null for the top level), or nothing when it
// can't go there.
export function placeFolder(folders, id, parentId) {
  const before = folders.find((f) => f.id === id);
  const after = moveFolder(folders, id, parentId);
  return { changedFolders: after === before ? [] : [after] };
}

// Where Alt+ArrowUp (`up`) or Alt+ArrowDown moves item `id` among its siblings: the id it goes
// before, null for the end, or undefined when it is already first or last.
export function reorderBefore(siblings, id, up) {
  const index = siblings.indexOf(id);
  if (up) return index > 0 ? siblings[index - 1] : undefined;
  return index < siblings.length - 1 ? (siblings[index + 2] ?? null) : undefined;
}
