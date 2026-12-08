import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { buildTree } from '../../lib/collections.js';
import { reveal, setOpen, tabStop, visibleRows } from '../../lib/sidebar.js';
import { formatLabel, isKnown, shownId } from '../../lib/tabstore-page.js';
import { useTabStoreData } from './useTabStoreData.js';

const EXPANDED_KEY = 'tabstore-expanded';
const hashId = () => location.hash.slice(1);

function loadExpanded() {
  try {
    return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY)) ?? []);
  } catch {
    return new Set();
  }
}

function saveExpanded(set) {
  try {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...set]));
  } catch {
    // Not remembered, which only costs re-opening folders after a reload.
  }
}

// Follows a changed address bar hash, reading storage first for an item this page hasn't seen yet,
// such as a collection saved from another window.
async function followHash({ collections, folders }, loadTree, select) {
  const id = hashId();
  if (!id || isKnown(id, collections, folders)) return select(id);
  const next = await loadTree();
  if (hashId() === id) select(id, next);
}

// The saved tree (useTabStoreData) and the item it shows: the selected collection or folder, kept
// in the address bar's hash, the open folders, kept in localStorage, and the focused tree item.
// The selection falls back to the first item when its item goes.
export function useSelectedItem() {
  const [selectedId, setSelectedId] = useState(hashId);
  const [expanded, setExpandedSet] = useState(loadExpanded);
  const [focusedId, setFocusedId] = useState('');

  const setSelected = useCallback((id) => {
    setSelectedId(id);
    history.replaceState(null, '', id ? `#${id}` : location.pathname);
  }, []);

  const show = useCallback(
    (id, { collections, folders }) => {
      setSelected(id);
      setExpandedSet((prev) => reveal(prev, id, collections, folders));
    },
    [setSelected],
  );

  const data = useTabStoreData(
    useCallback((saved) => show(shownId(hashId(), saved.collections, saved.folders, buildTree(saved.folders, saved.collections)), saved), [show]),
  );
  const { initialised, collections, folders, setSaved, loadTree } = data;
  const tree = useMemo(() => buildTree(folders, collections), [folders, collections]);
  const shown = initialised ? shownId(selectedId, collections, folders, tree) : selectedId;
  const rows = useMemo(() => visibleRows(tree, expanded, formatLabel), [tree, expanded]);

  useEffect(() => saveExpanded(expanded), [expanded]);

  useLayoutEffect(() => {
    if (selectedId !== shown) show(shown, { collections, folders });
  }, [selectedId, shown, show, collections, folders]);

  // Selects an item, with the tree just read when the item may be new: that tree has to render
  // with the selection, or the selection falls back for want of the item.
  const select = useCallback(
    (id, fresh) => {
      if (fresh) setSaved(fresh);
      show(id, fresh ?? { collections, folders });
      setFocusedId(id);
    },
    [collections, folders, setSaved, show],
  );

  useEffect(() => {
    const onHashChange = () => followHash({ collections, folders }, loadTree, select);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [collections, folders, loadTree, select]);

  const setExpanded = useCallback((id, open) => setExpandedSet((prev) => setOpen(prev, id, open)), []);

  return {
    ...data,
    tree,
    selectedId: shown,
    setSelected,
    select,
    expanded,
    setExpanded,
    focusedId,
    setFocusedId,
    rows,
    tabStopId: tabStop(rows, focusedId, shown),
  };
}
