import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@cloudflare/kumo/components/button';
import { Empty } from '@cloudflare/kumo/components/empty';
import { Input } from '@cloudflare/kumo/components/input';
import { Text } from '@cloudflare/kumo/components/text';
import { MagnifyingGlass, SlidersHorizontal, Tray } from '@phosphor-icons/react';
import {
  currentWindowId,
  isFirefox,
  privateWindowNeedsPermission,
  restoreCollection,
  restoreCollectionDefault,
  restoreCollectionInNewWindow,
  restoreCollectionInPrivateWindow,
} from '../../lib/actions.js';
import {
  buildTree,
  dedupeCollection,
  deleteTabs,
  formatCopy,
  moveCollection,
  newFolder,
  renameCollection,
  renameFolder,
  setLocked,
  setStarred,
} from '../../lib/collections.js';
import { faviconSrc } from '../../lib/favicons.js';
import { shouldFocusSearch } from '../../lib/shortcuts.js';
import { isTypeaheadKey, reveal, setOpen, tabStop, treeKey, typeahead, visibleRows } from '../../lib/sidebar.js';
import {
  ALL,
  deletedMessage,
  deletedTabsMessage,
  deletePatch,
  formatLabel,
  moveChoices,
  newFolderParentId,
  pageView,
  parentFolderId,
  plural,
  savedAt,
  shownId,
} from '../../lib/tabstore-page.js';
import { api, getSettings, updateCollection, updateTree } from '../../lib/store.js';
import { applyUndo, captureUndo, removedTabCount } from '../../lib/undo.js';
import { CollectionCard } from '../components/CollectionCard.jsx';
import { FolderCard } from '../components/FolderCard.jsx';
import { ItemMenu, MoveItemMenu } from '../components/ItemMenu.jsx';
import { MoveDialog } from '../components/MoveDialog.jsx';
import { SelectionBar } from '../components/SelectionBar.jsx';
import { SidebarTree } from '../components/SidebarTree.jsx';
import { StatusToast } from '../components/StatusToast.jsx';
import { SyncUi } from '../components/SyncUi.jsx';
import { hidePopoverSafe, treeItemIn } from '../dom.js';
import { moveFolderTo, moveTabTo, useDragAndDrop, useReorderKeys } from '../hooks/useMoves.js';
import { usePicking } from '../hooks/usePicking.js';
import { useStatus } from '../hooks/useStatus.js';
import { useTabStoreData } from '../hooks/useTabStoreData.js';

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

  const [query, setQuery] = useState(initialSearch);
  const [selectedId, setSelectedIdState] = useState(() => location.hash.slice(1));
  const [focusedId, setFocusedId] = useState('');
  const [expanded, setExpandedState] = useState(loadExpanded);
  const [armedFor, setArmedFor] = useState(null);
  const [movingSourceId, setMovingSourceId] = useState(null);
  const [moveDialogState, setMoveDialogState] = useState(null);
  const {
    status,
    show: showStatus,
    showUndo,
    clear: clearStatus,
    pause: pauseStatus,
    resume: resumeStatus,
    undo,
  } = useStatus();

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
  const moveDialogOpenIdRef = useRef(0);
  const treeFocusedRef = useRef(false);

  const setSelected = useCallback((id) => {
    setSelectedIdState(id);
    history.replaceState(null, '', id ? `#${id}` : location.pathname);
  }, []);

  const setExpanded = useCallback((id, open) => {
    setExpandedState((prev) => setOpen(prev, id, open));
  }, []);

  const revealItem = useCallback((id, cols, flds) => {
    setExpandedState((prev) => reveal(prev, id, cols, flds));
  }, []);

  useEffect(() => saveExpanded(expanded), [expanded]);

  const { initialised, collections, folders, setSaved, favicons, urlDisplay, loadTree } = useTabStoreData(
    useCallback(
      ({ collections: cols, folders: flds }) => {
        const id = shownId(location.hash.slice(1), cols, flds, buildTree(flds, cols));
        setSelected(id);
        revealItem(id, cols, flds);
      },
      [setSelected, revealItem],
    ),
  );

  const tree = useMemo(() => buildTree(folders, collections), [folders, collections]);
  const effectiveSelectedId = initialised ? shownId(selectedId, collections, folders, tree) : selectedId;
  const showAll = effectiveSelectedId === ALL;
  const { query: trimmedQuery, folderNode, selectedItem, shown, actionable } = useMemo(
    () => pageView(collections, folders, tree, effectiveSelectedId, query),
    [collections, folders, tree, effectiveSelectedId, query],
  );
  const isFolderSelected = Boolean(folderNode);

  const shownTabIds = useMemo(
    () => shown.flatMap(({ tabs }) => tabs.map((t) => t.id)),
    [shown],
  );
  const rows = useMemo(() => visibleRows(tree, expanded, formatLabel), [tree, expanded]);
  const tabStopId = tabStop(rows, focusedId, effectiveSelectedId);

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
    rows,
    tabStopId,
  };

  // Selects an item, with the tree just read when the item may be new: that tree has to render
  // with the selection, or the selection falls back for want of the item.
  const select = useCallback(
    (id, fresh) => {
      if (fresh) setSaved(fresh);
      const { collections: cols, folders: flds } = fresh ?? stateRef.current;
      setSelected(id);
      revealItem(id, cols, flds);
      setFocusedId(id);
    },
    [revealItem, setSaved, setSelected],
  );

  const openItem = useCallback(
    (id) => {
      if (searchRef.current) searchRef.current.value = '';
      setQuery('');
      select(id);
    },
    [select],
  );

  // Keep selectedId fallback synced when the selected item disappears.
  useLayoutEffect(() => {
    if (selectedId === effectiveSelectedId) return;
    setSelected(effectiveSelectedId);
    revealItem(effectiveSelectedId, collections, folders);
  }, [selectedId, effectiveSelectedId, setSelected, revealItem, collections, folders]);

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

  // Restore focus after Alt+Up/Down reorder, and keep keyboard focus inside the sidebar tree if
  // the focused tree item disappears.
  useLayoutEffect(() => {
    const moved = pendingFocusRef.current?.();
    pendingFocusRef.current = null;
    const lost = treeFocusedRef.current && document.activeElement === document.body;
    (moved ?? (lost ? treeItemIn(treeRef.current, tabStopId) : null))?.focus();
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
          select(restoreSelectedId, next);
        }
      }
    },
    [loadTree, select],
  );

  const applyDestructive = useCallback(
    async (mutate, describe, prevSelected = stateRef.current.selectedId) => {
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
      showUndo(describe.done(before, patch), () => restoreSnapshot(snapshot, restoreSelectedId));
      return true;
    },
    [restoreSnapshot, showStatus, showUndo],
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

  useDragAndDrop(treeRef, stateRef, showStatus);
  useReorderKeys(stateRef, pendingFocusRef);
  const picking = usePicking(shownTabIds, collections, {
    moveMenuRef,
    moveDialogRef,
    copy: copyCollections,
    applyDestructive,
    showStatus,
  });
  const pickedCount = picking.count;

  useEffect(() => {
    if (pickedCount > 0) hidePopoverSafe(itemMenuRef.current);
    else hidePopoverSafe(moveMenuRef.current);
  }, [pickedCount]);

  // Global keyboard shortcuts, hashchange, and resize
  useEffect(() => {
    const onKeyDown = (event) => {
      if (!shouldFocusSearch(event)) return;
      event.preventDefault();
      searchRef.current?.focus();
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
        select(id, next);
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
  }, [loadTree, select]);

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
          treeItemIn(treeRef.current, stateRef.current.selectedId)?.focus();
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
      const node = treeItemIn(treeRef.current, id)?.querySelector(':scope > .node');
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
    const { collections: cols, folders: flds, tree: currentTree } = stateRef.current;
    const openId = ++moveDialogOpenIdRef.current;
    flushSync(() => {
      setMoveDialogState({ id, ...moveChoices(id, cols, flds, currentTree), openId });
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
      await moveFolderTo(id, target);
    } else {
      await updateCollection(id, (c) => moveCollection(c, target));
    }
    const next = await loadTree();
    if (stateRef.current.selectedId === id) {
      select(id, next);
    }
  }, [loadTree, select]);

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
          // Show where it was while it goes, rather than the first collection; back if nothing went.
          setSelected(parentFolderId(id, cur.collections, cur.folders) ?? '');
          const deleted = await applyDestructive(
            (before) => deletePatch(before, id),
            { done: (before, patch) => deletedMessage(before, patch, id) },
            id,
          );
          if (!deleted) setSelected(id);
          return;
        }
        default:
          return;
      }
    },
    [applyDestructive, copyCollections, handleDedupeCollection, openMoveDialog, restoreInPrivateWindow, setSelected],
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
    const folder = newFolder('New folder', newFolderParentId(cur.selectedId, cur.collections, cur.folders));
    await updateTree(() => ({ changedFolders: [folder] }));
    const next = await loadTree();
    if (searchRef.current) searchRef.current.value = '';
    flushSync(() => {
      setQuery('');
      select(folder.id, next);
    });
    const input = document.querySelector(`#collections .folder[data-id="${CSS.escape(folder.id)}"] .name`);
    input?.focus();
    input?.select();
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
      const { id } = item.dataset;
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        showItemMenu(id, (node) => node.getBoundingClientRect(), { focusFirst: true });
        return;
      }
      const { rows } = stateRef.current;
      const action = treeKey(rows, id, event.key);
      if (action) {
        event.preventDefault();
        if ('expand' in action) {
          setExpanded(id, action.expand);
          setFocusedId(id);
        } else if (action.choose) {
          openItem(id);
        } else {
          treeItemIn(treeRef.current, action.focus)?.focus();
        }
      } else if (isTypeaheadKey(event.key)) {
        const ta = typeaheadRef.current;
        clearTimeout(ta.timer);
        ta.text += event.key.toLowerCase();
        ta.timer = setTimeout(() => {
          ta.text = '';
        }, 600);
        treeItemIn(treeRef.current, typeahead(rows, id, ta.text))?.focus();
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
        { done: deletedTabsMessage },
      );
    },
    [applyDestructive],
  );

  const handleMoveItemPick = useCallback(
    (targetId) => {
      const moving = movingRef.current;
      if (!moving) return;
      hidePopoverSafe(moveItemMenuRef.current);
      moveTabTo(moving, targetId);
    },
    [],
  );

  // Collection & selection bar actions
  const handleRestoreCollection = useCallback(async (id) => {
    await restoreCollectionDefault(id, await currentWindowId());
  }, []);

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

          <SelectionBar
            picking={picking}
            collections={collections}
            moveMenuRef={moveMenuRef}
            moveButtonRef={moveSelectedRef}
          />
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
            placeholder={savedAt(collection)}
            countText={plural(collection.tabs.length, 'tab')}
            pickedSet={picking.selected}
            hasSelection={pickedCount > 0}
            urlDisplay={urlDisplay}
            getFaviconUrl={getFaviconUrl}
            onRename={handleRenameCollection}
            onRestore={handleRestoreCollection}
            onDedupe={handleDedupeCollection}
            onRowClick={picking.clickTab}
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
        onUndo={undo}
        onPause={pauseStatus}
        onResume={resumeStatus}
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
