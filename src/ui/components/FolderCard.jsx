import { useEffect, useRef, useState } from 'react';
import { Folder } from '@phosphor-icons/react';
import { plural } from '../../lib/tabstore-page.js';

export function FolderCard({ node, onRename, onOpenFolder }) {
  const { folder } = node;
  const [name, setName] = useState(folder.name);
  const inputRef = useRef(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (document.activeElement !== inputRef.current) {
      dirtyRef.current = false;
      setName(folder.name);
    }
  }, [folder.name]);

  const commit = (rawValue) => {
    if (!dirtyRef.current) {
      setName(folder.name);
      return;
    }
    dirtyRef.current = false;
    const trimmed = rawValue.trim();
    const finalValue = trimmed ? rawValue : folder.name;
    if (!trimmed) {
      setName(folder.name);
      if (inputRef.current) inputRef.current.value = folder.name;
    }
    onRename(folder.id, finalValue);
  };

  const items = node.folders.length + node.collections.length;

  return (
    <section
      data-id={folder.id}
      className="folder mb-4 rounded-xl bg-kumo-base px-4 py-3 ring-1 ring-kumo-line"
    >
      <div className="collection-head flex items-center gap-2">
        <Folder size={18} weight="duotone" className="icon flex-none text-kumo-brand" aria-hidden="true" />
        <input
          ref={inputRef}
          className="name min-w-0 flex-[1_1_14rem] rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-kumo-default outline-none transition-colors hover:border-kumo-line focus:border-kumo-focus focus:bg-kumo-control"
          aria-label="Folder name"
          maxLength={200}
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
        <span className="count flex-none text-xs tabular-nums text-kumo-subtle">{`${plural(node.folders.length + node.collections.length, 'item')}, ${plural(node.tabCount, 'tab')}`}</span>
      </div>
      <ul
        className="contents mt-2 block! list-none space-y-0.5 p-0"
        hidden={node.folders.length === 0}
      >
        {node.folders.map((child) => (
          <li key={child.folder.id}>
            <button
              className="item flex w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 py-1.5 text-left text-sm text-kumo-default transition-colors hover:bg-kumo-tint"
              type="button"
              data-id={child.folder.id}
              onClick={() => onOpenFolder(child.folder.id)}
            >
              <Folder size={16} className="icon flex-none text-kumo-subtle" aria-hidden="true" />
              <span className="label min-w-0 flex-1 truncate">{child.folder.name}</span>
              <span className="count flex-none text-xs tabular-nums text-kumo-subtle">
                {plural(child.tabCount, 'tab')}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="empty-folder mt-3 mb-1 text-sm text-kumo-subtle" hidden={items > 0}>
        Empty folder.
      </p>
    </section>
  );
}
