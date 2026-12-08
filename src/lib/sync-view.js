// What the TabStore page shows about sync: the banner, and both copies of a paused record in the
// conflict dialogue. Pure functions, so node:test covers them.

import { folderPath } from './collections.js';
import { recordKind } from './sync-plan.js';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function pausedCount(conflicts) {
  const folders = conflicts.filter((c) => recordKind(c.key) === 'folder').length;
  const collections = conflicts.length - folders;
  return [collections && plural(collections, 'collection'), folders && plural(folders, 'folder')].filter(Boolean).join(' and ');
}

// The banner over the page, { kind, text }: paused conflicts first, else the last pass's error, or null.
export function syncBanner(conflicts, status) {
  if (conflicts.length) return { kind: 'conflicts', text: `${pausedCount(conflicts)} paused with a sync conflict.` };
  if (status.state === 'error' && status.error) return { kind: 'error', text: `Sync error: ${status.error}` };
  return null;
}

// The path of the folder with this id, or the top level.
function folderLocation(id, folders) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  if (!byId.has(id)) return 'Top level';
  return [...folderPath(folders, id), id]
    .map((at) => byId.get(at).name)
    .filter(Boolean)
    .join(' / ');
}

const folderSide = (folder, folders) => ({ title: `${folder.name || 'Deleted'} · Folder`, location: folderLocation(folder.parentId, folders), tabs: null });

function collectionSide(collection, folders, showLocation) {
  const tabs = collection.tabs ?? [];
  const name = collection.name || (collection.createdAt ? dateFormat.format(collection.createdAt) : 'Deleted');
  return { title: `${name} · ${plural(tabs.length, 'tab')}`, location: showLocation ? folderLocation(collection.folderId, folders) : null, tabs };
}

// Both copies of a paused record, { local, remote }, each { title, location, tabs }. A folder
// shows where it is; a collection shows its tabs, and where it is when the copies are in
// different folders (location null otherwise). Neither copy is ever deleted: an edit beats a
// deletion (see resolve), so only two edits pause a record.
export function conflictSides({ key, local, remote }, folders) {
  if (recordKind(key) === 'folder') return { local: folderSide(local, folders), remote: folderSide(remote, folders) };
  const moved = (local.folderId ?? null) !== (remote.folderId ?? null);
  return { local: collectionSide(local, folders, moved), remote: collectionSide(remote, folders, moved) };
}
