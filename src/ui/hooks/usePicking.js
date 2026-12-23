import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currentWindowId, openTabs } from '../../lib/actions.js';
import { clickSelection, deleteTabs, limitSelection, moveTabs, pickTabs, singleTabDisposition, tabKey } from '../../lib/collections.js';
import { getSettings, updateTree } from '../../lib/store.js';
import { deletedTabsMessage, editableCount, movedMessage, pickingKey, rowClick, samePicked } from '../../lib/tabstore-page.js';
import { hidePopoverSafe } from '../dom.js';

const nothing = () => ({ selected: new Set(), anchor: null });

const rowPart = (target) => ['move', 'remove', 'pick', 'open'].find((part) => target?.classList.contains(part)) ?? '';

// A click on a saved tab's row: its link opens it, and anywhere else, its checkbox, or the link with
// Ctrl/Cmd or Shift, picks it. The row's Move and Delete buttons handle their own clicks.
async function clickRow(event, collection, tab, { shown, order }, pick) {
  const part = rowPart(event.target.closest('a, button, input'));
  const click = rowClick(part, event);
  if (!click) return;
  if (part !== 'pick') event.preventDefault();
  if (click === 'open') {
    await openTabs(collection.id, new Set([tab.id]), await currentWindowId(), singleTabDisposition(await getSettings()));
  } else {
    pick(clickSelection(shown, order, tabKey(collection.id, tab.id), click));
  }
}

// Escape unpicks every tab unless a menu or the move dialogue takes it; Ctrl/Cmd+A picks every
// tab shown. Neither applies while typing, except on a tab's own checkbox.
function shortcut(event, { shown, order, disabled }, { clear, pick, dialogOpen }) {
  if (disabled || event.target.matches?.('input:not(.pick), textarea')) return;
  const key = pickingKey(event);
  if (key === 'clear' && shown.selected.size && !document.querySelector(':popover-open') && !dialogOpen()) {
    clear();
  } else if (key === 'all' && order.length) {
    event.preventDefault();
    pick({ selected: new Set(order), anchor: shown.anchor });
  }
}

async function openGroups(groups, clear) {
  const win = await currentWindowId();
  clear();
  for (const c of groups) await openTabs(c.id, new Set(c.tabs.map((t) => t.id)), win);
}

// The saved tabs picked on the page (tab keys), limited to those shown (`order`, top to bottom), and what the
// selection bar does with them. Delete takes two clicks; picking other tabs disarms it.
export function usePicking(order, collections, { disabled = false, moveMenuRef, moveDialogRef, copy, applyDestructive, showStatus }) {
  const [picked, setPicked] = useState(nothing);
  const [armed, setArmed] = useState(false);
  const shown = useMemo(() => limitSelection(picked, order), [picked, order]);
  const groups = useMemo(() => pickTabs(collections, shown.selected), [collections, shown.selected]);
  const editable = editableCount(groups);
  const latest = useRef(null);
  latest.current = { shown, order, groups, disabled, armed: armed && editable > 0 };

  // A tab a search hides stays unpicked when the search clears.
  useEffect(() => {
    if (shown.selected.size === picked.selected.size) return;
    setArmed(false);
    setPicked(shown);
  }, [shown, picked]);

  const pick = useCallback((next) => {
    setPicked((prev) => {
      if (!samePicked(prev, next)) setArmed(false);
      return next;
    });
  }, []);
  const clear = useCallback(() => pick(nothing()), [pick]);

  useEffect(() => {
    const actions = { clear, pick, dialogOpen: () => moveDialogRef.current?.open };
    const onKeyDown = (event) => shortcut(event, latest.current, actions);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clear, pick, moveDialogRef]);

  useEffect(() => {
    if (!shown.selected.size) hidePopoverSafe(moveMenuRef.current);
  }, [shown.selected.size, moveMenuRef]);

  const clickTab = useCallback((collection, tab, event) => clickRow(event, collection, tab, latest.current, pick), [pick]);

  const open = useCallback(() => openGroups(latest.current.groups, clear), [clear]);
  const copyPicked = useCallback(() => copy(latest.current.groups), [copy]);

  const remove = useCallback(async () => {
    if (!latest.current.armed) {
      setArmed(true);
      return;
    }
    const { selected } = latest.current.shown;
    clear();
    await applyDestructive(({ collections: cols }) => deleteTabs(cols, selected), { done: deletedTabsMessage });
  }, [applyDestructive, clear]);

  const moveTo = useCallback(
    async (targetId) => {
      const { selected } = latest.current.shown;
      const message = movedMessage(collections, selected, targetId);
      if (!message) return;
      hidePopoverSafe(moveMenuRef.current);
      clear();
      await updateTree(({ collections: cols }) => moveTabs(cols, selected, targetId));
      showStatus(message);
    },
    [clear, collections, moveMenuRef, showStatus],
  );

  return {
    selected: shown.selected,
    count: shown.selected.size,
    editable,
    armed: armed && editable > 0,
    clickTab,
    open,
    copy: copyPicked,
    remove,
    clear,
    moveTo,
  };
}
