// The sidebar tree on the TabStore page: which items show, which folders are open and where the
// keyboard goes. Pure functions over buildTree's levels, no browser APIs.
import { folderPath } from './collections.js';

// The folder node with this id anywhere in the tree, or null.
export function findNode(id, level) {
  for (const child of level.folders) {
    const found = child.folder.id === id ? child : findNode(id, child);
    if (found) return found;
  }
  return null;
}

// true or false for a folder with something in it, open or closed; undefined for an empty folder,
// which has nothing to open.
export const openState = (node, expanded) =>
  node.folders.length + node.collections.length > 0 ? expanded.has(node.folder.id) : undefined;

// The tree items on screen, top to bottom as the sidebar renders them: folders, then collections,
// with an open folder's contents after it. Each row is { id, label, parentId, open }.
export function visibleRows(level, expanded, labelOf, parentId = null) {
  const rows = [];
  for (const node of level.folders) {
    const { id, name } = node.folder;
    const open = openState(node, expanded);
    rows.push({ id, label: name, parentId, open });
    if (open) rows.push(...visibleRows(node, expanded, labelOf, id));
  }
  for (const c of level.collections) rows.push({ id: c.id, label: labelOf(c), parentId, open: undefined });
  return rows;
}

// The one tree item Tab reaches: the focused one, else the selected one, else the first.
export function tabStop(rows, focusedId, selectedId) {
  const ids = rows.map((row) => row.id);
  return [focusedId, selectedId].find((id) => ids.includes(id)) ?? ids[0] ?? '';
}

// `expanded` with this folder open, or closed; the same set when that changes nothing.
export function setOpen(expanded, id, open) {
  if (open === expanded.has(id)) return expanded;
  const next = new Set(expanded);
  if (open) next.add(id);
  else next.delete(id);
  return next;
}

// `expanded` with the folders above this folder or collection opened, so it shows in the tree;
// the same set when they already are.
export function reveal(expanded, id, collections, folders) {
  const collection = collections.find((c) => c.id === id);
  const folderId = collection ? collection.folderId : id;
  if (!folders.some((f) => f.id === folderId)) return expanded;
  const toOpen = [...folderPath(folders, folderId), ...(collection ? [folderId] : [])];
  return toOpen.every((ancestor) => expanded.has(ancestor)) ? expanded : new Set([...expanded, ...toOpen]);
}

// The WAI-ARIA tree pattern. Each key gives { focus: id } to move to another item, empty when
// there is nowhere to go, { expand: true or false } to open or close this folder, or
// { choose: true } to show this item.
const TREE_KEYS = {
  ArrowDown: (rows, i) => ({ focus: rows[i + 1]?.id }),
  ArrowUp: (rows, i) => ({ focus: rows[i - 1]?.id }),
  Home: (rows) => ({ focus: rows[0].id }),
  End: (rows) => ({ focus: rows.at(-1).id }),
  ArrowRight: (rows, i) => (rows[i].open === false ? { expand: true } : { focus: rows[i].open ? rows[i + 1].id : null }),
  ArrowLeft: (rows, i) => (rows[i].open ? { expand: false } : { focus: rows[i].parentId }),
  Enter: () => ({ choose: true }),
  ' ': () => ({ choose: true }),
};

// What a key pressed on tree item `id` does, or null for a key the tree doesn't use.
export function treeKey(rows, id, key) {
  return Object.hasOwn(TREE_KEYS, key) ? TREE_KEYS[key](rows, rows.findIndex((row) => row.id === id)) : null;
}

// A printable key that jumps to an item by its first letters. "/" is left for the search shortcut.
export const isTypeaheadKey = (key) => key.length === 1 && key.trim() !== '' && key !== '/';

// The item whose label starts with `text`, searching on from item `id` and wrapping round. The
// first letter starts after `id`, so typing it again moves on; more letters keep `id` if it matches.
export function typeahead(rows, id, text) {
  const index = rows.findIndex((row) => row.id === id);
  const start = text.length === 1 ? index + 1 : index;
  return [...rows.slice(start), ...rows.slice(0, start)].find((row) => row.label.toLowerCase().startsWith(text))?.id;
}
