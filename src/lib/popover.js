// Where the TabStore page's menus open. Pure functions over boxes ({ top, bottom, left, right }),
// no browser APIs. Menus are at most 240px wide and keep 8px from the window's edges.

// The menu's top, bottom, maxHeight, left and right styles beside the box that opened it: below
// it when there is room (or more room than above), else above; aligned with the box's right edge,
// or from its left edge with align 'left' or when that would leave the window.
export function popoverPosition(box, { width, height }, align = 'right') {
  const below = height - box.bottom > 200 || box.top < height - box.bottom;
  const vertical = below
    ? { top: `${box.bottom + 4}px`, bottom: 'auto', maxHeight: `${height - box.bottom - 12}px` }
    : { top: 'auto', bottom: `${height - box.top + 4}px`, maxHeight: `${box.top - 12}px` };
  const horizontal =
    align === 'right' && box.right >= Math.min(width - 8, 240)
      ? { left: '', right: `${Math.max(8, width - box.right)}px` }
      : { left: `${Math.max(8, Math.min(box.left, width - 240))}px`, right: '' };
  return { ...vertical, ...horizontal };
}

// The left style that brings an open menu back inside the window, or null when it fits.
export function keepInside(menuBox, width) {
  const overflow = menuBox.right - (width - 8);
  return overflow > 0 ? `${Math.max(8, menuBox.left - overflow)}px` : null;
}
