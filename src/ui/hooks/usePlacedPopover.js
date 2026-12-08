import { useEffect } from 'react';
import { placePopover } from '../dom.js';

// Places the popover in `menuRef` beside the element in `anchorRef` each time it opens.
export function usePlacedPopover(menuRef, anchorRef, align) {
  useEffect(() => {
    const menu = menuRef.current;
    const onBeforeToggle = (event) => {
      if (event.newState === 'open' && anchorRef.current) placePopover(menu, anchorRef.current, align);
    };
    menu.addEventListener('beforetoggle', onBeforeToggle);
    return () => menu.removeEventListener('beforetoggle', onBeforeToggle);
  }, [menuRef, anchorRef, align]);
}
