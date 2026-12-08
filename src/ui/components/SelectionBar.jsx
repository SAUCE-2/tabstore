import { useRef } from 'react';
import { Button } from '@cloudflare/kumo/components/button';
import { ArrowBendUpRight, ArrowSquareOut, CaretDown, Copy, Trash, X } from '@phosphor-icons/react';
import { usePlacedPopover } from '../hooks/usePlacedPopover.js';
import { BulkMoveMenu } from './ItemMenu.jsx';

// What to do with the picked tabs, from usePicking.
export function SelectionBar({ picking, collections, moveMenuRef }) {
  const { count, editable, armed } = picking;
  const moveButtonRef = useRef(null);
  usePlacedPopover(moveMenuRef, moveButtonRef);
  return (
    <div
      id="selection-bar"
      role="group"
      aria-label="Selected tabs"
      hidden={count === 0}
      className="flex min-w-0 flex-wrap items-center gap-2"
    >
      <span id="selection-count" className="text-sm whitespace-nowrap text-kumo-subtle tabular-nums">
        {`${count} selected`}
      </span>
      <Button id="open-selected" variant="primary" icon={<ArrowSquareOut size={16} aria-hidden="true" />} onClick={picking.open}>
        Open
      </Button>
      <Button
        id="move-selected"
        ref={moveButtonRef}
        variant="secondary"
        popoverTarget="move-menu"
        disabled={!editable}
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
        onClick={picking.copy}
      />
      <Button
        id="delete-selected"
        variant={armed ? 'destructive' : 'secondary-destructive'}
        className="danger"
        disabled={!editable}
        data-armed={armed ? '' : undefined}
        icon={<Trash size={16} aria-hidden="true" />}
        onClick={picking.remove}
      >
        <span className="label">{armed ? 'Confirm delete' : 'Delete'}</span>
      </Button>
      <Button
        id="clear-selection"
        variant="ghost"
        shape="square"
        title="Clear selection (Esc)"
        aria-label="Clear selection"
        icon={<X size={16} aria-hidden="true" />}
        onClick={picking.clear}
      />
      <BulkMoveMenu
        menuRef={moveMenuRef}
        collections={collections}
        pickedSet={picking.selected}
        onPickTarget={picking.moveTo}
      />
    </div>
  );
}
