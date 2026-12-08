import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { moveCollection } from '../../lib/collections.js';
import { moveChoices } from '../../lib/tabstore-page.js';
import { updateCollection } from '../../lib/store.js';
import { moveFolderTo } from './useMoves.js';

// Moves the folder or collection `id` into the folder chosen in the dialogue, then shows it again
// if it is still selected, so the sidebar opens the folders above it.
async function moveChosen(dialog, target, { folders, loadTree, select, selectedId }) {
  const id = dialog.dataset.target;
  if (dialog.returnValue !== 'move' || !id) return;
  if (folders.some((f) => f.id === id)) await moveFolderTo(id, target);
  else await updateCollection(id, (c) => moveCollection(c, target));
  const next = await loadTree();
  if (selectedId() === id) select(id, next);
}

// The "Move to" dialogue (#move-dialog) for a folder or collection. It closes when the selection
// changes.
export function useMoveDialog({ collections, folders, tree, selectedId, loadTree, select }) {
  const dialogRef = useRef(null);
  const selectRef = useRef(null);
  const openCount = useRef(0);
  const [state, setState] = useState(null);
  const latest = useRef(null);
  latest.current = { collections, folders, tree, selectedId };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog.open && dialog.dataset.target !== selectedId) dialog.close();
  }, [selectedId]);

  const open = useCallback((id) => {
    const { collections: cols, folders: flds, tree: currentTree } = latest.current;
    const openId = ++openCount.current;
    flushSync(() => setState({ id, ...moveChoices(id, cols, flds, currentTree), openId }));
    const dialog = dialogRef.current;
    dialog.dataset.target = id;
    dialog.returnValue = '';
    dialog.showModal();
  }, []);

  const close = useCallback(
    () =>
      moveChosen(dialogRef.current, selectRef.current.value || null, {
        folders: latest.current.folders,
        loadTree,
        select,
        selectedId: () => latest.current.selectedId,
      }),
    [loadTree, select],
  );

  return { dialogRef, selectRef, state, open, close };
}
