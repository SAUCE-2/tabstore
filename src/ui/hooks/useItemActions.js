import { useCallback } from 'react';
import {
  currentWindowId,
  isFirefox,
  privateWindowNeedsPermission,
  restoreCollection,
  restoreCollectionInNewWindow,
  restoreCollectionInPrivateWindow,
} from '../../lib/actions.js';
import { dedupeCollection, formatCopy, setLocked, setStarred } from '../../lib/collections.js';
import { deletedMessage, deletePatch, parentFolderId, plural, privateWindowStatus } from '../../lib/tabstore-page.js';
import { getSettings, updateCollection } from '../../lib/store.js';
import { removedTabCount } from '../../lib/undo.js';
import { editName } from '../dom.js';

export const aPrivateWindow = isFirefox ? 'a private window' : 'an incognito window';

const PRIVATE_WINDOW_PERMISSION =
  'To restore in a private window, allow TabStore to run in private windows: open Add-ons and themes, choose TabStore and set “Run in Private Windows” to Allow.';

async function writeClipboard({ text, html }) {
  if (html && typeof ClipboardItem === 'function' && typeof navigator.clipboard.write === 'function') {
    const blob = (type, content) => new Blob([content], { type });
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': blob('text/html', html), 'text/plain': blob('text/plain', text) })]);
  } else {
    await navigator.clipboard.writeText(text);
  }
}

// Copies the collections' links in the format chosen in Options.
export async function copyCollections(collections, showStatus) {
  const count = collections.reduce((sum, c) => sum + c.tabs.length, 0);
  try {
    await writeClipboard(formatCopy(collections, (await getSettings()).copyFormat));
    showStatus(`Copied ${plural(count, 'link')}.`);
  } catch {
    showStatus('Couldn’t copy to the clipboard.');
  }
}

async function restoreInPrivateWindow(id, showStatus) {
  if (await privateWindowNeedsPermission()) {
    showStatus(PRIVATE_WINDOW_PERMISSION, 15_000);
    return;
  }
  try {
    const message = privateWindowStatus(await restoreCollectionInPrivateWindow(id), aPrivateWindow);
    if (message) showStatus(message);
  } catch (error) {
    showStatus(`Couldn’t open ${aPrivateWindow}: ${error.message}`, 10_000);
  }
}

// Removes a collection's duplicate tabs, with Undo.
export function dedupe(id, applyDestructive) {
  return applyDestructive(
    ({ collections }) => {
      const collection = collections.find((c) => c.id === id);
      const after = collection && dedupeCollection(collection);
      return after === collection ? {} : { changed: [after] };
    },
    {
      done: (before, patch) => `Removed ${plural(removedTabCount(before, patch), 'duplicate')}.`,
      empty: ({ collections }) => (collections.some((c) => c.id === id && !c.locked) ? 'No duplicates found.' : ''),
    },
  );
}

// Deletes a collection or folder, with Undo. The page shows the folder it was in while it goes,
// rather than the first collection, and the item again when nothing was deleted.
async function remove(id, page) {
  page.setSelected(parentFolderId(id, page.collections, page.folders) ?? '');
  const deleted = await page.applyDestructive((before) => deletePatch(before, id), { done: (before, patch) => deletedMessage(before, patch, id) }, id);
  if (!deleted) page.setSelected(id);
}

const collectionIn = (page, id) => page.collections.find((c) => c.id === id);

// What each item menu action ([data-action]) does to item `id`.
const ACTIONS = {
  'restore-here': async (id) => restoreCollection(id, await currentWindowId()),
  'restore-new-window': (id) => restoreCollectionInNewWindow(id),
  'restore-private-window': (id, page) => restoreInPrivateWindow(id, page.showStatus),
  copy: (id, page) => copyCollections([collectionIn(page, id)], page.showStatus),
  rename: (id) => editName('', id),
  move: (id, page) => page.openMoveDialog(id),
  star: (id, page) => updateCollection(id, (c) => setStarred(c, !collectionIn(page, id)?.starred)),
  lock: (id, page) => updateCollection(id, (c) => setLocked(c, !collectionIn(page, id)?.locked)),
  dedupe: (id, page) => dedupe(id, page.applyDestructive),
  delete: remove,
};

// runAction(action, id) runs an item menu action.
export function useItemActions({ collections, folders, setSelected, applyDestructive, openMoveDialog, showStatus }) {
  return useCallback(
    (action, id) => ACTIONS[action](id, { collections, folders, setSelected, applyDestructive, openMoveDialog, showStatus }),
    [applyDestructive, collections, folders, openMoveDialog, setSelected, showStatus],
  );
}
