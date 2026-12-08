import {
  AppWindow,
  ArrowBendUpRight,
  ArrowSquareOut,
  Copy,
  CopySimple,
  LockSimple,
  LockSimpleOpen,
  PencilSimple,
  Plus,
  Star,
  Trash,
} from '@phosphor-icons/react';

export function ItemMenu({
  menuRef,
  selectedId,
  selectedItem,
  isFolderSelected,
  hasWindowsApi,
  privateWindowLabel,
  armedFor,
  onActionClick,
}) {
  const isLocked = Boolean(selectedItem?.locked);
  const isStarred = Boolean(selectedItem?.starred);
  const isArmed = Boolean(armedFor && armedFor === selectedId);

  return (
    <div
      id="item-menu"
      ref={menuRef}
      className="menu kumo-menu"
      popover="auto"
      aria-label="Item actions"
      onClick={onActionClick}
    >
      <button type="button" data-action="restore-here" data-for="collection" hidden={isFolderSelected}>
        <ArrowSquareOut size={15} className="icon flex-none" aria-hidden="true" />
        Restore in this window
      </button>
      <button
        type="button"
        data-action="restore-new-window"
        data-for="collection"
        hidden={isFolderSelected || !hasWindowsApi}
      >
        <AppWindow size={15} className="icon flex-none" aria-hidden="true" />
        Restore in a new window
      </button>
      <button
        type="button"
        data-action="restore-private-window"
        data-for="collection"
        hidden={isFolderSelected || !hasWindowsApi}
      >
        <AppWindow size={15} className="icon flex-none" aria-hidden="true" />
        <span className="label">{`Restore in a new ${privateWindowLabel}`}</span>
      </button>
      <button type="button" data-action="copy" data-for="collection" hidden={isFolderSelected}>
        <Copy size={15} className="icon flex-none" aria-hidden="true" />
        Copy links
      </button>
      <hr data-for="collection" hidden={isFolderSelected} />
      <button type="button" data-action="star" data-for="collection" hidden={isFolderSelected}>
        <Star size={15} className="icon flex-none" aria-hidden="true" />
        <span className="label">{isStarred ? 'Unstar' : 'Star'}</span>
      </button>
      <button type="button" data-action="lock" data-for="collection" hidden={isFolderSelected}>
        {isLocked ? (
          <LockSimpleOpen size={15} className="icon flex-none" aria-hidden="true" />
        ) : (
          <LockSimple size={15} className="icon flex-none" aria-hidden="true" />
        )}
        <span className="label">{isLocked ? 'Unlock' : 'Lock'}</span>
      </button>
      <button type="button" data-action="rename" disabled={isLocked}>
        <PencilSimple size={15} className="icon flex-none" aria-hidden="true" />
        Rename
      </button>
      <button type="button" data-action="move">
        <ArrowBendUpRight size={15} className="icon flex-none" aria-hidden="true" />
        Move to…
      </button>
      <button
        type="button"
        data-action="dedupe"
        data-for="collection"
        hidden={isFolderSelected}
        disabled={isLocked}
      >
        <CopySimple size={15} className="icon flex-none" aria-hidden="true" />
        Remove duplicates
      </button>
      <button
        type="button"
        data-action="delete"
        className="danger"
        disabled={isLocked}
        data-armed-for={isArmed ? selectedId : undefined}
      >
        <Trash size={15} className="icon flex-none" aria-hidden="true" />
        <span className="label">{isArmed ? 'Confirm delete' : 'Delete'}</span>
      </button>
    </div>
  );
}

export function MoveItemMenu({ menuRef, collections, sourceCollectionId, formatLabel, onPickTarget }) {
  const targets = sourceCollectionId ? collections.filter((c) => c.id !== sourceCollectionId) : [];

  return (
    <div
      id="move-item-menu"
      ref={menuRef}
      className="menu kumo-menu"
      popover="auto"
      aria-label="Move to collection"
      onClick={(event) => {
        const button = event.target.closest('button[data-to]');
        if (!button || button.disabled) return;
        onPickTarget(button.dataset.to || null);
      }}
    >
      {targets.map((c) => (
        <button key={c.id} type="button" data-to={c.id} disabled={Boolean(c.locked)}>
          {c.locked ? (
            <LockSimple size={15} className="icon flex-none" aria-hidden="true" />
          ) : (
            <ArrowBendUpRight size={15} className="icon flex-none" aria-hidden="true" />
          )}
          <span className="label">{formatLabel(c)}</span>
        </button>
      ))}
      <button type="button" data-to="">
        <Plus size={15} className="icon flex-none" aria-hidden="true" />
        <span className="label">New collection</span>
      </button>
    </div>
  );
}

export function BulkMoveMenu({ menuRef, collections, pickedSet, formatLabel, onPickTarget }) {
  return (
    <div
      id="move-menu"
      ref={menuRef}
      className="menu kumo-menu"
      popover="auto"
      aria-label="Move to collection"
      onClick={(event) => {
        const button = event.target.closest('button[data-target]');
        if (!button || button.disabled) return;
        onPickTarget(button.dataset.target || null);
      }}
    >
      <button type="button" data-target="">
        <Plus size={15} className="icon flex-none" aria-hidden="true" />
        <span className="label">New collection</span>
      </button>
      <hr />
      {collections.map((c) => {
        const alreadyHasAll = pickedSet.size > 0 && [...pickedSet].every((id) => c.tabs.some((t) => t.id === id));
        return (
          <button key={c.id} type="button" data-target={c.id} disabled={Boolean(c.locked) || alreadyHasAll}>
            {c.locked ? (
              <LockSimple size={15} className="icon flex-none" aria-hidden="true" />
            ) : (
              <ArrowBendUpRight size={15} className="icon flex-none" aria-hidden="true" />
            )}
            <span className="label">{formatLabel(c)}</span>
          </button>
        );
      })}
    </div>
  );
}
