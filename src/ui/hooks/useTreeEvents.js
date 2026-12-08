import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { isTypeaheadKey, treeKey, typeahead } from '../../lib/sidebar.js';
import { treeItemIn } from '../dom.js';

const TYPEAHEAD_MS = 600;
const itemOf = (event) => event.target.closest('[role="treeitem"]');
const isMenuKey = (event) => event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');

// A click on a tree item: its menu button toggles its menu, an open or closed folder's chevron
// opens or closes it, and anywhere else shows the item, opening a folder.
function click(event, { expanded, folders, menu, openItem, setExpanded, setFocusedId }) {
  const item = itemOf(event);
  if (!item) return;
  const { id } = item.dataset;
  if (event.target.closest('.node-menu')) return menu.toggle(id, event);
  if (event.target.closest('.chevron') && item.hasAttribute('aria-expanded')) {
    setExpanded(id, !expanded.has(id));
    return setFocusedId(id);
  }
  if (folders.some((f) => f.id === id)) setExpanded(id, true);
  openItem(id);
}

// Typing letters moves to the next item whose label starts with them.
function typeTo(event, id, page, typed, tree) {
  clearTimeout(typed.timer);
  typed.text += event.key.toLowerCase();
  typed.timer = setTimeout(() => {
    typed.text = '';
  }, TYPEAHEAD_MS);
  treeItemIn(tree, typeahead(page.rows, id, typed.text))?.focus();
}

// Runs what treeKey decided for tree item `id`.
function act(action, id, { setExpanded, setFocusedId, openItem }, tree) {
  if ('expand' in action) {
    setExpanded(id, action.expand);
    setFocusedId(id);
  } else if (action.choose) {
    openItem(id);
  } else {
    treeItemIn(tree, action.focus)?.focus();
  }
}

// The WAI-ARIA tree keys, typeahead, and Shift+F10 or ContextMenu for the item menu.
function keyDown(event, page, typed, tree) {
  const item = itemOf(event);
  if (!item || event.altKey || event.ctrlKey || event.metaKey) return;
  const { id } = item.dataset;
  if (isMenuKey(event)) {
    event.preventDefault();
    return page.menu.show(id, (node) => node.getBoundingClientRect(), { focusFirst: true });
  }
  const action = treeKey(page.rows, id, event.key);
  if (action) {
    event.preventDefault();
    act(action, id, page, tree);
  } else if (isTypeaheadKey(event.key)) {
    typeTo(event, id, page, typed, tree);
  }
}

function contextMenu(event, menu) {
  const item = itemOf(event);
  if (!item) return;
  event.preventDefault();
  const { clientX: x, clientY: y } = event;
  menu.show(item.dataset.id, () => new DOMRect(x, y, 0, 0), { afterRelease: Boolean(event.buttons & 2) });
}

// The sidebar tree's pointer and keyboard handlers. Focus stays in the tree when the focused item
// goes, and moves to an item that Alt+ArrowUp/Down moved (`pendingFocus`) once it redraws.
export function useTreeEvents(treeRef, pendingFocus, page) {
  const typed = useRef({ text: '', timer: 0 });
  const treeFocused = useRef(false);
  const latest = useRef(null);
  latest.current = page;
  const { tree, selectedId, expanded, query, tabStopId } = page;

  useLayoutEffect(() => {
    const moved = pendingFocus.current?.();
    pendingFocus.current = null;
    const lost = treeFocused.current && document.activeElement === document.body;
    (moved ?? (lost ? treeItemIn(treeRef.current, tabStopId) : null))?.focus();
  }, [pendingFocus, treeRef, tree, selectedId, expanded, query, tabStopId]);

  useEffect(() => {
    const onFocusIn = (event) => {
      treeFocused.current = Boolean(treeRef.current?.contains(event.target));
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [treeRef]);

  return {
    onTreeClick: useCallback((event) => click(event, latest.current), []),
    onTreePointerDown: useCallback((event) => latest.current.menu.pointerDown(event), []),
    onTreeContextMenu: useCallback((event) => contextMenu(event, latest.current.menu), []),
    onTreeKeyDown: useCallback((event) => keyDown(event, latest.current, typed.current, treeRef.current), [treeRef]),
    onTreeFocus: useCallback((event) => {
      const item = itemOf(event);
      if (!item) return;
      treeFocused.current = true;
      latest.current.setFocusedId(item.dataset.id);
    }, []),
  };
}
