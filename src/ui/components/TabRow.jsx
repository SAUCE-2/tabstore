import { memo } from 'react';
import { ArrowBendUpRight, X } from '@phosphor-icons/react';
import { formatUrl } from '../../lib/collections.js';
import { Favicon } from './Favicon.jsx';
import { NativeCheckbox } from './Controls.jsx';

export const TabRow = memo(function TabRow({
  collection,
  tab,
  locked,
  picked,
  urlDisplay,
  faviconUrl,
  onRowClick,
  onMoveClick,
  onRemoveClick,
}) {
  const title = tab.title || tab.url;

  return (
    <li
      data-id={tab.id}
      draggable={!locked}
      data-drag="tab"
      data-drop="tab"
      className={
        'group flex min-w-0 items-baseline gap-2 rounded-md px-2 py-1 -mx-2 transition-colors ' +
        (picked ? 'picked bg-kumo-info-tint' : 'hover:bg-kumo-tint/70')
      }
      onClick={(event) => onRowClick(collection, tab, event)}
      onMouseDown={(event) => {
        if (event.shiftKey) event.preventDefault();
      }}
    >
      <NativeCheckbox
        className="pick m-0 self-center"
        aria-label={`Select ${title}`}
        checked={picked}
        onChange={() => {}}
      />
      <Favicon src={faviconUrl} />
      <a
        className="open flex-[0_1_auto] truncate text-sm text-kumo-link no-underline hover:underline"
        href={tab.url}
        target="_blank"
        rel="noreferrer"
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      >
        {title}
      </a>
      <span
        className="url ml-1 min-w-0 flex-1 truncate text-xs text-kumo-subtle"
        hidden={urlDisplay === 'none'}
      >
        {formatUrl(tab.url, urlDisplay)}
      </span>
      {!locked ? (
        <>
          <button
            className="move icon-only inline-flex flex-none cursor-pointer items-center justify-center self-center rounded-md border-0 bg-transparent p-1 text-kumo-subtle transition-colors hover:bg-kumo-tint hover:text-kumo-default"
            type="button"
            popoverTarget="move-item-menu"
            title="Move to another collection"
            aria-label="Move to another collection"
            onClick={(event) => onMoveClick(collection, tab, event)}
          >
            <ArrowBendUpRight size={15} aria-hidden="true" />
          </button>
          <button
            className="remove icon-only inline-flex flex-none cursor-pointer items-center justify-center self-center rounded-md border-0 bg-transparent p-1 text-kumo-subtle transition-colors hover:bg-kumo-tint hover:text-kumo-danger"
            type="button"
            title="Delete tab"
            aria-label="Delete tab"
            onClick={(event) => onRemoveClick(collection, tab, event)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </>
      ) : null}
    </li>
  );
});
