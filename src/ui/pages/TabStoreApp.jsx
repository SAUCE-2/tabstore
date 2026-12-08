import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@cloudflare/kumo/components/button';
import { Empty } from '@cloudflare/kumo/components/empty';
import { Input } from '@cloudflare/kumo/components/input';
import { Text } from '@cloudflare/kumo/components/text';
import {
  ArrowBendUpRight,
  ArrowSquareOut,
  CaretDown,
  Copy,
  MagnifyingGlass,
  SlidersHorizontal,
  Trash,
  Tray,
  X,
} from '@phosphor-icons/react';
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
} from '../../lib/actions.js';
import {
  buildTree,
  clickSelection,
  dedupeCollection,
  deleteCollection,
  deleteFolder,
  deleteTabs,
  droppedLinks,
  flattenFolders,
  folderPath,
  formatCopy,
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
} from '../../lib/collections.js';
import { emptyFaviconCache, faviconSrc } from '../../lib/favicons.js';
import { shouldFocusSearch } from '../../lib/shortcuts.js';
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
} from '../../lib/store.js';
import { applyUndo, captureUndo, removedTabCount } from '../../lib/undo.js';
import { CollectionCard } from '../components/CollectionCard.jsx';
import { FolderCard } from '../components/FolderCard.jsx';
import { BulkMoveMenu, ItemMenu, MoveItemMenu } from '../components/ItemMenu.jsx';
import { MoveDialog } from '../components/MoveDialog.jsx';
import { SidebarTree } from '../components/SidebarTree.jsx';
import { StatusToast } from '../components/StatusToast.jsx';
import { SyncUi } from '../components/SyncUi.jsx';

const ALL = 'all';
const STATUS_MS = 4000;
const UNDO_STATUS_MS = 9000;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const formatLabel = (collection) => collection.name || dateFormat.format(collection.createdAt);
const extensionUrl = api.runtime.getURL('');
const [aPrivateWindow, privateWindow] = isFirefox
  ? ['a private window', 'private window']
  : ['an incognito window', 'incognito window'];

function loadExpanded() {
  try {
    return new Set(JSON.parse(localStorage.getItem('tabstore-expanded')) ?? []);
  } catch {
    return new Set();
  }
}

function saveExpanded(set) {
  try {
    localStorage.setItem('tabstore-expanded', JSON.stringify([...set]));
  } catch {
    // Not remembered, which only costs re-opening folders after a reload.
  }
}

function revealInSet(prev, id, collections, folders) {
  const collection = collections.find((c) => c.id === id);
  const folderId = collection ? collection.folderId : id;
  if (!folderId || !folders.some((f) => f.id === folderId)) return prev;
  const toOpen = [...folderPath(folders, folderId), ...(collection ? [folderId] : [])];
  if (toOpen.every((ancestor) => prev.has(ancestor))) return prev;
  const next = new Set(prev);
  for (const ancestor of toOpen) next.add(ancestor);
  saveExpanded(next);
  return next;
}

function findNode(id, level) {
  if (!id) return level;
  for (const child of level.folders) {
    const found = child.folder.id === id ? child : findNode(id, child);
    if (found) return found;
  }
  return null;
}

function visibleTreeIds(level, expanded) {
  const ids = [];
  for (const node of level.folders) {
    ids.push(node.folder.id);
    if (node.folders.length + node.collections.length > 0 && expanded.has(node.folder.id)) {
      ids.push(...visibleTreeIds(node, expanded));
    }
  }
  for (const c of level.collections) ids.push(c.id);
  return ids;
}

function placePopover(popover, button, { align = 'right' } = {}) {
  const box = button.getBoundingClientRect();
  const below = window.innerHeight - box.bottom > 200 || box.top < window.innerHeight - box.bottom;
  popover.style.top = below ? `${box.bottom + 4}px` : 'auto';
  popover.style.bottom = below ? 'auto' : `${window.innerHeight - box.top + 4}px`;
  popover.style.maxHeight = `${(below ? window.innerHeight - box.bottom : box.top) - 12}px`;
  if (align === 'right' && box.right >= Math.min(window.innerWidth - 8, 240)) {
    popover.style.left = '';
    popover.style.right = `${Math.max(8, window.innerWidth - box.right)}px`;
  } else {
    popover.style.right = '';
    popover.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - 240))}px`;
  }
}

function hidePopoverSafe(el) {
  if (el?.matches?.(':popover-open')) el.hidePopover();
}

const sectionId = (el) => el.closest('section[data-id]').dataset.id;
const idOf = (li) => li?.dataset.id ?? null;
const nextId = (el) => idOf(el.closest('li').nextElementSibling);
const treeItemId = (el) => el.closest('[role="treeitem"]').dataset.id;
const halfOf = (el, event) => {
  const { top, height } = el.getBoundingClientRect();
  return event.clientY < top + height / 2 ? 'before' : 'after';
};
const isTabLike = (item) => item.kind === 'tab' || item.kind === 'outside';

function dragItemOf(el) {
  const source =
    el.closest?.('[data-drag]') ??
    (el.matches?.('[role="treeitem"]') ? el.querySelector(':scope > .node[data-drag]') : null);
  if (!source) return null;
  const { drag: kind } = source.dataset;
  if (kind === 'tab') return { kind, tabId: source.dataset.id, collectionId: sectionId(source) };
  return { kind, id: source.closest('[role="treeitem"]').dataset.id };
}

function outsideItem(event) {
  const types = event.dataTransfer?.types ?? [];
  return LINK_DRAG_TYPES.some((type) => types.includes(type)) ? { kind: 'outside' } : null;
}

const outsideEffect = (allowed) => (/copy|all|uninitialized/i.test(allowed) ? 'copy' : 'link');
const readOutside = (item, dataTransfer) => ({
  ...item,
  links: droppedLinks((type) => dataTransfer.getData(type)),
});

export function TabStoreApp() {
  const [initialSearch] = useState(() => {
    const params = new URLSearchParams(location.search);
    if (params.has('search')) {
      const value = params.get('search') ?? '';
      history.replaceState(null, '', location.pathname + location.hash);
      return value;
    }
    return '';
  });

  const [initialised, setInitialised] = useState(false);
  const [collections, setCollections] = useState([]);
  const [folders, setFolders] = useState([]);
  const [favicons, setFavicons] = useState(() => emptyFaviconCache());
  const [urlDisplay, setUrlDisplay] = useState('full');
  const [query, setQuery] = useState(initialSearch);
  const [selectedId, setSelectedIdState] = useState(() => location.hash.slice(1));
  const [focusedId, setFocusedId] = useState('');
  const [expanded, setExpandedState] = useState(loadExpanded);
  const [picked, setPicked] = useState(() => ({ selected: new Set(), anchor: null }));
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [armedFor, setArmedFor] = useState(null);
  const [movingSourceId, setMovingSourceId] = useState(null);
  const [moveDialogState, setMoveDialogState] = useState(null);
  const [status, setStatus] = useState(null);

  const searchRef = useRef(null);
  const treeRef = useRef(null);
  const itemMenuRef = useRef(null);
  const moveMenuRef = useRef(null);
  const moveItemMenuRef = useRef(null);
  const moveSelectedRef = useRef(null);
  const moveDialogRef = useRef(null);
  const moveTargetRef = useRef(null);

  const menuAnchorRef = useRef(null);
  const menuWasOpenForRef = useRef(null);
  const movingRef = useRef(null);
  const moveButtonRef = useRef(null);
  const pendingFocusRef = useRef(null);
  const typeaheadRef = useRef({ text: '', timer: 0 });
  const statusTimerRef = useRef(0);
  const statusDurationRef = useRef(0);
  const pendingUndoRef = useRef(null);
  const readyMarkedRef = useRef(false);
  const mountedRef = useRef(true);
  const treeSeqRef = useRef(0);
  const moveDialogOpenIdRef = useRef(0);
  const treeFocusedRef = useRef(false);

  const tree = useMemo(() => buildTree(folders, collections), [folders, collections]);
  const showAll = selectedId === ALL;
  const rawSelected = useMemo(
    () => collections.find((c) => c.id === selectedId) ?? folders.find((f) => f.id === selectedId),
    [collections, folders, selectedId],
  );
  const fallbackId = collections[0]?.id ?? tree.folders[0]?.folder.id ?? '';
  const effectiveSelectedId = !initialised || showAll || rawSelected ? selectedId : fallbackId;
  const selectedItem = useMemo(
    () =>
      collections.find((c) => c.id === effectiveSelectedId) ??
      folders.find((f) => f.id === effectiveSelectedId),
    [collections, folders, effectiveSelectedId],
  );
  const isFolderSelected = useMemo(
    () => folders.some((f) => f.id === effectiveSelectedId),
    [folders, effectiveSelectedId],
  );
  const folderNode = useMemo(
    () => (isFolderSelected ? findNode(effectiveSelectedId, tree) : null),
    [isFolderSelected, effectiveSelectedId, tree],
  );

  const trimmedQuery = query.trim();
  const shown = useMemo(() => {
    const whole = (collection) => ({ collection, tabs: collection.tabs });
    if (trimmedQuery) return searchCollections(collections, folders, trimmedQuery);
    if (showAll) return treeCollections(tree).map(whole);
    if (folderNode) return folderNode.collections.map(whole);
    return collections.filter((c) => c.id === effectiveSelectedId).map(whole);
  }, [trimmedQuery, showAll, folderNode, collections, folders, tree, effectiveSelectedId]);

  const shownTabIds = useMemo(
    () => shown.flatMap(({ tabs }) => tabs.map((t) => t.id)),
    [shown],
  );
  const effectivePicked = useMemo(
    () => limitSelection(picked, shownTabIds),
    [picked, shownTabIds],
  );
  const pickedCount = effectivePicked.selected.size;
  const pickedGroups = useMemo(
    () => pickTabs(collections, effectivePicked.selected),
    [collections, effectivePicked.selected],
  );
  const editableCount = useMemo(
    () => pickedGroups.filter((c) => !c.locked).reduce((n, c) => n + c.tabs.length, 0),
    [pickedGroups],
  );
  const effectiveDeleteArmed = deleteArmed && editableCount > 0;
  const actionable = showAll
    ? false
    : folderNode
      ? !trimmedQuery
      : shown.some(({ collection }) => collection.id === effectiveSelectedId);

  const visibleIds = useMemo(() => visibleTreeIds(tree, expanded), [tree, expanded]);
  const tabStopId = visibleIds.includes(focusedId)
    ? focusedId
    : visibleIds.includes(effectiveSelectedId)
      ? effectiveSelectedId
      : (visibleIds[0] ?? '');

  const stateRef = useRef(null);
  stateRef.current = {
    collections,
    folders,
    tree,
    selectedId: effectiveSelectedId,
    selectedItem,
    isFolderSelected,
    actionable,
    expanded,
    shownTabIds,
    effectivePicked,
    pickedGroups,
    editableCount,
    deleteArmed: effectiveDeleteArmed,
    tabStopId,
  };

  // Status toast lifecycle
  const clearStatus = useCallback(() => {
    clearTimeout(statusTimerRef.current);
    statusTimerRef.current = 0;
    statusDurationRef.current = 0;
    pendingUndoRef.current = null;
    setStatus(null);
  }, []);

  const scheduleStatusClear = useCallback(
    (ms) => {
      clearTimeout(statusTimerRef.current);
      statusTimerRef.current = setTimeout(clearStatus, ms);
    },
    [clearStatus],
  );

  const showStatus = useCallback(
    (text, options = {}) => {
      const { ms = options.onUndo ? UNDO_STATUS_MS : STATUS_MS, onUndo = null } =
        typeof options === 'number' ? { ms: options } : options;
      clearTimeout(statusTimerRef.current);
      statusDurationRef.current = ms;
      pendingUndoRef.current = onUndo;
      setStatus({ text, onUndo });
      scheduleStatusClear(ms);
    },
    [scheduleStatusClear],
  );

  const handleStatusPause = useCallback(() => {
    clearTimeout(statusTimerRef.current);
  }, []);

  const handleStatusResume = useCallback(() => {
    if (pendingUndoRef.current && statusDurationRef.current > 0) {
      scheduleStatusClear(statusDurationRef.current);
    }
  }, [scheduleStatusClear]);

  const handleStatusUndoClick = useCallback(async () => {
    const undo = pendingUndoRef.current;
    clearStatus();
    if (undo) await undo();
  }, [clearStatus]);

  const setSelected = useCallback((id) => {
    setSelectedIdState(id);
    history.replaceState(null, '', id ? `#${id}` : location.pathname);
  }, []);

  const setExpanded = useCallback((id, open) => {
    setExpandedState((prev) => {
      const has = prev.has(id);
      if (open === has) return prev;
      const next = new Set(prev);
      if (open) next.add(id);
      else next.delete(id);
      saveExpanded(next);
      return next;
    });
  }, []);

  const reveal = useCallback((id, cols, flds) => {
    setExpandedState((prev) => revealInSet(prev, id, cols, flds));
  }, []);

  const select = useCallback(
    (id, cols, flds) => {
      const cur = stateRef.current;
      const nextCols = cols ?? cur.collections;
      const nextFlds = flds ?? cur.folders;
      setSelected(id);
      reveal(id, nextCols, nextFlds);
      setFocusedId(id);
    },
    [reveal, setSelected],
  );

  const openItem = useCallback(
    (id) => {
      if (searchRef.current) searchRef.current.value = '';
      setQuery('');
      select(id);
    },
    [select],
  );

  const pick = useCallback((next) => {
    setPicked((prev) => {
      const same =
        next.selected.size === prev.selected.size &&
        [...next.selected].every((id) => prev.selected.has(id));
      if (!same) setDeleteArmed(false);
      return next;
    });
  }, []);

  const clearPicked = useCallback(() => {
    pick({ selected: new Set(), anchor: null });
  }, [pick]);

  const loadSettings = useCallback(async () => {
    const settings = await getSettings();
    if (mountedRef.current) setUrlDisplay(settings.urlDisplay);
  }, []);

  const loadFavicons = useCallback(async () => {
    const data = isFirefox ? await getFavicons() : emptyFaviconCache();
    if (mountedRef.current) setFavicons(data);
  }, []);

  const loadTree = useCallback(async () => {
    const seq = ++treeSeqRef.current;
    const data = await getTree();
    const nextCollections = starredFirst(data.collections);
    const nextFolders = data.folders;
    if (mountedRef.current && seq === treeSeqRef.current) {
      setCollections(nextCollections);
      setFolders(nextFolders);
    }
    return { collections: nextCollections, folders: nextFolders };
  }, []);

  // Sync body[data-url-display]
  useEffect(() => {
    document.body.dataset.urlDisplay = urlDisplay;
  }, [urlDisplay]);

  // Initial load + storage subscription
  useEffect(() => {
    mountedRef.current = true;
    const typeahead = typeaheadRef.current;
    const initSeq = ++treeSeqRef.current;

    Promise.all([
      getSettings(),
      getTree(),
      isFirefox ? getFavicons() : Promise.resolve(emptyFaviconCache()),
    ])
      .then(([settings, treeData, favData]) => {
        if (!mountedRef.current) return;
        const nextCollections = starredFirst(treeData.collections);
        const nextFolders = treeData.folders;
        const nextTree = buildTree(nextFolders, nextCollections);
        const initialHash = location.hash.slice(1);
        let nextSelected = initialHash;
        if (
          nextSelected !== ALL &&
          !nextCollections.some((c) => c.id === nextSelected) &&
          !nextFolders.some((f) => f.id === nextSelected)
        ) {
          nextSelected = nextCollections[0]?.id ?? nextTree.folders[0]?.folder.id ?? '';
          history.replaceState(null, '', nextSelected ? `#${nextSelected}` : location.pathname);
        }

        document.body.dataset.urlDisplay = settings.urlDisplay;
        setUrlDisplay(settings.urlDisplay);
        if (initSeq === treeSeqRef.current) {
          setCollections(nextCollections);
          setFolders(nextFolders);
        }
        setFavicons(favData);
        setSelectedIdState(nextSelected);
        setExpandedState((prev) => revealInSet(prev, nextSelected, nextCollections, nextFolders));
        setInitialised(true);
      })
      .catch(() => {
        if (mountedRef.current) setInitialised(true);
      });

    const unsubscribe = onStorageChanged(async (changes) => {
      if (!mountedRef.current) return;
      try {
        if ('settings' in changes) await loadSettings();
        if (isFirefox && FAVICONS_KEY in changes) await loadFavicons();
        if (touchesTree(changes)) await loadTree();
      } catch {
        // Ignore transient storage failures on teardown.
      }
    });

    return () => {
      mountedRef.current = false;
      unsubscribe();
      clearTimeout(statusTimerRef.current);
      clearTimeout(typeahead.timer);
    };
  }, [loadFavicons, loadSettings, loadTree]);

  // Mark document ready ONLY after initial data is loaded and React has committed initial DOM.
  useEffect(() => {
    if (initialised && !readyMarkedRef.current) {
      readyMarkedRef.current = true;
      document.documentElement.dataset.ready = 'true';
    }
  }, [initialised]);

  // Keep selectedId fallback synced when the selected item disappears.
  useLayoutEffect(() => {
    if (!initialised) return;
    if (!showAll && !rawSelected && selectedId !== fallbackId) {
      setSelected(fallbackId);
      reveal(fallbackId, collections, folders);
    }
  }, [initialised, showAll, rawSelected, selectedId, fallbackId, setSelected, reveal, collections, folders]);

  // Keep picked limited to shown tabs when shownTabIds shrinks.
  useEffect(() => {
    if (effectivePicked.selected.size !== picked.selected.size) {
      setDeleteArmed(false);
      setPicked(effectivePicked);
    }
  }, [effectivePicked, picked]);

  // Manage popover/dialogue visibility on selection & data changes.
  useEffect(() => {
    if (pickedCount > 0) hidePopoverSafe(itemMenuRef.current);
    else hidePopoverSafe(moveMenuRef.current);
  }, [pickedCount]);

  useEffect(() => {
    const menuEl = itemMenuRef.current;
    if (!actionable || (menuEl && menuEl.dataset.target !== effectiveSelectedId)) {
      hidePopoverSafe(menuEl);
    }
    if (moveDialogRef.current?.open && moveDialogRef.current.dataset.target !== effectiveSelectedId) {
      moveDialogRef.current.close();
    }
  }, [actionable, effectiveSelectedId]);

  useEffect(() => {
    hidePopoverSafe(moveMenuRef.current);
    hidePopoverSafe(moveItemMenuRef.current);
  }, [collections, folders, effectiveSelectedId, trimmedQuery]);

  // Restore focus after Alt+Up/Down reorder or New folder creation, and keep keyboard focus
  // inside the sidebar tree if the focused tree item disappears.
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending) {
      pendingFocusRef.current = null;
      if (pending.kind === 'folder-name') {
        const input = document.querySelector(`#collections .folder[data-id="${CSS.escape(pending.id)}"] .name`);
        if (input) {
          input.focus();
          input.select();
          return;
        }
      } else if (pending.kind === 'tab') {
        const link = document.querySelector(`.collection li[data-id="${CSS.escape(pending.id)}"] .open`);
        if (link) {
          link.focus();
          return;
        }
      } else if (pending.kind === 'tree') {
        const li = treeRef.current?.querySelector(`[role="treeitem"][data-id="${CSS.escape(pending.id)}"]`);
        if (li) {
          li.focus();
          return;
        }
      }
    }
    if (
      treeFocusedRef.current &&
      tabStopId &&
      document.activeElement === document.body
    ) {
      treeRef.current?.querySelector(`[role="treeitem"][data-id="${CSS.escape(tabStopId)}"]`)?.focus();
    }
  }, [tree, effectiveSelectedId, expanded, trimmedQuery, tabStopId]);

  // Undo & destructive operations
  const restoreSnapshot = useCallback(
    async (snapshot, restoreSelectedId) => {
      await updateTree((current) => applyUndo(snapshot, current));
      if (restoreSelectedId) {
        const next = await loadTree();
        if (
          next.collections.some((c) => c.id === restoreSelectedId) ||
          next.folders.some((f) => f.id === restoreSelectedId)
        ) {
          select(restoreSelectedId, next.collections, next.folders);
        }
      }
    },
    [loadTree, select],
  );

  const applyDestructive = useCallback(
    async (mutate, describe) => {
      const prevSelected = stateRef.current.selectedId;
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
        patch.deleted?.includes(prevSelected) || patch.deletedFolders?.includes(prevSelected)
          ? prevSelected
          : null;
      showStatus(describe.done(before, patch), {
        onUndo: () => restoreSnapshot(snapshot, restoreSelectedId),
      });
      return true;
    },
    [restoreSnapshot, showStatus],
  );

  const restoreInPrivateWindow = useCallback(
    async (id) => {
      if (await privateWindowNeedsPermission()) {
        showStatus(
          'To restore in a private window, allow TabStore to run in private windows: open Add-ons and themes, choose TabStore and set “Run in Private Windows” to Allow.',
          15_000,
        );
        return;
      }
      try {
        const opened = await restoreCollectionInPrivateWindow(id);
        if (opened === null) return;
        showStatus(
          opened
            ? `Opened ${plural(opened, 'tab')} in ${aPrivateWindow}.`
            : `None of these tabs can open in ${aPrivateWindow}.`,
        );
      } catch (error) {
        showStatus(`Couldn’t open ${aPrivateWindow}: ${error.message}`, 10_000);
      }
    },
    [showStatus],
  );

  const copyCollections = useCallback(
    async (targetCollections) => {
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
    },
    [showStatus],
  );

  // Drag-and-drop & placement helpers
  const saveDropped = useCallback(
    async ({ links }, toId, beforeId) => {
      const saved = links.length ? await saveInto(links, toId, beforeId) : [];
      if (!saved.length) {
        showStatus(
          'Nothing saved: the drop had only TabStore pages, never-saved sites or pages the browser won’t reopen, or the collection is locked.',
        );
      }
    },
    [showStatus],
  );

  const placeTab = useCallback(
    (item, toId, beforeId = null) => {
      if (item.kind === 'outside') return saveDropped(item, toId, beforeId);
      return updateTree(({ collections: cols }) => {
        if (toId) return moveTab(cols, item.collectionId, item.tabId, toId, beforeId);
        const fresh = newCollection([]);
        return moveTab([...cols, fresh], item.collectionId, item.tabId, fresh.id);
      });
    },
    [saveDropped],
  );

  const placeCollection = useCallback((id, beforeId, folderId) => {
    return updateTree(({ collections: cols }) => {
      const target = cols.find((c) => c.id === id);
      if (!target) return {};
      const nextFolder = folderId === undefined ? (target.folderId ?? null) : folderId || null;
      const moved = moveCollection(target, nextFolder);
      const siblings = cols.filter((c) => c.id !== id && (c.folderId ?? null) === nextFolder);
      const { changed } = reorderCollection([...siblings, moved], id, beforeId);
      if (changed.length) return { changed };
      return moved !== target ? { changed: [moved] } : {};
    });
  }, []);

  const placeFolder = useCallback((id, parentId) => {
    return updateTree(({ folders: flds }) => {
      const before = flds.find((f) => f.id === id);
      const after = moveFolder(flds, id, parentId);
      return { changedFolders: after && after !== before ? [after] : [] };
    });
  }, []);

  // Native drag-and-drop document listeners
  useEffect(() => {
    let dragged = null;
    let marked = null;

    const isLocked = (id) => Boolean(stateRef.current.collections.find((c) => c.id === id)?.locked);
    const isTopLevel = (item) => {
      const li = treeRef.current?.querySelector(`[role="treeitem"][data-id="${CSS.escape(item.id)}"]`);
      return !li?.parentElement.closest('[role="treeitem"]');
    };

    const dropTargets = {
      tab: {
        place: (item, el, event) => isTabLike(item) && !isLocked(sectionId(el)) && halfOf(el, event),
        drop: (item, el, place) =>
          placeTab(item, sectionId(el), place === 'before' ? el.dataset.id : nextId(el)),
      },
      tabs: {
        place: (item, el) => isTabLike(item) && !isLocked(el.dataset.id) && 'into',
        drop: (item, el) => placeTab(item, el.dataset.id),
      },
      collection: {
        place: (item, el, event) =>
          item.kind === 'collection'
            ? halfOf(el, event)
            : item.kind !== 'folder' && !isLocked(treeItemId(el)) && 'into',
        drop: (item, el, place) => {
          const targetId = treeItemId(el);
          if (item.kind !== 'collection') return placeTab(item, targetId);
          const targetFolder =
            stateRef.current.collections.find((c) => c.id === targetId)?.folderId ?? null;
          return placeCollection(item.id, place === 'before' ? targetId : nextId(el), targetFolder);
        },
      },
      folder: {
        place: (item, el) =>
          (item.kind === 'collection' || (item.kind === 'folder' && item.id !== treeItemId(el))) &&
          'into',
        drop: (item, el) => {
          const targetId = treeItemId(el);
          if (item.kind === 'collection') {
            return updateCollection(item.id, (c) => moveCollection(c, targetId));
          }
          return placeFolder(item.id, targetId);
        },
      },
      new: {
        place: (item) => isTabLike(item) && 'into',
        drop: (item) => placeTab(item, null),
      },
      sidebar: {
        place: (item) => (isTabLike(item) || !isTopLevel(item)) && 'into',
        drop: (item) => {
          if (isTabLike(item)) return placeTab(item, null);
          if (item.kind === 'folder') return placeFolder(item.id, null);
          return placeCollection(item.id, null, null);
        },
      },
    };

    const mark = (el, place) => {
      if (marked && marked !== el) delete marked.dataset.dropPlace;
      marked = el;
      if (el) el.dataset.dropPlace = place;
    };

    const dropTarget = (event, item) => {
      const el = item && event.target.closest?.('[data-drop]');
      const place = el && dropTargets[el.dataset.drop].place(item, el, event);
      return place ? { el, place } : null;
    };

    const endDrag = () => {
      dragged = null;
      mark(null);
      delete document.body.dataset.dragging;
    };

    const onDragStart = (event) => {
      dragged = event.target.closest && dragItemOf(event.target);
      if (!dragged) return;
      const source = event.target.closest('[data-drag]');
      const url = source.querySelector('.open')?.href;
      event.dataTransfer.setData('text/plain', url ?? source.textContent);
      if (url) event.dataTransfer.setData('text/uri-list', url);
      event.dataTransfer.effectAllowed = 'move';
      document.body.dataset.dragging = dragged.kind;
    };

    const onDragOver = (event) => {
      const item = dragged ?? outsideItem(event);
      if (item?.kind === 'outside') document.body.dataset.dragging = 'outside';
      const target = dropTarget(event, item);
      mark(target?.el, target?.place);
      if (!target) return;
      event.preventDefault();
      event.dataTransfer.dropEffect =
        item.kind === 'outside' ? outsideEffect(event.dataTransfer.effectAllowed) : 'move';
    };

    const onDrop = (event) => {
      let item = dragged ?? outsideItem(event);
      if (!item) return;
      const target = dropTarget(event, item);
      event.preventDefault();
      if (item.kind === 'outside') item = readOutside(item, event.dataTransfer);
      if (target) dropTargets[target.el.dataset.drop].drop(item, target.el, target.place);
      endDrag();
    };

    const onDragLeave = (event) => {
      if (!dragged && !event.relatedTarget) endDrag();
    };

    document.addEventListener('dragstart', onDragStart);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('drop', onDrop);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('dragend', endDrag);

    return () => {
      document.removeEventListener('dragstart', onDragStart);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('drop', onDrop);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('dragend', endDrag);
      endDrag();
    };
  }, [placeCollection, placeFolder, placeTab]);

  // Global keyboard shortcuts, hashchange, and resize
  useEffect(() => {
    const onKeyDown = (event) => {
      // Alt+ArrowUp / Alt+ArrowDown reordering
      if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        const item = dragItemOf(event.target);
        if (
          !item ||
          (item.kind !== 'tab' && item.kind !== 'collection') ||
          !event.target.matches('.open, [role="treeitem"]')
        ) {
          return;
        }
        const isLockedTab =
          item.kind === 'tab' &&
          Boolean(stateRef.current.collections.find((c) => c.id === item.collectionId)?.locked);
        if (isLockedTab) return;
        event.preventDefault();
        const li = event.target.closest('li');
        const neighbour =
          event.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
        if (!neighbour || neighbour.classList.contains('is-folder')) return;
        const beforeId = event.key === 'ArrowUp' ? idOf(neighbour) : nextId(neighbour);
        const targetFocus =
          item.kind === 'tab' ? { kind: 'tab', id: item.tabId } : { kind: 'tree', id: item.id };
        pendingFocusRef.current = targetFocus;
        const movePromise =
          item.kind === 'tab'
            ? placeTab(item, item.collectionId, beforeId)
            : placeCollection(item.id, beforeId);
        Promise.resolve(movePromise).finally(() => {
          // Clear if the reorder turned out to be a no-op so focus isn't hijacked later.
          setTimeout(() => {
            if (pendingFocusRef.current === targetFocus) pendingFocusRef.current = null;
          }, 0);
        });
        return;
      }

      if (shouldFocusSearch(event)) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }

      if (event.target.matches?.('input:not(.pick), textarea')) return;

      const cur = stateRef.current;
      if (
        event.key === 'Escape' &&
        cur.effectivePicked.selected.size &&
        !document.querySelector(':popover-open') &&
        !moveDialogRef.current?.open
      ) {
        clearPicked();
      } else if (
        event.key.toLowerCase() === 'a' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        const order = cur.shownTabIds;
        if (!order.length) return;
        event.preventDefault();
        pick({ selected: new Set(order), anchor: cur.effectivePicked.anchor });
      }
    };

    const onResize = () => {
      hidePopoverSafe(itemMenuRef.current);
      hidePopoverSafe(moveMenuRef.current);
      hidePopoverSafe(moveItemMenuRef.current);
    };

    const onHashChange = async () => {
      const id = location.hash.slice(1);
      const cur = stateRef.current;
      if (
        id &&
        id !== ALL &&
        !cur.collections.some((c) => c.id === id) &&
        !cur.folders.some((f) => f.id === id)
      ) {
        const next = await loadTree();
        if (location.hash.slice(1) !== id) return;
        select(id, next.collections, next.folders);
        return;
      }
      select(id);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [clearPicked, loadTree, pick, placeCollection, placeTab, select]);

  // Native popover beforetoggle / toggle listeners
  useEffect(() => {
    const menuEl = itemMenuRef.current;
    const moveMenuEl = moveMenuRef.current;
    const moveItemMenuEl = moveItemMenuRef.current;

    const onItemBeforeToggle = (event) => {
      if (event.newState !== 'open') return;
      if (!menuAnchorRef.current) {
        event.preventDefault();
        return;
      }
      menuEl.dataset.target = stateRef.current.selectedId;
      placePopover(menuEl, menuAnchorRef.current, { align: 'left' });
    };

    const onItemToggle = (event) => {
      if (event.newState === 'closed') {
        if (menuAnchorRef.current && menuEl.contains(document.activeElement)) {
          const id = stateRef.current.selectedId;
          treeRef.current?.querySelector(`[role="treeitem"][data-id="${CSS.escape(id)}"]`)?.focus();
        }
        menuAnchorRef.current = null;
      }
    };

    const onMoveBeforeToggle = (event) => {
      if (event.newState !== 'open' || !moveSelectedRef.current) return;
      placePopover(moveMenuEl, moveSelectedRef.current);
    };

    const onMoveItemBeforeToggle = (event) => {
      if (event.newState !== 'open' || !movingRef.current || !moveButtonRef.current) return;
      placePopover(moveItemMenuEl, moveButtonRef.current, { align: 'left' });
    };

    menuEl?.addEventListener('beforetoggle', onItemBeforeToggle);
    menuEl?.addEventListener('toggle', onItemToggle);
    moveMenuEl?.addEventListener('beforetoggle', onMoveBeforeToggle);
    moveItemMenuEl?.addEventListener('beforetoggle', onMoveItemBeforeToggle);
    return () => {
      menuEl?.removeEventListener('beforetoggle', onItemBeforeToggle);
      menuEl?.removeEventListener('toggle', onItemToggle);
      moveMenuEl?.removeEventListener('beforetoggle', onMoveBeforeToggle);
      moveItemMenuEl?.removeEventListener('beforetoggle', onMoveItemBeforeToggle);
    };
  }, []);

  // Item menu opener (from .node-menu click, right-click contextmenu, or Shift+F10 / ContextMenu)
  const showItemMenu = useCallback(
    (id, placeOn, { focusFirst = false, afterRelease = false } = {}) => {
      flushSync(() => {
        openItem(id);
        setArmedFor(null);
      });
      const node = treeRef.current?.querySelector(
        `[role="treeitem"][data-id="${CSS.escape(id)}"] > .node`,
      );
      if (!stateRef.current.actionable || !node) return;
      const box = placeOn(node);
      const show = () => {
        const cur = stateRef.current;
        if (cur.selectedId !== id || !cur.actionable) return;
        const menuEl = itemMenuRef.current;
        if (!menuEl) return;
        hidePopoverSafe(menuEl);
        menuAnchorRef.current = { getBoundingClientRect: () => box };
        menuEl.showPopover();
        const overflow = menuEl.getBoundingClientRect().right - (window.innerWidth - 8);
        if (overflow > 0) {
          menuEl.style.left = `${Math.max(8, menuEl.getBoundingClientRect().left - overflow)}px`;
        }
        if (focusFirst) {
          menuEl.querySelector('button:not([hidden]):not(:disabled)')?.focus();
        }
      };
      if (afterRelease) {
        window.addEventListener('pointerup', () => setTimeout(show), { once: true, capture: true });
      } else {
        show();
      }
    },
    [openItem],
  );

  // Move dialogue
  const openMoveDialog = useCallback((id) => {
    const cur = stateRef.current;
    const folder = cur.folders.find((f) => f.id === id);
    const collection = cur.collections.find((c) => c.id === id);
    const collectionFolder = collection?.folderId;
    const current = folder
      ? (folderPath(cur.folders, id).at(-1) ?? '')
      : collectionFolder && cur.folders.some((f) => f.id === collectionFolder)
        ? collectionFolder
        : '';
    const inside = (f) => f.id === id || folderPath(cur.folders, f.id).includes(id);
    const options = [
      { value: '', text: 'Top level' },
      ...flattenFolders(cur.tree)
        .filter(({ folder: f }) => !folder || !inside(f))
        .map(({ folder: f, depth }) => ({
          value: f.id,
          text: `${'\u00a0\u00a0\u00a0'.repeat(depth + 1)}${f.name}`,
        })),
    ];
    const title = folder ? folder.name : collection ? formatLabel(collection) : '';
    const openId = ++moveDialogOpenIdRef.current;
    flushSync(() => {
      setMoveDialogState({ id, title, current, options, openId });
    });
    const dialog = moveDialogRef.current;
    if (!dialog) return;
    dialog.dataset.target = id;
    dialog.returnValue = '';
    dialog.showModal();
  }, []);

  const handleMoveDialogClose = useCallback(async () => {
    const dialog = moveDialogRef.current;
    const id = dialog?.dataset.target;
    if (!dialog || dialog.returnValue !== 'move' || !id) return;
    const target = moveTargetRef.current?.value || null;
    if (stateRef.current.folders.some((f) => f.id === id)) {
      await placeFolder(id, target);
    } else {
      await updateCollection(id, (c) => moveCollection(c, target));
    }
    const next = await loadTree();
    if (stateRef.current.selectedId === id) {
      select(id, next.collections, next.folders);
    }
  }, [loadTree, placeFolder, select]);

  const handleDedupeCollection = useCallback(
    (id) =>
      applyDestructive(
        ({ collections: cols }) => {
          const collection = cols.find((c) => c.id === id);
          if (!collection) return {};
          const after = dedupeCollection(collection);
          return after === collection ? {} : { changed: [after] };
        },
        {
          done: (before, patch) => `Removed ${plural(removedTabCount(before, patch), 'duplicate')}.`,
          empty: ({ collections: cols }) =>
            cols.some((c) => c.id === id && !c.locked) ? 'No duplicates found.' : '',
        },
      ),
    [applyDestructive],
  );

  // Menu actions
  const runMenuAction = useCallback(
    async (action, id) => {
      const cur = stateRef.current;
      switch (action) {
        case 'restore-here':
          return restoreCollection(id, await currentWindowId());
        case 'restore-new-window':
          return restoreCollectionInNewWindow(id);
        case 'restore-private-window':
          return restoreInPrivateWindow(id);
        case 'copy': {
          const collection = cur.collections.find((c) => c.id === id);
          if (collection) return copyCollections([collection]);
          return;
        }
        case 'rename': {
          const input = document.querySelector(`#collections [data-id="${CSS.escape(id)}"] .name`);
          input?.focus();
          input?.select();
          return;
        }
        case 'move':
          openMoveDialog(id);
          return;
        case 'star': {
          const starred = !cur.collections.find((c) => c.id === id)?.starred;
          return updateCollection(id, (c) => setStarred(c, starred));
        }
        case 'lock': {
          const locked = !cur.collections.find((c) => c.id === id)?.locked;
          return updateCollection(id, (c) => setLocked(c, locked));
        }
        case 'dedupe':
          return handleDedupeCollection(id);
        case 'delete': {
          const prevSelected = cur.selectedId;
          const folder = cur.folders.find((f) => f.id === id);
          if (!folder) {
            const collection = cur.collections.find((c) => c.id === id);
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
              return;
            }
            showStatus(`Deleted “${formatLabel(deletedCollection)}”.`, {
              onUndo: () => restoreSnapshot(snapshot, prevSelected === id ? id : null),
            });
            return;
          }
          const parent = cur.folders.find((f) => f.id === folderPath(cur.folders, id).at(-1));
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
            return;
          }
          const message = moved
            ? `Deleted “${deletedFolder.name}”. What was in it moved to ${parentAfter ? `“${parentAfter.name}”` : 'the top level'}.`
            : `Deleted “${deletedFolder.name}”.`;
          showStatus(message, {
            onUndo: () => restoreSnapshot(snapshot, prevSelected === id ? id : null),
          });
          return;
        }
        default:
          return;
      }
    },
    [
      copyCollections,
      handleDedupeCollection,
      openMoveDialog,
      restoreInPrivateWindow,
      restoreSnapshot,
      setSelected,
      showStatus,
    ],
  );

  const handleItemMenuClick = useCallback(
    (event) => {
      const item = event.target.closest('[data-action]');
      const action = item?.dataset.action;
      const cur = stateRef.current;
      const menuEl = itemMenuRef.current;
      if (!action || item.disabled || menuEl?.dataset.target !== cur.selectedId || !cur.actionable) {
        return;
      }
      if (action === 'delete' && item.dataset.armedFor !== cur.selectedId) {
        setArmedFor(cur.selectedId);
        return;
      }
      const id = cur.selectedId;
      hidePopoverSafe(menuEl);
      runMenuAction(action, id);
    },
    [runMenuAction],
  );

  // Sidebar tree handlers
  const handleNewFolder = useCallback(async () => {
    const cur = stateRef.current;
    const isSelFolder = cur.folders.some((f) => f.id === cur.selectedId);
    const folderId = cur.selectedItem?.folderId;
    const parentId = isSelFolder
      ? cur.selectedId
      : folderId && cur.folders.some((f) => f.id === folderId)
        ? folderId
        : null;
    const folder = newFolder('New folder', parentId);
    await updateTree(() => ({ changedFolders: [folder] }));
    const next = await loadTree();
    if (searchRef.current) searchRef.current.value = '';
    setQuery('');
    pendingFocusRef.current = { kind: 'folder-name', id: folder.id };
    select(folder.id, next.collections, next.folders);
  }, [loadTree, select]);

  const handleTreePointerDown = useCallback((event) => {
    const button = event.target.closest('.node-menu');
    const menuEl = itemMenuRef.current;
    menuWasOpenForRef.current =
      button && menuEl?.matches(':popover-open') ? menuEl.dataset.target : null;
  }, []);

  const handleTreeClick = useCallback(
    (event) => {
      const item = event.target.closest('[role="treeitem"]');
      if (!item) return;
      const { id } = item.dataset;
      if (event.target.closest('.node-menu')) {
        const menuEl = itemMenuRef.current;
        const wasOpen =
          (event.detail > 0 && menuWasOpenForRef.current === id) ||
          (menuEl?.matches(':popover-open') && menuEl.dataset.target === id);
        menuWasOpenForRef.current = null;
        if (wasOpen) {
          hidePopoverSafe(menuEl);
          return;
        }
        showItemMenu(id, (node) => node.querySelector('.node-menu').getBoundingClientRect());
        return;
      }
      if (event.target.closest('.chevron') && item.hasAttribute('aria-expanded')) {
        setExpanded(id, !stateRef.current.expanded.has(id));
        setFocusedId(id);
        return;
      }
      if (stateRef.current.folders.some((f) => f.id === id)) {
        setExpanded(id, true);
      }
      openItem(id);
    },
    [openItem, setExpanded, showItemMenu],
  );

  const handleTreeContextMenu = useCallback(
    (event) => {
      const item = event.target.closest('[role="treeitem"]');
      if (!item) return;
      event.preventDefault();
      const { id } = item.dataset;
      const { clientX: x, clientY: y } = event;
      showItemMenu(id, () => new DOMRect(x, y, 0, 0), { afterRelease: Boolean(event.buttons & 2) });
    },
    [showItemMenu],
  );

  const handleTreeKeyDown = useCallback(
    (event) => {
      const item = event.target.closest('[role="treeitem"]');
      if (!item || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        showItemMenu(item.dataset.id, (node) => node.getBoundingClientRect(), { focusFirst: true });
        return;
      }
      const items = [...(treeRef.current?.querySelectorAll('[role="treeitem"]') ?? [])];
      const index = items.indexOf(item);
      const { id } = item.dataset;
      const isOpen = item.getAttribute('aria-expanded') === 'true';

      const move = (to) => {
        if (!to) return;
        setFocusedId(to.dataset.id);
        for (const li of items) li.tabIndex = li === to ? 0 : -1;
        to.focus();
      };

      const keys = {
        ArrowDown: () => move(items[index + 1]),
        ArrowUp: () => move(items[index - 1]),
        Home: () => move(items[0]),
        End: () => move(items.at(-1)),
        ArrowRight: () => {
          if (item.getAttribute('aria-expanded') === 'false') {
            setExpanded(id, true);
            setFocusedId(id);
          } else if (isOpen) {
            move(items[index + 1]);
          }
        },
        ArrowLeft: () => {
          if (isOpen) {
            setExpanded(id, false);
            setFocusedId(id);
          } else {
            move(item.parentElement.closest('[role="treeitem"]'));
          }
        },
        Enter: () => openItem(id),
        ' ': () => openItem(id),
      };

      if (keys[event.key]) {
        event.preventDefault();
        keys[event.key]();
      } else if (event.key.length === 1 && event.key.trim() && event.key !== '/') {
        const ta = typeaheadRef.current;
        clearTimeout(ta.timer);
        ta.text += event.key.toLowerCase();
        ta.timer = setTimeout(() => {
          ta.text = '';
        }, 600);
        const start = ta.text.length === 1 ? index + 1 : index;
        const ordered = [...items.slice(start), ...items.slice(0, start)];
        move(
          ordered.find((li) =>
            li.querySelector(':scope > .node .label').textContent.toLowerCase().startsWith(ta.text),
          ),
        );
      }
    },
    [openItem, setExpanded, showItemMenu],
  );

  const handleTreeFocus = useCallback((event) => {
    const item = event.target.closest('[role="treeitem"]');
    if (item) {
      treeFocusedRef.current = true;
      setFocusedId(item.dataset.id);
    }
  }, []);

  useEffect(() => {
    const onFocusIn = (event) => {
      treeFocusedRef.current = Boolean(treeRef.current?.contains(event.target));
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  // Main pane handlers
  const handleRenameCollection = useCallback((id, value) => {
    return updateCollection(id, (c) => renameCollection(c, value));
  }, []);

  const handleRenameFolder = useCallback((id, value) => {
    return updateTree(({ folders: flds }) => {
      const folder = flds.find((f) => f.id === id);
      const after = folder && renameFolder(folder, value);
      return { changedFolders: after && after !== folder ? [after] : [] };
    });
  }, []);

  const handleTabRowClick = useCallback(
    async (collection, tab, event) => {
      const target = event.target.closest('a, button, input');
      if (target?.matches('.move, .remove')) return;
      const toggle = event.ctrlKey || event.metaKey;
      const range = event.shiftKey;
      const checkbox = Boolean(target?.matches('.pick'));
      if (!checkbox) event.preventDefault();
      if (target?.matches('.open') && !toggle && !range) {
        await openTabs(
          collection.id,
          new Set([tab.id]),
          await currentWindowId(),
          singleTabDisposition(await getSettings()),
        );
        return;
      }
      const cur = stateRef.current;
      pick(
        clickSelection(cur.effectivePicked, cur.shownTabIds, tab.id, {
          range,
          toggle: toggle || checkbox,
        }),
      );
    },
    [pick],
  );

  const handleTabMoveClick = useCallback((collection, tab, event) => {
    movingRef.current = { kind: 'tab', tabId: tab.id, collectionId: collection.id };
    moveButtonRef.current = event.currentTarget;
    flushSync(() => {
      setMovingSourceId(collection.id);
    });
  }, []);

  const handleTabRemoveClick = useCallback(
    async (collection, tab, event) => {
      event.stopPropagation();
      await applyDestructive(
        ({ collections: cols }) =>
          deleteTabs(
            cols.filter((c) => c.id === collection.id),
            new Set([tab.id]),
          ),
        { done: (before, patch) => `Deleted ${plural(removedTabCount(before, patch), 'tab')}.` },
      );
    },
    [applyDestructive],
  );

  const handleMoveItemPick = useCallback(
    (targetId) => {
      const moving = movingRef.current;
      if (!moving) return;
      hidePopoverSafe(moveItemMenuRef.current);
      placeTab(moving, targetId);
    },
    [placeTab],
  );

  // Collection & selection bar actions
  const handleRestoreCollection = useCallback(async (id) => {
    await restoreCollectionDefault(id, await currentWindowId());
  }, []);

  const handleOpenSelected = useCallback(async () => {
    const groups = stateRef.current.pickedGroups;
    const win = await currentWindowId();
    clearPicked();
    for (const c of groups) {
      await openTabs(c.id, new Set(c.tabs.map((t) => t.id)), win);
    }
  }, [clearPicked]);

  const handleCopySelected = useCallback(() => {
    return copyCollections(stateRef.current.pickedGroups);
  }, [copyCollections]);

  const handleDeleteSelected = useCallback(async () => {
    const cur = stateRef.current;
    if (!cur.deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    const ids = new Set(cur.effectivePicked.selected);
    clearPicked();
    await applyDestructive(({ collections: cols }) => deleteTabs(cols, ids), {
      done: (before, patch) => `Deleted ${plural(removedTabCount(before, patch), 'tab')}.`,
    });
  }, [applyDestructive, clearPicked]);

  const handleBulkMovePick = useCallback(
    async (targetId) => {
      const cur = stateRef.current;
      const target = targetId && cur.collections.find((c) => c.id === targetId);
      if (targetId && !target) return;
      const name = target ? formatLabel(target) : 'a new collection';
      const ids = cur.effectivePicked.selected;
      const moved = pickTabs(
        cur.collections.filter((c) => c.id !== targetId && !c.locked),
        ids,
      ).reduce((n, c) => n + c.tabs.length, 0);
      hidePopoverSafe(moveMenuRef.current);
      clearPicked();
      await updateTree(({ collections: cols }) => moveTabs(cols, ids, targetId));
      showStatus(`Moved ${plural(moved, 'tab')} to ${name}.`);
    },
    [clearPicked, showStatus],
  );

  const getFaviconUrl = useCallback(
    (url) => faviconSrc(url, { isFirefox, extensionUrl, cache: favicons }),
    [favicons],
  );

  const hasContent = collections.length + (showAll ? 0 : folders.length) > 0;

  return (
    <div className="app app-shell bg-kumo-canvas text-kumo-default">
      <header className="topbar app-topbar border-b border-kumo-hairline bg-kumo-base px-4 py-2.5">
        <Text variant="heading" size="lg" as="h1" DANGEROUS_className="m-0 tracking-tight text-kumo-default">
          TabStore
        </Text>

        <div className="toolbar app-toolbar flex min-w-0 flex-wrap items-center gap-2">
          <label className="search relative flex min-w-0 flex-[1_1_10rem] items-center">
            <MagnifyingGlass
              size={16}
              className="icon pointer-events-none absolute left-2.5 text-kumo-subtle"
              aria-hidden="true"
            />
            <Input
              id="search"
              ref={searchRef}
              type="search"
              placeholder="Search"
              aria-label="Search"
              aria-keyshortcuts="/"
              autoComplete="off"
              defaultValue={initialSearch}
              onInput={(event) => setQuery(event.currentTarget.value)}
              className="w-full min-w-0 pl-8"
            />
          </label>

          <div
            id="selection-bar"
            role="group"
            aria-label="Selected tabs"
            hidden={pickedCount === 0}
            className="flex min-w-0 flex-wrap items-center gap-2"
          >
            <span id="selection-count" className="text-sm whitespace-nowrap text-kumo-subtle tabular-nums">
              {`${pickedCount} selected`}
            </span>
            <Button
              id="open-selected"
              variant="primary"
              icon={<ArrowSquareOut size={16} aria-hidden="true" />}
              onClick={handleOpenSelected}
            >
              Open
            </Button>
            <Button
              id="move-selected"
              ref={moveSelectedRef}
              variant="secondary"
              popoverTarget="move-menu"
              disabled={!editableCount}
              icon={<ArrowBendUpRight size={16} aria-hidden="true" />}
            >
              Move to
              <CaretDown size={13} aria-hidden="true" />
            </Button>
            <Button
              id="copy-selected"
              variant="secondary"
              shape="square"
              title="Copy links"
              aria-label="Copy links"
              icon={<Copy size={16} aria-hidden="true" />}
              onClick={handleCopySelected}
            />
            <Button
              id="delete-selected"
              variant={effectiveDeleteArmed ? 'destructive' : 'secondary-destructive'}
              className="danger"
              disabled={!editableCount}
              data-armed={effectiveDeleteArmed ? '' : undefined}
              icon={<Trash size={16} aria-hidden="true" />}
              onClick={handleDeleteSelected}
            >
              <span className="label">{effectiveDeleteArmed ? 'Confirm delete' : 'Delete'}</span>
            </Button>
            <Button
              id="clear-selection"
              variant="ghost"
              shape="square"
              title="Clear selection (Esc)"
              aria-label="Clear selection"
              icon={<X size={16} aria-hidden="true" />}
              onClick={clearPicked}
            />
            <BulkMoveMenu
              menuRef={moveMenuRef}
              collections={collections}
              pickedSet={effectivePicked.selected}
              formatLabel={formatLabel}
              onPickTarget={handleBulkMovePick}
            />
          </div>
        </div>

        <Button
          id="options"
          variant="ghost"
          shape="square"
          title="Options"
          aria-label="Options"
          icon={<SlidersHorizontal size={17} aria-hidden="true" />}
          onClick={() => api.runtime.openOptionsPage()}
          className="justify-self-end"
        />
      </header>

      <SyncUi />

      <SidebarTree
        tree={tree}
        treeRef={treeRef}
        showAll={showAll}
        totalTabsText={plural(tree.tabCount, 'tab')}
        selectedId={effectiveSelectedId}
        tabStopId={tabStopId}
        expanded={expanded}
        formatLabel={formatLabel}
        onShowAll={() => openItem(ALL)}
        onNewFolder={handleNewFolder}
        onTreeClick={handleTreeClick}
        onTreePointerDown={handleTreePointerDown}
        onTreeContextMenu={handleTreeContextMenu}
        onTreeKeyDown={handleTreeKeyDown}
        onTreeFocus={handleTreeFocus}
      />

      <main
        id="collections"
        className="app-main overflow-y-auto px-6 pt-4 pb-16"
        aria-live="polite"
        data-drop="new"
      >
        {folderNode && !trimmedQuery ? (
          <FolderCard
            key={folderNode.folder.id}
            node={folderNode}
            countText={`${plural(folderNode.folders.length + folderNode.collections.length, 'item')}, ${plural(folderNode.tabCount, 'tab')}`}
            plural={plural}
            onRename={handleRenameFolder}
            onOpenFolder={openItem}
          />
        ) : null}
        {shown.map(({ collection, tabs }) => (
          <CollectionCard
            key={collection.id}
            collection={collection}
            tabs={tabs}
            placeholder={dateFormat.format(collection.createdAt)}
            countText={plural(collection.tabs.length, 'tab')}
            pickedSet={effectivePicked.selected}
            hasSelection={pickedCount > 0}
            urlDisplay={urlDisplay}
            getFaviconUrl={getFaviconUrl}
            onRename={handleRenameCollection}
            onRestore={handleRestoreCollection}
            onDedupe={handleDedupeCollection}
            onRowClick={handleTabRowClick}
            onMoveClick={handleTabMoveClick}
            onRemoveClick={handleTabRemoveClick}
          />
        ))}
      </main>

      <div
        id="empty"
        className="app-main flex flex-col items-center justify-center p-8"
        hidden={!initialised || hasContent}
        data-drop="new"
      >
        <Empty
          size="base"
          className="max-w-md border-dashed bg-kumo-base/70"
          icon={<Tray size={40} weight="light" className="text-kumo-subtle" aria-hidden="true" />}
          title="No saved tabs."
          contents={
            <a
              id="open-onboarding"
              href="onboarding.html"
              className="text-sm font-medium text-kumo-link no-underline hover:underline"
            >
              Setup guide
            </a>
          }
        />
      </div>

      <StatusToast
        status={status}
        onUndoClick={handleStatusUndoClick}
        onPause={handleStatusPause}
        onResume={handleStatusResume}
        onDismiss={clearStatus}
      />

      <MoveItemMenu
        menuRef={moveItemMenuRef}
        collections={collections}
        sourceCollectionId={movingSourceId}
        formatLabel={formatLabel}
        onPickTarget={handleMoveItemPick}
      />

      <ItemMenu
        menuRef={itemMenuRef}
        selectedId={effectiveSelectedId}
        selectedItem={selectedItem}
        isFolderSelected={isFolderSelected}
        hasWindowsApi={Boolean(api.windows)}
        privateWindowLabel={privateWindow}
        armedFor={armedFor}
        onActionClick={handleItemMenuClick}
      />

      <MoveDialog
        dialogRef={moveDialogRef}
        selectRef={moveTargetRef}
        state={moveDialogState}
        onClose={handleMoveDialogClose}
      />
    </div>
  );
}
