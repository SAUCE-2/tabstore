import { useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { hidePopoverSafe } from '../dom.js';
import { moveTabTo } from './useMoves.js';
import { usePlacedPopover } from './usePlacedPopover.js';

// The menu (#move-item-menu) that a saved tab's Move button opens, listing the other collections.
export function useTabMoveMenu() {
  const menuRef = useRef(null);
  const buttonRef = useRef(null);
  const moving = useRef(null);
  const [sourceId, setSourceId] = useState(null);
  usePlacedPopover(menuRef, buttonRef, 'left');

  // The Move button opens the menu itself (popovertarget); this says which tab it is for first.
  const start = useCallback((collection, tab, event) => {
    moving.current = { kind: 'tab', tabId: tab.id, collectionId: collection.id };
    buttonRef.current = event.currentTarget;
    flushSync(() => setSourceId(collection.id));
  }, []);

  const moveTo = useCallback((targetId) => {
    hidePopoverSafe(menuRef.current);
    moveTabTo(moving.current, targetId);
  }, []);

  return { menuRef, sourceId, start, moveTo };
}
