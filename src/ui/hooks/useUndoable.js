import { useCallback } from 'react';
import { deletesItem, isKnown } from '../../lib/tabstore-page.js';
import { updateTree } from '../../lib/store.js';
import { applyUndo, captureUndo } from '../../lib/undo.js';

// Puts back what a change removed, and selects `reselectId` again when it comes back.
async function restore(snapshot, reselectId, { loadTree, select }) {
  await updateTree((current) => applyUndo(snapshot, current));
  if (!reselectId) return;
  const next = await loadTree();
  if (isKnown(reselectId, next.collections, next.folders)) select(reselectId, next);
}

// Applies `mutate` (the tree to an updateTree patch) and offers Undo, worded by
// describe.done(before, patch). A change that removed nothing says describe.empty?.(before), if
// anything, and returns false. Undo selects `selectedId` again if the change deleted it.
async function applyUndoable(mutate, describe, selectedId, page) {
  let outcome = null;
  await updateTree((before) => {
    const patch = mutate(before) ?? {};
    outcome = { before, patch, snapshot: captureUndo(before, patch) };
    return patch;
  });
  const { before, patch, snapshot } = outcome;
  if (!snapshot) {
    const message = describe.empty?.(before);
    if (message) page.showStatus(message);
    return false;
  }
  const reselectId = deletesItem(patch, selectedId) ? selectedId : null;
  page.showUndo(describe.done(before, patch), () => restore(snapshot, reselectId, page));
  return true;
}

// applyDestructive(mutate, describe, selectedId?) changes the tree with Undo in the status toast.
// `selectedId` defaults to the item selected now.
export function useUndoable({ selectedId, loadTree, select, showStatus, showUndo }) {
  return useCallback(
    (mutate, describe, id = selectedId) => applyUndoable(mutate, describe, id, { loadTree, select, showStatus, showUndo }),
    [loadTree, select, selectedId, showStatus, showUndo],
  );
}
