// Snapshots and inverse patches for undoing destructive actions on the TabStore page.
// Pure functions only: no browser APIs, so node:test covers all of it.

const byId = (records) => new Map(records.map((r) => [r.id, r]));

// One kind of record (collections or folders) as it was before `changed` and `deleted` were
// written: copies of the records they change or delete, and the ids of the ones they create.
function capture(before, changed = [], deleted = []) {
  const prev = byId(before);
  const touched = new Set([...changed.filter((r) => prev.get(r.id) !== r).map((r) => r.id), ...deleted]);
  return {
    restore: [...touched].filter((id) => prev.has(id)).map((id) => structuredClone(prev.get(id))),
    remove: changed.filter((r) => !prev.has(r.id)).map((r) => r.id),
  };
}

// Later than now and than both the snapshot and the record stored now, so sync uploads the
// restored record rather than keeping the deletion or edit it undoes.
function restoredAt(record, stored, now) {
  const latest = stored ? Math.max(record.updatedAt, stored.updatedAt) : record.updatedAt;
  return Math.max(now, latest + 1);
}

function restore({ restore, remove }, current, now) {
  const stored = byId(current);
  return {
    changed: restore.map((r) => ({ ...structuredClone(r), updatedAt: restoredAt(r, stored.get(r.id), now) })),
    deleted: [...remove],
  };
}

// Captures what an updateTree patch is about to change, from the tree it is applied to.
// Returns null when the patch changes nothing.
export function captureUndo(before, patch) {
  const snapshot = {
    collections: capture(before.collections, patch.changed, patch.deleted),
    folders: capture(before.folders, patch.changedFolders, patch.deletedFolders),
  };
  const empty = Object.values(snapshot).every(({ restore, remove }) => !restore.length && !remove.length);
  return empty ? null : snapshot;
}

// Turns a snapshot into the updateTree patch that puts back every record it captured.
export function applyUndo(snapshot, current, now = Date.now()) {
  const collections = restore(snapshot.collections, current.collections, now);
  const folders = restore(snapshot.folders, current.folders, now);
  return { ...collections, changedFolders: folders.changed, deletedFolders: folders.deleted };
}

// How many tabs a patch removed: the tabs its collections had before, less those they have after.
export function removedTabCount(before, { changed = [], deleted = [] }) {
  const tabsBefore = new Map(before.collections.map((c) => [c.id, c.tabs.length]));
  const had = [...changed.map((c) => c.id), ...deleted].reduce((sum, id) => sum + tabsBefore.get(id), 0);
  return had - changed.reduce((sum, c) => sum + c.tabs.length, 0);
}
