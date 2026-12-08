import { Badge } from '@cloudflare/kumo/components/badge';
import { Button } from '@cloudflare/kumo/components/button';
import {
  Browsers,
  CaretRight,
  DotsThree,
  Folder,
  FolderPlus,
  LockSimple,
  Plus,
  Star,
} from '@phosphor-icons/react';

function TreeLevel({
  level,
  depth,
  selectedId,
  tabStopId,
  expanded,
  formatLabel,
}) {
  return (
    <>
      {level.folders.map((node) => {
        const { id, name } = node.folder;
        const hasChildren = node.folders.length + node.collections.length > 0;
        const isOpen = expanded.has(id);

        return (
          <li
            key={id}
            role="treeitem"
            data-id={id}
            style={{ '--depth': String(depth) }}
            tabIndex={id === tabStopId ? 0 : -1}
            aria-labelledby={`label-${id}`}
            aria-selected={id === selectedId ? 'true' : undefined}
            aria-expanded={hasChildren ? String(isOpen) : undefined}
            className="is-folder"
          >
            <div className="node" draggable data-drag="folder" data-drop="folder">
              <CaretRight
                size={13}
                weight="bold"
                className="icon chevron flex-none text-kumo-subtle"
                aria-hidden="true"
              />
              <Folder
                size={15}
                weight="duotone"
                className="icon kind flex-none text-kumo-brand"
                aria-hidden="true"
              />
              <Star
                size={14}
                weight="fill"
                className="icon star flex-none text-kumo-warning"
                aria-hidden="true"
                hidden
              />
              <span className="label min-w-0 flex-1 truncate text-sm text-kumo-default" id={`label-${id}`}>
                {name}
              </span>
              <LockSimple
                size={13}
                className="icon lock flex-none text-kumo-subtle"
                aria-hidden="true"
                hidden
              />
              <span className="count flex-none text-xs font-normal tabular-nums text-kumo-subtle">
                {node.tabCount}
              </span>
              <button
                className="node-menu icon-only inline-flex flex-none cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0.5 text-kumo-subtle transition-colors hover:bg-kumo-tint hover:text-kumo-default"
                type="button"
                tabIndex={-1}
                aria-label="More actions"
              >
                <DotsThree size={16} weight="bold" aria-hidden="true" />
              </button>
            </div>
            {hasChildren && isOpen ? (
              <ul role="group">
                <TreeLevel
                  level={node}
                  depth={depth + 1}
                  selectedId={selectedId}
                  tabStopId={tabStopId}
                  expanded={expanded}
                  formatLabel={formatLabel}
                />
              </ul>
            ) : null}
          </li>
        );
      })}
      {level.collections.map((c) => {
        const nodeTitle = [c.starred && 'Starred', c.locked && 'Locked'].filter(Boolean).join(', ') || undefined;

        return (
          <li
            key={c.id}
            role="treeitem"
            data-id={c.id}
            style={{ '--depth': String(depth) }}
            tabIndex={c.id === tabStopId ? 0 : -1}
            aria-labelledby={`label-${c.id}`}
            aria-selected={c.id === selectedId ? 'true' : undefined}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          >
            <div className="node" draggable data-drag="collection" data-drop="collection" title={nodeTitle}>
              <CaretRight
                size={13}
                weight="bold"
                className="icon chevron flex-none text-kumo-subtle"
                aria-hidden="true"
              />
              <Browsers
                size={15}
                className="icon kind flex-none text-kumo-subtle"
                aria-hidden="true"
              />
              <Star
                size={14}
                weight="fill"
                className="icon star flex-none text-kumo-warning"
                aria-hidden="true"
                hidden={!c.starred}
              />
              <span className="label min-w-0 flex-1 truncate text-sm text-kumo-default" id={`label-${c.id}`}>
                {formatLabel(c)}
              </span>
              <LockSimple
                size={13}
                className="icon lock flex-none text-kumo-subtle"
                aria-hidden="true"
                hidden={!c.locked}
              />
              <span className="count flex-none text-xs font-normal tabular-nums text-kumo-subtle">
                {c.tabs.length}
              </span>
              <button
                className="node-menu icon-only inline-flex flex-none cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0.5 text-kumo-subtle transition-colors hover:bg-kumo-tint hover:text-kumo-default"
                type="button"
                tabIndex={-1}
                aria-label="More actions"
              >
                <DotsThree size={16} weight="bold" aria-hidden="true" />
              </button>
            </div>
          </li>
        );
      })}
    </>
  );
}

export function SidebarTree({
  tree,
  treeRef,
  showAll,
  totalTabsText,
  selectedId,
  tabStopId,
  expanded,
  formatLabel,
  onShowAll,
  onNewFolder,
  onTreeClick,
  onTreePointerDown,
  onTreeContextMenu,
  onTreeKeyDown,
  onTreeFocus,
}) {
  return (
    <nav
      id="sidebar"
      className="app-sidebar flex flex-col gap-3 overflow-y-auto border-r border-kumo-hairline bg-kumo-elevated px-2.5 py-3"
      aria-label="Collections"
    >
      <div id="collections-zone" data-drop="sidebar" className="flex flex-1 flex-col rounded-lg">
        <div className="sidebar-head mb-1.5 flex items-center gap-1.5 pl-1.5">
          <h2 className="m-0 text-xs font-semibold tracking-wider text-kumo-subtle uppercase">
            <button
              id="show-all"
              type="button"
              aria-current={showAll ? 'true' : undefined}
              onClick={onShowAll}
              className={
                '-ml-1.5 cursor-pointer rounded-md border-0 px-1.5 py-0.5 text-xs font-semibold tracking-wider uppercase transition-colors ' +
                (showAll
                  ? 'bg-kumo-info-tint text-kumo-default'
                  : 'bg-transparent text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-default')
              }
            >
              Collections
            </button>
          </h2>
          <span id="total-tabs" className="count inline-flex items-center">
            <Badge variant="secondary" className="tabular-nums">
              {totalTabsText}
            </Badge>
          </span>
          <Button
            id="new-folder"
            variant="ghost"
            shape="square"
            size="xs"
            title="New folder"
            aria-label="New folder"
            icon={<FolderPlus size={15} aria-hidden="true" />}
            onClick={onNewFolder}
            className="ml-auto size-6! text-kumo-subtle hover:text-kumo-default"
          />
        </div>
        <ul
          id="tree"
          ref={treeRef}
          role="tree"
          aria-label="Collections and folders"
          onClick={onTreeClick}
          onPointerDown={onTreePointerDown}
          onContextMenu={onTreeContextMenu}
          onKeyDown={onTreeKeyDown}
          onFocus={onTreeFocus}
        >
          <TreeLevel
            level={tree}
            depth={0}
            selectedId={selectedId}
            tabStopId={tabStopId}
            expanded={expanded}
            formatLabel={formatLabel}
          />
        </ul>
        <p className="drop-hint my-2 items-center gap-1.5 rounded-lg border border-dashed border-kumo-line px-2.5 py-1.5 text-xs text-kumo-subtle">
          <Plus size={14} aria-hidden="true" />
          New collection
        </p>
      </div>
    </nav>
  );
}
