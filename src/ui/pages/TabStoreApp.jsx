import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@cloudflare/kumo/components/button';
import { Empty } from '@cloudflare/kumo/components/empty';
import { Input } from '@cloudflare/kumo/components/input';
import { Text } from '@cloudflare/kumo/components/text';
import { MagnifyingGlass, SlidersHorizontal, Tray, WarningCircle } from '@phosphor-icons/react';
import { currentWindowId, isFirefox, restoreCollectionDefault } from '../../lib/actions.js';
import { deleteTabs, newFolder, renameCollection, renameFolder, tabKey } from '../../lib/collections.js';
import { faviconSrc } from '../../lib/favicons.js';
import { api, updateCollection, updateTree } from '../../lib/store.js';
import { ALL, blankState, deletedTabsMessage, newFolderParentId, pageView } from '../../lib/tabstore-page.js';
import { CollectionCard } from '../components/CollectionCard.jsx';
import { FolderCard } from '../components/FolderCard.jsx';
import { ItemMenu, MoveItemMenu } from '../components/ItemMenu.jsx';
import { MoveDialog } from '../components/MoveDialog.jsx';
import { ReadFailure } from '../components/ReadFailure.jsx';
import { SelectionBar } from '../components/SelectionBar.jsx';
import { SidebarTree } from '../components/SidebarTree.jsx';
import { StatusToast } from '../components/StatusToast.jsx';
import { SyncUi } from '../components/SyncUi.jsx';
import { OptionsContent } from './OptionsApp.jsx';
import { editName, hidePopoverSafe } from '../dom.js';
import { copyCollections, dedupe, useItemActions } from '../hooks/useItemActions.js';
import { useItemMenu } from '../hooks/useItemMenu.js';
import { useMoveDialog } from '../hooks/useMoveDialog.js';
import { useDragAndDrop, useReorderKeys } from '../hooks/useMoves.js';
import { usePicking } from '../hooks/usePicking.js';
import { useSearch } from '../hooks/useSearch.js';
import { useSelectedItem } from '../hooks/useSelectedItem.js';
import { useStatus } from '../hooks/useStatus.js';
import { useTabMoveMenu } from '../hooks/useTabMoveMenu.js';
import { useTreeEvents } from '../hooks/useTreeEvents.js';
import { useUndoable } from '../hooks/useUndoable.js';

const extensionUrl = api.runtime.getURL('');
const privateWindow = isFirefox ? 'private window' : 'incognito window';

const closeMenus = () => document.querySelectorAll(':popover-open').forEach((menu) => menu.hidePopover());

const renameCollectionTo = (id, name) => updateCollection(id, (c) => renameCollection(c, name));

const renameFolderTo = (id, name) =>
  updateTree(({ folders }) => {
    const folder = folders.find((f) => f.id === id);
    const after = folder && renameFolder(folder, name);
    return { changedFolders: after && after !== folder ? [after] : [] };
  });

const removeTab = (applyDestructive, collection, tab) =>
  applyDestructive(({ collections }) => deleteTabs(collections, new Set([tabKey(collection.id, tab.id)])), {
    done: deletedTabsMessage,
  });

// Adds a folder where "New folder" puts it, shows it with the search cleared and starts naming it.
async function addFolder({ selectedId, collections, folders, loadTree, openItem }) {
  const folder = newFolder('New folder', newFolderParentId(selectedId, collections, folders));
  await updateTree(() => ({ changedFolders: [folder] }));
  const next = await loadTree();
  flushSync(() => openItem(folder.id, next));
  editName('.folder', folder.id);
}

export function TabStoreApp() {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const search = useSearch();
  const page = useSelectedItem();
  const { collections, folders, tree, selectedId, favicons, urlDisplay, loadTree, select } = page;
  const { status, show: showStatus, showUndo, clear: clearStatus, pause: pauseStatus, resume: resumeStatus, undo } = useStatus();
  const treeRef = useRef(null);
  const moveMenuRef = useRef(null);
  const pendingFocusRef = useRef(null);
  const latest = useRef(null);
  latest.current = { collections };

  const { query, folderNode, selectedItem, shown, actionable } = useMemo(
    () => pageView(collections, folders, tree, selectedId, search.query),
    [collections, folders, tree, selectedId, search.query],
  );
  const shownTabKeys = useMemo(() => shown.flatMap(({ collection, tabs }) => tabs.map((t) => tabKey(collection.id, t.id))), [shown]);
  const showAll = selectedId === ALL;

  const { clear: clearSearch } = search;
  const openItem = useCallback(
    (id, fresh) => {
      setOptionsOpen(false);
      clearSearch();
      select(id, fresh);
    },
    [clearSearch, select],
  );

  const applyDestructive = useUndoable({ selectedId, loadTree, select, showStatus, showUndo });
  const copy = useCallback((groups) => copyCollections(groups, showStatus), [showStatus]);
  const moveDialog = useMoveDialog({ collections, folders, tree, selectedId, loadTree, select });
  const picking = usePicking(shownTabKeys, collections, {
    disabled: optionsOpen,
    moveMenuRef,
    moveDialogRef: moveDialog.dialogRef,
    copy,
    applyDestructive,
    showStatus,
  });
  const runAction = useItemActions({
    collections,
    folders,
    setSelected: page.setSelected,
    applyDestructive,
    openMoveDialog: moveDialog.open,
    showStatus,
  });
  const menu = useItemMenu({ treeRef, selectedId, actionable, picking: picking.count > 0, openItem, runAction });
  const tabMove = useTabMoveMenu();
  const { menuRef: tabMoveMenuRef } = tabMove;
  const treeEvents = useTreeEvents(treeRef, pendingFocusRef, { ...page, query, menu, openItem });
  useDragAndDrop(treeRef, latest, showStatus);
  useReorderKeys(latest, pendingFocusRef);

  // The move menus list collections, so they close when the page changes under them.
  useEffect(() => {
    hidePopoverSafe(moveMenuRef.current);
    hidePopoverSafe(tabMoveMenuRef.current);
  }, [collections, folders, selectedId, query, tabMoveMenuRef]);

  useEffect(() => {
    window.addEventListener('resize', closeMenus);
    return () => window.removeEventListener('resize', closeMenus);
  }, []);

  useEffect(() => {
    if (!optionsOpen) return;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (event.target.matches?.('input, textarea, select')) return;
      if (document.querySelector(':popover-open') || document.querySelector('dialog[open]')) return;
      setOptionsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [optionsOpen]);

  const handleNewFolder = () => addFolder({ ...page, openItem });
  const handleRestoreCollection = async (id) => restoreCollectionDefault(id, await currentWindowId());
  const handleRemoveTab = useCallback((collection, tab) => removeTab(applyDestructive, collection, tab), [applyDestructive]);
  const getFaviconUrl = useCallback((url) => faviconSrc(url, { isFirefox, extensionUrl, cache: favicons }), [favicons]);
  const hasContent = collections.length + (showAll ? 0 : folders.length) > 0;
  const blank = blankState({ initialised: page.initialised, failed: page.failed, hasContent });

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
              ref={search.inputRef}
              type="search"
              placeholder="Search"
              aria-label="Search"
              aria-keyshortcuts="/"
              autoComplete="off"
              defaultValue={search.initial}
              onInput={(event) => {
                setOptionsOpen(false);
                search.setQuery(event.currentTarget.value);
              }}
              className="w-full min-w-0 pl-8"
            />
          </label>

          {!optionsOpen && (
            <SelectionBar
              picking={picking}
              collections={collections}
              moveMenuRef={moveMenuRef}
            />
          )}
        </div>

        <Button
          id="options"
          variant={optionsOpen ? 'secondary' : 'ghost'}
          shape="square"
          title="Options"
          aria-label="Options"
          aria-pressed={optionsOpen}
          icon={<SlidersHorizontal size={17} aria-hidden="true" />}
          onClick={() => setOptionsOpen((open) => !open)}
          className="justify-self-end"
        />
      </header>

      <div className="app-banners">
        {page.failed && blank !== 'failed' ? (
          <ReadFailure id="tabs-unread" message="Couldn’t read your saved tabs." onRetry={page.retry} />
        ) : null}
        <SyncUi onOpenOptions={() => setOptionsOpen(true)} />
      </div>

      <SidebarTree
        tree={tree}
        treeRef={treeRef}
        countKnown={blank !== 'failed'}
        showAll={showAll}
        selectedId={selectedId}
        tabStopId={page.tabStopId}
        expanded={page.expanded}
        onShowAll={() => openItem(ALL)}
        onNewFolder={handleNewFolder}
        {...treeEvents}
      />

      <main
        id="collections"
        className="app-main overflow-y-auto px-6 pt-4 pb-16"
        aria-live="polite"
        data-drop="new"
        hidden={optionsOpen}
      >
        {folderNode && !query ? (
          <FolderCard
            key={folderNode.folder.id}
            node={folderNode}
            onRename={renameFolderTo}
            onOpenFolder={openItem}
          />
        ) : null}
        {shown.map(({ collection, tabs }) => (
          <CollectionCard
            key={collection.id}
            collection={collection}
            tabs={tabs}
            pickedSet={picking.selected}
            hasSelection={picking.count > 0}
            urlDisplay={urlDisplay}
            getFaviconUrl={getFaviconUrl}
            onRename={renameCollectionTo}
            onRestore={handleRestoreCollection}
            onDedupe={(id) => dedupe(id, applyDestructive)}
            onRowClick={picking.clickTab}
            onMoveClick={tabMove.start}
            onRemoveClick={handleRemoveTab}
          />
        ))}
      </main>

      {optionsOpen ? (
        <section
          id="options-panel"
          aria-label="Options"
          className="app-main overflow-y-auto px-6 pt-4 pb-16"
        >
          <div className="mx-auto max-w-[48rem]">
            <OptionsContent onClose={() => setOptionsOpen(false)} />
          </div>
        </section>
      ) : (
        <div
          id="empty"
          className="app-main flex flex-col items-center justify-center p-8"
          hidden={!blank}
          data-drop="new"
        >
          {blank === 'failed' ? (
            <Empty
              size="base"
              className="max-w-md border-dashed bg-kumo-base/70"
              icon={<WarningCircle size={40} weight="light" className="text-kumo-danger" aria-hidden="true" />}
              title="Couldn’t read your saved tabs."
              contents={
                <Button id="retry-read" type="button" size="sm" onClick={page.retry}>
                  Retry
                </Button>
              }
            />
          ) : (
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
          )}
        </div>
      )}

      <StatusToast
        status={status}
        onUndo={undo}
        onPause={pauseStatus}
        onResume={resumeStatus}
        onDismiss={clearStatus}
      />

      <MoveItemMenu
        menuRef={tabMoveMenuRef}
        collections={collections}
        sourceCollectionId={tabMove.sourceId}
        onPickTarget={tabMove.moveTo}
      />

      <ItemMenu
        menuRef={menu.menuRef}
        selectedId={selectedId}
        selectedItem={selectedItem}
        isFolderSelected={Boolean(folderNode)}
        hasWindowsApi={Boolean(api.windows)}
        privateWindowLabel={privateWindow}
        armedFor={menu.armedFor}
        onActionClick={menu.click}
      />

      <MoveDialog
        dialogRef={moveDialog.dialogRef}
        selectRef={moveDialog.selectRef}
        state={moveDialog.state}
        onClose={moveDialog.close}
      />
    </div>
  );
}
