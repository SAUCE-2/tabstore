// Sync banner and side-by-side conflict resolution dialogue for the TabStore page.

import { useEffect, useRef, useState } from 'react';
import { Badge } from '@cloudflare/kumo/components/badge';
import { Button } from '@cloudflare/kumo/components/button';
import { LayerCard } from '@cloudflare/kumo/components/layer-card';
import { Text } from '@cloudflare/kumo/components/text';
import { Warning, WarningCircle, X } from '@phosphor-icons/react';
import { folderPath } from '../../lib/collections.js';
import { api, getTree, onStorageChanged, touchesTree } from '../../lib/store.js';
import { recordKind } from '../../lib/sync-plan.js';
import {
  SYNC_CONFLICTS_KEY,
  SYNC_STATUS_KEY,
  getSyncConflicts,
  getSyncStatus,
  resolveConflict,
  syncNow,
} from '../../lib/sync.js';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const label = (collection) =>
  collection?.name || (collection?.createdAt ? dateFormat.format(collection.createdAt) : 'Deleted');

function folderLocation(parentId, folders) {
  if (!parentId) return 'Top level';
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parent = byId.get(parentId);
  if (!parent) return 'Top level';
  return [...folderPath(folders, parent.id), parent.id]
    .map((id) => byId.get(id)?.name)
    .filter(Boolean)
    .join(' / ');
}

function conflictBannerText(entries) {
  let collections = 0;
  let folders = 0;
  for (const conflict of entries) {
    if (recordKind(conflict.key) === 'folder') folders += 1;
    else collections += 1;
  }
  const parts = [];
  if (collections) parts.push(plural(collections, 'collection'));
  if (folders) parts.push(plural(folders, 'folder'));
  return `${parts.join(' and ')} paused with a sync conflict.`;
}

function FolderSide({ heading, badgeVariant, folder, folders }) {
  return (
    <div className="conflict-side min-w-0 rounded-md bg-kumo-elevated p-3 ring-1 ring-kumo-hairline">
      <h4 className="mb-1.5">
        <Badge variant={badgeVariant}>{heading}</Badge>
      </h4>
      <Text as="p" size="sm" bold DANGEROUS_className="conflict-meta mb-1">
        {`${folder?.name || 'Deleted'} · Folder`}
      </Text>
      <Text as="p" variant="secondary" size="xs" DANGEROUS_className="conflict-location">
        {folderLocation(folder?.parentId, folders)}
      </Text>
    </div>
  );
}

function CollectionSide({ heading, badgeVariant, collection, showLocation, folders }) {
  const tabs = collection?.tabs ?? [];
  return (
    <div className="conflict-side min-w-0 rounded-md bg-kumo-elevated p-3 ring-1 ring-kumo-hairline">
      <h4 className="mb-1.5">
        <Badge variant={badgeVariant}>{heading}</Badge>
      </h4>
      <Text as="p" size="sm" bold DANGEROUS_className="conflict-meta mb-1.5">
        {`${label(collection)} · ${plural(tabs.length, 'tab')}`}
      </Text>
      {showLocation && (
        <Text as="p" variant="secondary" size="xs" DANGEROUS_className="conflict-location mb-2">
          {folderLocation(collection?.folderId, folders)}
        </Text>
      )}
      <ul className="conflict-tabs m-0 max-h-56 list-none overflow-y-auto p-0 text-xs">
        {tabs.map((tab, index) => (
          <li
            key={tab.id ?? `${tab.url}-${index}`}
            className="flex flex-col border-t border-kumo-hairline py-1.5"
          >
            <span className="conflict-title truncate text-kumo-default">
              {tab.title || tab.url}
            </span>
            <span className="conflict-url truncate text-kumo-subtle">
              {tab.url}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConflictColumns({ conflict, folders }) {
  if (recordKind(conflict.key) === 'folder') {
    return (
      <div className="conflict-columns grid grid-cols-[repeat(auto-fit,minmax(18rem,1fr))] gap-4">
        <FolderSide heading="This browser" badgeVariant="info" folder={conflict.local} folders={folders} />
        <FolderSide heading="Other browser" badgeVariant="secondary" folder={conflict.remote} folders={folders} />
      </div>
    );
  }
  const showLocation = (conflict.local?.folderId ?? null) !== (conflict.remote?.folderId ?? null);
  return (
    <div className="conflict-columns grid grid-cols-[repeat(auto-fit,minmax(18rem,1fr))] gap-4">
      <CollectionSide
        heading="This browser"
        badgeVariant="info"
        collection={conflict.local}
        showLocation={showLocation}
        folders={folders}
      />
      <CollectionSide
        heading="Other browser"
        badgeVariant="secondary"
        collection={conflict.remote}
        showLocation={showLocation}
        folders={folders}
      />
    </div>
  );
}

export function SyncUi() {
  const [conflicts, setConflicts] = useState({});
  const [status, setStatus] = useState({});
  const [folders, setFolders] = useState([]);
  const [resolvingKeys, setResolvingKeys] = useState(() => new Set());
  const dialogRef = useRef(null);
  const hasConflictsRef = useRef(false);

  const entries = Object.values(conflicts);
  const hasConflicts = entries.length > 0;
  const hasError = !hasConflicts && status.state === 'error' && Boolean(status.error);

  useEffect(() => {
    let active = true;
    let seq = 0;

    async function refresh() {
      const id = ++seq;
      try {
        const [nextConflicts, nextStatus, tree] = await Promise.all([
          getSyncConflicts(),
          getSyncStatus(),
          getTree(),
        ]);
        if (!active || id !== seq) return;
        hasConflictsRef.current = Object.keys(nextConflicts).length > 0;
        setConflicts(nextConflicts);
        setStatus(nextStatus);
        setFolders(tree.folders);
        setResolvingKeys((prev) => {
          if (!prev.size) return prev;
          const next = new Set([...prev].filter((k) => k in nextConflicts));
          return next.size === prev.size ? prev : next;
        });
      } catch {
        // Ignore transient storage read failures on teardown.
      }
    }

    const unsubscribe = onStorageChanged((changes) => {
      if (!active) return;
      if (
        changes[SYNC_CONFLICTS_KEY] ||
        changes[SYNC_STATUS_KEY] ||
        (hasConflictsRef.current && touchesTree(changes))
      ) {
        refresh();
      }
    });

    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!entries.length && dialogRef.current?.open) {
      dialogRef.current.close();
    }
  }, [entries.length]);

  function openConflictsDialog() {
    if (!dialogRef.current?.open) {
      dialogRef.current?.showModal();
    }
  }

  async function handleResolve(key, choice) {
    setResolvingKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    try {
      await resolveConflict(key, choice);
    } finally {
      setResolvingKeys((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }

  return (
    <>
      <div
        id="sync-banner"
        role="alert"
        hidden={!hasConflicts && !hasError}
        className={[
          'app-banner sync-banner flex flex-wrap items-center gap-3 border-b border-kumo-line px-4 py-2 text-sm',
          hasError ? 'is-error bg-kumo-danger-tint' : 'bg-kumo-warning-tint',
        ].join(' ')}
      >
        {hasConflicts ? (
          <>
            <Warning size={16} weight="fill" className="shrink-0 text-kumo-warning" aria-hidden="true" />
            <Text as="span" size="sm" DANGEROUS_className="flex-1 text-kumo-default">
              {conflictBannerText(entries)}
            </Text>
            <Button
              id="open-conflicts"
              type="button"
              variant="primary"
              size="sm"
              onClick={openConflictsDialog}
            >
              Resolve conflicts
            </Button>
          </>
        ) : hasError ? (
          <>
            <WarningCircle size={16} weight="fill" className="shrink-0 text-kumo-danger" aria-hidden="true" />
            <Text as="span" variant="error" size="sm" DANGEROUS_className="flex-1">
              {`Sync error: ${status.error}`}
            </Text>
            <div className="flex items-center gap-2">
              <Button id="retry-sync" type="button" size="sm" onClick={() => syncNow()}>
                Retry
              </Button>
              <Button id="sync-options" type="button" size="sm" onClick={() => api.runtime.openOptionsPage()}>
                Options
              </Button>
            </div>
          </>
        ) : null}
      </div>

      <dialog
        ref={dialogRef}
        id="conflict-dialog"
        className="kumo-dialog conflict-dialog m-auto w-[min(56rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-y-auto"
        aria-labelledby="conflict-dialog-title"
      >
        <div className="conflict-dialog-head mb-4 flex items-center justify-between gap-3">
          <Text variant="heading" as="h2" id="conflict-dialog-title">
            Resolve sync conflicts
          </Text>
          <Button
            type="button"
            className="conflict-close"
            variant="ghost"
            size="sm"
            icon={<X size={14} aria-hidden="true" />}
            aria-label="Close"
            onClick={() => dialogRef.current?.close()}
          >
            Close
          </Button>
        </div>

        <div id="conflict-list" className="conflict-list flex flex-col gap-4">
          {entries.map((conflict) => {
            const resolving = resolvingKeys.has(conflict.key);
            return (
              <LayerCard
                key={conflict.key}
                render={<section />}
                className="conflict-item flex flex-col gap-3 rounded-lg p-4"
                data-key={conflict.key}
              >
                <ConflictColumns conflict={conflict} folders={folders} />
                <div className="row conflict-actions flex flex-wrap justify-end gap-2 border-t border-kumo-hairline pt-3">
                  <Button
                    type="button"
                    size="sm"
                    data-choice="local"
                    disabled={resolving}
                    onClick={() => handleResolve(conflict.key, 'local')}
                  >
                    Keep this browser’s
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    data-choice="remote"
                    disabled={resolving}
                    onClick={() => handleResolve(conflict.key, 'remote')}
                  >
                    Keep the other
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    data-choice="both"
                    disabled={resolving}
                    onClick={() => handleResolve(conflict.key, 'both')}
                  >
                    Keep both
                  </Button>
                </div>
              </LayerCard>
            );
          })}
        </div>
      </dialog>
    </>
  );
}
