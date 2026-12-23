import { useEffect } from 'react';
import { saveInto } from '../../lib/actions.js';
import { droppedLinks, LINK_DRAG_TYPES, moveCollection } from '../../lib/collections.js';
import { dropPlace, isTabLike, placeCollection, placeFolder, placeTab, reorderBefore } from '../../lib/placement.js';
import { updateCollection, updateTree } from '../../lib/store.js';
import { treeItemIn } from '../dom.js';

export const moveTabTo = (item, toId, beforeId) => updateTree(({ collections }) => placeTab(collections, item, toId, beforeId));
const moveCollectionTo = (id, beforeId, folderId) =>
  updateTree(({ collections }) => placeCollection(collections, id, beforeId, folderId));
export const moveFolderTo = (id, parentId) => updateTree(({ folders }) => placeFolder(folders, id, parentId));

// Elements say what they are with data-drag (what can move) and data-drop (where it can go); a
// tab row is inside its collection's section[data-id], a sidebar node inside its treeitem.
const idOf = (el) => el?.dataset.id ?? null;
const nextId = (el) => idOf(el.closest('li').nextElementSibling);
const treeItemId = (el) => el.closest('[role="treeitem"]').dataset.id;
const ownerId = (el) => idOf(el.closest('section[data-id], [role="treeitem"]'));
const beforeOf = (el, place) => (place === 'before' ? idOf(el.closest('li')) : nextId(el));
const halfOf = (el, event) => {
  const { top, height } = el.getBoundingClientRect();
  return event.clientY < top + height / 2 ? 'before' : 'after';
};

const dragSourceOf = (el) =>
  el.closest?.('[data-drag]') ?? (el.matches?.('[role="treeitem"]') ? el.querySelector(':scope > .node[data-drag]') : null);

function itemOf(source) {
  const { drag: kind, id } = source.dataset;
  return kind === 'tab' ? { kind, tabId: id, collectionId: ownerId(source) } : { kind, id: treeItemId(source) };
}

function outsideItem(event) {
  const types = event.dataTransfer?.types ?? [];
  return LINK_DRAG_TYPES.some((type) => types.includes(type)) ? { kind: 'outside' } : null;
}

const outsideEffect = (allowed) => (/copy|all|uninitialized/i.test(allowed) ? 'copy' : 'link');

// A saved tab moves to collection `toId` (a new one for null); links from outside are saved there.
async function placeTabOrLinks(page, item, toId, beforeId = null) {
  if (item.kind !== 'outside') return moveTabTo(item, toId, beforeId);
  const saved = item.links.length ? await saveInto(item.links, toId, beforeId) : [];
  if (!saved.length) {
    page.showStatus(
      'Nothing saved: the drop had only TabStore pages, never-saved sites, blank pages or pages the browser won’t reopen, or the collection is locked.',
    );
  }
}

// What a drop does on each data-drop zone.
const DROPS = {
  tab: (page, item, el, place) => placeTabOrLinks(page, item, ownerId(el), beforeOf(el, place)),
  tabs: (page, item, el) => placeTabOrLinks(page, item, el.dataset.id),
  collection: (page, item, el, place) =>
    item.kind === 'collection'
      ? moveCollectionTo(item.id, beforeOf(el, place), page.collection(treeItemId(el))?.folderId ?? null)
      : placeTabOrLinks(page, item, treeItemId(el)),
  folder: (page, item, el) =>
    item.kind === 'collection'
      ? updateCollection(item.id, (c) => moveCollection(c, treeItemId(el)))
      : moveFolderTo(item.id, treeItemId(el)),
  new: (page, item) => placeTabOrLinks(page, item, null),
  sidebar: (page, item) => {
    if (isTabLike(item)) return placeTabOrLinks(page, item, null);
    return item.kind === 'folder' ? moveFolderTo(item.id, null) : moveCollectionTo(item.id, null, null);
  },
};

function targetOf(event, item, page) {
  const el = item && event.target.closest?.('[data-drop]');
  if (!el) return null;
  const id = ownerId(el);
  const place = dropPlace(el.dataset.drop, item, {
    id,
    locked: Boolean(page.collection(id)?.locked),
    half: halfOf(el, event),
    topLevel: !treeItemIn(page.tree(), item.id)?.parentElement.closest('[role="treeitem"]'),
  });
  return place && { el, place };
}

function mark(drag, el, place) {
  if (drag.marked && drag.marked !== el) delete drag.marked.dataset.dropPlace;
  drag.marked = el;
  if (el) el.dataset.dropPlace = place;
}

function endDrag(drag) {
  drag.item = null;
  mark(drag, null);
  delete document.body.dataset.dragging;
}

function startDrag(drag, event) {
  const source = dragSourceOf(event.target);
  if (!source) return;
  drag.item = itemOf(source);
  const url = source.querySelector('.open')?.href;
  event.dataTransfer.setData('text/plain', url ?? source.textContent);
  if (url) event.dataTransfer.setData('text/uri-list', url);
  event.dataTransfer.effectAllowed = 'move';
  document.body.dataset.dragging = drag.item.kind;
}

function dragOver(drag, event, page) {
  const item = drag.item ?? outsideItem(event);
  if (item?.kind === 'outside') document.body.dataset.dragging = 'outside';
  const target = targetOf(event, item, page);
  mark(drag, target?.el, target?.place);
  if (!target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = item.kind === 'outside' ? outsideEffect(event.dataTransfer.effectAllowed) : 'move';
}

function drop(drag, event, page) {
  let item = drag.item ?? outsideItem(event);
  if (!item) return;
  const target = targetOf(event, item, page);
  event.preventDefault();
  if (item.kind === 'outside') item = { ...item, links: droppedLinks((type) => event.dataTransfer.getData(type)) };
  if (target) DROPS[target.el.dataset.drop](page, item, target.el, target.place);
  endDrag(drag);
}

// Native drag and drop on the whole page: saved tabs, sidebar collections and folders, and links
// dragged in from other pages. The dragged element and its drop target are marked with
// body[data-dragging] and [data-drop-place] for the styles.
export function useDragAndDrop(treeRef, stateRef, showStatus) {
  useEffect(() => {
    const drag = { item: null, marked: null };
    const page = {
      showStatus,
      collection: (id) => stateRef.current.collections.find((c) => c.id === id),
      tree: () => treeRef.current,
    };
    const listeners = {
      dragstart: (event) => startDrag(drag, event),
      dragover: (event) => dragOver(drag, event, page),
      drop: (event) => drop(drag, event, page),
      dragleave: (event) => {
        if (!drag.item && !event.relatedTarget) endDrag(drag);
      },
      dragend: () => endDrag(drag),
    };
    for (const [type, listener] of Object.entries(listeners)) document.addEventListener(type, listener);
    return () => {
      for (const [type, listener] of Object.entries(listeners)) document.removeEventListener(type, listener);
      endDrag(drag);
    };
  }, [showStatus, stateRef, treeRef]);
}

// The saved tab (from its link) or sidebar collection that Alt+ArrowUp/Down moves, or null.
function reorderable(event, collections) {
  const source = dragSourceOf(event.target);
  if (!source || !event.target.matches('.open, [role="treeitem"]')) return null;
  const item = itemOf(source);
  if (item.kind === 'folder') return null;
  return item.kind === 'tab' && collections.find((c) => c.id === item.collectionId)?.locked ? null : item;
}

function reorder(event, collections, pendingFocus) {
  const up = event.key === 'ArrowUp';
  if (!event.altKey || (!up && event.key !== 'ArrowDown')) return;
  const item = reorderable(event, collections);
  if (!item) return;
  event.preventDefault();
  const li = event.target.closest('li');
  const siblings = [...li.parentElement.children].filter((el) => !el.classList.contains('is-folder')).map(idOf);
  const beforeId = reorderBefore(siblings, li.dataset.id, up);
  if (beforeId === undefined) return;
  const focus =
    item.kind === 'tab'
      ? () => document.querySelector(`.collection[data-id="${CSS.escape(item.collectionId)}"] li[data-id="${CSS.escape(item.tabId)}"] .open`)
      : () => treeItemIn(document, item.id);
  pendingFocus.current = focus;
  const moved = item.kind === 'tab' ? moveTabTo(item, item.collectionId, beforeId) : moveCollectionTo(item.id, beforeId);
  // A move that changed nothing never redraws, so its focus must not wait for a later redraw.
  moved.finally(() =>
    setTimeout(() => {
      if (pendingFocus.current === focus) pendingFocus.current = null;
    }),
  );
}

// Alt+ArrowUp and Alt+ArrowDown move the focused saved tab or sidebar collection one place.
// `pendingFocus` gets a function finding the moved item, to focus once the page redraws.
export function useReorderKeys(stateRef, pendingFocus) {
  useEffect(() => {
    const onKeyDown = (event) => reorder(event, stateRef.current.collections, pendingFocus);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stateRef, pendingFocus]);
}
