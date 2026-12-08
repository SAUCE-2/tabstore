import { keepInside, popoverPosition } from '../lib/popover.js';

// The sidebar tree item for this id, or null.
export const treeItemIn = (tree, id) => (id ? tree?.querySelector(`[role="treeitem"][data-id="${CSS.escape(id)}"]`) : null);

export function hidePopoverSafe(el) {
  if (el?.matches?.(':popover-open')) el.hidePopover();
}

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

// Puts a menu beside the element (or { getBoundingClientRect }) that opens it.
export function placePopover(popover, anchor, align) {
  Object.assign(popover.style, popoverPosition(anchor.getBoundingClientRect(), viewport(), align));
}

// Shows a placed menu, moved left if it would stick out of the window.
export function showPopoverInside(popover) {
  popover.showPopover();
  const left = keepInside(popover.getBoundingClientRect(), window.innerWidth);
  if (left) popover.style.left = left;
}

// Focuses and selects the name field of the collection or folder with this id in the main pane.
export function editName(selector, id) {
  const input = document.querySelector(`#collections ${selector}[data-id="${CSS.escape(id)}"] .name`);
  input?.focus();
  input?.select();
}
