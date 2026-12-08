import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { menuClick } from '../../lib/tabstore-page.js';
import { hidePopoverSafe, placePopover, showPopoverInside, treeItemIn } from '../dom.js';

const isOpen = (menu) => Boolean(menu?.matches(':popover-open'));

// Places the menu at its anchor as it opens, for the item selected then; it only opens from show().
function beforeToggle(event, menu, anchor, selectedId) {
  if (event.newState !== 'open') return;
  if (!anchor) {
    event.preventDefault();
    return;
  }
  menu.dataset.target = selectedId;
  placePopover(menu, anchor, 'left');
}

// Opens the menu at `box` if item `id` is still the selected one and the menu applies to it.
function open(menu, id, box, { selectedId, actionable }, anchorRef, focusFirst) {
  if (selectedId !== id || !actionable) return;
  hidePopoverSafe(menu);
  anchorRef.current = { getBoundingClientRect: () => box };
  showPopoverInside(menu);
  if (focusFirst) menu.querySelector('button:not([hidden]):not(:disabled)')?.focus();
}

// Opens item `id`'s menu at placeOn(its .node)'s box, once the pointer is released with
// `afterRelease` (so the release doesn't close it).
function showAt(id, placeOn, { afterRelease, focusFirst }, { menuRef, anchorRef, latest, treeRef }) {
  const node = treeItemIn(treeRef.current, id)?.querySelector(':scope > .node');
  if (!latest.current.actionable || !node) return;
  const box = placeOn(node);
  const showNow = () => open(menuRef.current, id, box, latest.current, anchorRef, focusFirst);
  if (afterRelease) window.addEventListener('pointerup', () => setTimeout(showNow), { once: true, capture: true });
  else showNow();
}

// A click on item `id`'s menu button opens its menu, or closes it when it was open, including
// when the pointer press already closed it (`wasOpenFor`).
function toggle(id, event, menu, wasOpenFor, show) {
  const wasOpen = (event.detail > 0 && wasOpenFor === id) || (isOpen(menu) && menu.dataset.target === id);
  if (wasOpen) hidePopoverSafe(menu);
  else show(id, (node) => node.querySelector('.node-menu').getBoundingClientRect());
}

function click(event, menu, { selectedId, actionable }, setArmedFor, runAction) {
  const button = event.target.closest('[data-action]');
  const choice = menuClick(button && { ...button.dataset, disabled: button.disabled }, menu.dataset.target, { selectedId, actionable });
  if (choice === 'arm') setArmedFor(selectedId);
  if (choice !== 'run') return;
  hidePopoverSafe(menu);
  runAction(button.dataset.action, selectedId);
}

// The item menu (#item-menu) for the selected collection or folder, opened from a tree item's
// menu button, a right-click or Shift+F10 / ContextMenu. Delete takes two clicks. The menu closes
// when the selection changes, when it stops applying (a search hides the item) and while tabs are
// picked; closing it from inside returns focus to the tree.
export function useItemMenu({ treeRef, selectedId, actionable, picking, openItem, runAction }) {
  const menuRef = useRef(null);
  const anchorRef = useRef(null);
  const wasOpenForRef = useRef(null);
  const [armedFor, setArmedFor] = useState(null);
  const latest = useRef(null);
  latest.current = { selectedId, actionable };

  useEffect(() => {
    const menu = menuRef.current;
    if (!actionable || picking || menu.dataset.target !== selectedId) hidePopoverSafe(menu);
  }, [actionable, picking, selectedId]);

  useEffect(() => {
    const menu = menuRef.current;
    const onBeforeToggle = (event) => beforeToggle(event, menu, anchorRef.current, latest.current.selectedId);
    const onToggle = (event) => {
      if (event.newState !== 'closed') return;
      if (anchorRef.current && menu.contains(document.activeElement)) treeItemIn(treeRef.current, latest.current.selectedId)?.focus();
      anchorRef.current = null;
    };
    menu.addEventListener('beforetoggle', onBeforeToggle);
    menu.addEventListener('toggle', onToggle);
    return () => {
      menu.removeEventListener('beforetoggle', onBeforeToggle);
      menu.removeEventListener('toggle', onToggle);
    };
  }, [treeRef]);

  // Selects item `id` and opens its menu, focusing its first action with `focusFirst`.
  const show = useCallback(
    (id, placeOn, { focusFirst = false, afterRelease = false } = {}) => {
      flushSync(() => {
        openItem(id);
        setArmedFor(null);
      });
      showAt(id, placeOn, { afterRelease, focusFirst }, { menuRef, anchorRef, latest, treeRef });
    },
    [openItem, treeRef],
  );

  // A pointer press on a menu button closes an open menu before its click, so remember it was open.
  const pointerDown = useCallback((event) => {
    const menu = menuRef.current;
    wasOpenForRef.current = event.target.closest('.node-menu') && isOpen(menu) ? menu.dataset.target : null;
  }, []);

  const toggleFor = useCallback(
    (id, event) => {
      const wasOpenFor = wasOpenForRef.current;
      wasOpenForRef.current = null;
      toggle(id, event, menuRef.current, wasOpenFor, show);
    },
    [show],
  );

  const onClick = useCallback((event) => click(event, menuRef.current, latest.current, setArmedFor, runAction), [runAction]);

  return { menuRef, armedFor, show, pointerDown, toggle: toggleFor, click: onClick };
}
