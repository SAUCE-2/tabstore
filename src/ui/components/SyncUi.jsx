// Sync banner and side-by-side conflict resolution dialogue for the TabStore page.

import { useEffect, useRef, useState } from 'react';
import { Badge } from '@cloudflare/kumo/components/badge';
import { Button } from '@cloudflare/kumo/components/button';
import { LayerCard } from '@cloudflare/kumo/components/layer-card';
import { Text } from '@cloudflare/kumo/components/text';
import { Warning, WarningCircle, X } from '@phosphor-icons/react';
import { getTree, onStorageChanged, touchesTree } from '../../lib/store.js';
import {
  SYNC_CONFLICTS_KEY,
  SYNC_STATUS_KEY,
  getSyncConflicts,
  getSyncStatus,
  resolveConflict,
  syncNow,
} from '../../lib/sync.js';
import { conflictId, recordKind } from '../../lib/sync-plan.js';
import { conflictSides, syncBanner } from '../../lib/sync-view.js';

const CHOICES = [
  { choice: 'local', label: 'Keep this browser’s' },
  { choice: 'remote', label: 'Keep the other' },
  { choice: 'both', label: 'Keep both', variant: 'primary' },
];

// The paused conflicts, the sync status and the folders (which only conflicts show, so tree
// changes are read only while there are some), kept up to date with storage.
function useSyncState() {
  const [state, setState] = useState({ conflicts: {}, status: {}, folders: [] });
  const hasConflictsRef = useRef(false);

  useEffect(() => {
    let active = true;
    let seq = 0;

    async function refresh() {
      const id = ++seq;
      try {
        const [conflicts, status, tree] = await Promise.all([getSyncConflicts(), getSyncStatus(), getTree()]);
        if (!active || id !== seq) return;
        hasConflictsRef.current = Object.keys(conflicts).length > 0;
        setState({ conflicts, status, folders: tree.folders });
      } catch {
        // Ignore transient storage read failures on teardown.
      }
    }

    const unsubscribe = onStorageChanged((changes) => {
      if (changes[SYNC_CONFLICTS_KEY] || changes[SYNC_STATUS_KEY] || (hasConflictsRef.current && touchesTree(changes))) refresh();
    });
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return state;
}

function SyncBanner({ banner, onOpenConflicts, onOpenOptions }) {
  const isError = banner?.kind === 'error';
  return (
    <div
      id="sync-banner"
      role="alert"
      hidden={!banner}
      className={[
        'app-banner sync-banner flex flex-wrap items-center gap-3 border-b border-kumo-line px-4 py-2 text-sm',
        isError ? 'is-error bg-kumo-danger-tint' : 'bg-kumo-warning-tint',
      ].join(' ')}
    >
      {banner?.kind === 'conflicts' && (
        <>
          <Warning size={16} weight="fill" className="shrink-0 text-kumo-warning" aria-hidden="true" />
          <Text as="span" size="sm" DANGEROUS_className="flex-1 text-kumo-default">
            {banner.text}
          </Text>
          <Button id="open-conflicts" type="button" variant="primary" size="sm" onClick={onOpenConflicts}>
            Resolve conflicts
          </Button>
        </>
      )}
      {isError && (
        <>
          <WarningCircle size={16} weight="fill" className="shrink-0 text-kumo-danger" aria-hidden="true" />
          <Text as="span" variant="error" size="sm" DANGEROUS_className="flex-1">
            {banner.text}
          </Text>
          <div className="flex items-center gap-2">
            <Button id="retry-sync" type="button" size="sm" onClick={() => syncNow()}>
              Retry
            </Button>
            <Button id="sync-options" type="button" size="sm" onClick={onOpenOptions}>
              Options
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// One copy of a paused record (see conflictSides).
function ConflictSide({ heading, badgeVariant, side }) {
  return (
    <div className="conflict-side min-w-0 rounded-md bg-kumo-elevated p-3 ring-1 ring-kumo-hairline">
      <h4 className="mb-1.5">
        <Badge variant={badgeVariant}>{heading}</Badge>
      </h4>
      <Text as="p" size="sm" bold DANGEROUS_className={side.tabs || side.details?.length ? 'conflict-meta mb-1.5' : 'conflict-meta mb-1'}>
        {side.title}
      </Text>
      {side.location && (
        <Text as="p" variant="secondary" size="xs" DANGEROUS_className={side.tabs ? 'conflict-location mb-2' : 'conflict-location'}>
          {side.location}
        </Text>
      )}
      {side.tabs && (
        <ul className="conflict-tabs m-0 max-h-56 list-none overflow-y-auto p-0 text-xs">
          {side.tabs.map((tab, index) => (
            <li key={tab.id ?? `${tab.url}-${index}`} className="flex flex-col border-t border-kumo-hairline py-1.5">
              <span className="conflict-title truncate text-kumo-default">{tab.title || tab.url}</span>
              <span className="conflict-url truncate text-kumo-subtle">{tab.url}</span>
            </li>
          ))}
        </ul>
      )}
      {side.details?.length > 0 && (
        <ul className="conflict-details m-0 max-h-56 list-none overflow-y-auto p-0 text-xs">
          {side.details.map(({ label, value }) => (
            <li key={label} className="flex flex-col border-t border-kumo-hairline py-1.5">
              <span className="conflict-detail-label text-kumo-subtle">{label}</span>
              <span className="conflict-detail-value text-kumo-default">{value}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// `changed`: a choice was made for an earlier conflict on this record, and not applied to this one.
function ConflictItem({ conflict, folders, resolving, changed, onResolve }) {
  const { local, remote } = conflictSides(conflict, folders);
  const choices = recordKind(conflict.key) === 'settings' ? CHOICES.filter((c) => c.choice !== 'both') : CHOICES;
  return (
    <LayerCard render={<section />} className="conflict-item flex flex-col gap-3 rounded-lg p-4" data-key={conflict.key}>
      <div className="conflict-columns grid grid-cols-[repeat(auto-fit,minmax(18rem,1fr))] gap-4">
        <ConflictSide heading="This browser" badgeVariant="info" side={local} />
        <ConflictSide heading="Other browser" badgeVariant="secondary" side={remote} />
      </div>
      {changed && (
        <Text as="p" variant="error" size="sm" role="alert" DANGEROUS_className="conflict-changed">
          This conflict changed before your choice was applied. Choose again.
        </Text>
      )}
      <div className="row conflict-actions flex flex-wrap justify-end gap-2 border-t border-kumo-hairline pt-3">
        {choices.map(({ choice, label, variant }) => (
          <Button key={choice} type="button" variant={variant} size="sm" data-choice={choice} disabled={resolving} onClick={() => onResolve(conflict, choice)}>
            {label}
          </Button>
        ))}
      </div>
    </LayerCard>
  );
}

function ConflictDialog({ dialogRef, entries, folders }) {
  // Ids of the conflicts being resolved, and of those that replaced one a choice was made for.
  const [resolving, setResolving] = useState(() => new Set());
  const [changed, setChanged] = useState(() => new Set());
  const seen = useRef(new Set());

  useEffect(() => {
    if (!entries.length && dialogRef.current?.open) dialogRef.current.close();
  }, [dialogRef, entries.length]);

  // Opens the dialogue once for each conflict that replaced the one a choice was made for, waiting for
  // any other open dialogue to close. Close events don't bubble, so they are captured.
  useEffect(() => {
    const showChanged = () => {
      const unseen = entries.map(conflictId).filter((id) => changed.has(id) && !seen.current.has(id));
      if (!unseen.length || document.querySelector('dialog[open]:not(#conflict-dialog)')) return;
      if (!dialogRef.current.open) dialogRef.current.showModal();
      for (const id of unseen) seen.current.add(id);
    };
    showChanged();
    document.addEventListener('close', showChanged, true);
    return () => document.removeEventListener('close', showChanged, true);
  }, [dialogRef, entries, changed]);

  async function handleResolve(conflict, choice) {
    const id = conflictId(conflict);
    setResolving((prev) => new Set(prev).add(id));
    try {
      const { current } = await resolveConflict(conflict, choice);
      if (current) setChanged((prev) => new Set(prev).add(conflictId(current)));
    } finally {
      setResolving((prev) => new Set([...prev].filter((at) => at !== id)));
    }
  }

  return (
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
        {entries.map((conflict) => (
          <ConflictItem
            key={conflict.key}
            conflict={conflict}
            folders={folders}
            resolving={resolving.has(conflictId(conflict))}
            changed={changed.has(conflictId(conflict))}
            onResolve={handleResolve}
          />
        ))}
      </div>
    </dialog>
  );
}

export function SyncUi({ onOpenOptions }) {
  const { conflicts, status, folders } = useSyncState();
  const dialogRef = useRef(null);
  const entries = Object.values(conflicts);

  function openConflicts() {
    if (!dialogRef.current?.open) dialogRef.current?.showModal();
  }

  return (
    <>
      <SyncBanner banner={syncBanner(entries, status)} onOpenConflicts={openConflicts} onOpenOptions={onOpenOptions} />
      <ConflictDialog dialogRef={dialogRef} entries={entries} folders={folders} />
    </>
  );
}
