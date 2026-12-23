import { useEffect, useRef, useState } from 'react';
import { Badge } from '@cloudflare/kumo/components/badge';
import { Button } from '@cloudflare/kumo/components/button';
import { ArrowSquareOut, LockSimple, StackMinus } from '@phosphor-icons/react';
import { tabKey } from '../../lib/collections.js';
import { plural, savedAt } from '../../lib/tabstore-page.js';
import { TabRow } from './TabRow.jsx';

export function CollectionCard({
  collection,
  tabs,
  pickedSet,
  hasSelection,
  urlDisplay,
  getFaviconUrl,
  onRename,
  onRestore,
  onDedupe,
  onRowClick,
  onMoveClick,
  onRemoveClick,
}) {
  const [name, setName] = useState(collection.name);
  const inputRef = useRef(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (collection.locked || document.activeElement !== inputRef.current) {
      dirtyRef.current = false;
      setName(collection.name);
    }
  }, [collection.name, collection.locked]);

  const commit = (value) => {
    if (collection.locked) {
      dirtyRef.current = false;
      setName(collection.name);
      return;
    }
    if (!dirtyRef.current) {
      setName(collection.name);
      return;
    }
    dirtyRef.current = false;
    onRename(collection.id, value);
  };

  return (
    <section
      data-id={collection.id}
      data-drop="tabs"
      className={
        'collection mb-4 rounded-xl bg-kumo-base px-4 py-3 ring-1 ring-kumo-line ' +
        (collection.locked ? 'locked' : '')
      }
    >
      <div className="collection-head flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          className={
            'name min-w-0 flex-[1_1_12rem] rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-kumo-default outline-none transition-colors ' +
            (collection.locked
              ? 'cursor-default'
              : 'hover:border-kumo-line focus:border-kumo-focus focus:bg-kumo-control')
          }
          aria-label="Collection name"
          maxLength={200}
          readOnly={Boolean(collection.locked)}
          placeholder={savedAt(collection)}
          value={name}
          onChange={(event) => {
            dirtyRef.current = true;
            setName(event.target.value);
          }}
          onBlur={(event) => commit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            commit(event.currentTarget.value);
            event.currentTarget.blur();
          }}
        />
        <span className="locked-badge" hidden={!collection.locked}>
          <Badge variant="secondary" icon={<LockSimple aria-hidden="true" />}>
            Locked
          </Badge>
        </span>
        <span className="count flex-none text-xs tabular-nums text-kumo-subtle">{plural(collection.tabs.length, 'tab')}</span>
        <div className="ml-auto flex flex-none items-center gap-1.5" hidden={hasSelection}>
          <Button
            className="collection-dedupe"
            variant="secondary"
            size="sm"
            shape="square"
            title="Remove duplicates"
            aria-label="Remove duplicates"
            icon={<StackMinus size={15} aria-hidden="true" />}
            disabled={Boolean(collection.locked)}
            onClick={() => {
              if (!collection.locked) onDedupe(collection.id);
            }}
          />
          <Button
            className="collection-restore"
            variant="primary"
            size="sm"
            icon={<ArrowSquareOut size={15} aria-hidden="true" />}
            onClick={() => onRestore(collection.id)}
          >
            Restore tabs
          </Button>
        </div>
      </div>
      <ul className="tabs mt-2 list-none space-y-0.5 p-0">
        {tabs.map((tab) => (
          <TabRow
            key={tab.id}
            collection={collection}
            tab={tab}
            locked={Boolean(collection.locked)}
            picked={pickedSet.has(tabKey(collection.id, tab.id))}
            urlDisplay={urlDisplay}
            faviconUrl={getFaviconUrl(tab.url)}
            onRowClick={onRowClick}
            onMoveClick={onMoveClick}
            onRemoveClick={onRemoveClick}
          />
        ))}
      </ul>
    </section>
  );
}
