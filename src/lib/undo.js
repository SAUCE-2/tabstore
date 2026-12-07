// Snapshots and inverse patches for undoing destructive actions on the TabStore page.
// Pure functions only: no browser APIs, so node:test covers all of it.

const nextUpdatedAt = (record, current, now) =>
  Math.max(now, (record.updatedAt ?? 0) + 1, (current?.updatedAt ?? 0) + 1);

// Captures the pre-mutation state of every collection and folder affected by an updateTree patch.
// Returns null when the patch changes nothing.
export function captureUndo(before, patch = {}) {
  const beforeCollections = new Map((before.collections ?? []).map((c) => [c.id, c]));
  const beforeFolders = new Map((before.folders ?? []).map((f) => [f.id, f]));
  const collections = new Map();
  const removeCollections = new Set();
  const folders = new Map();
  const removeFolders = new Set();

  for (const after of patch.changed ?? []) {
    const prev = beforeCollections.get(after.id);
    if (prev === after) continue;
    if (prev) collections.set(prev.id, structuredClone(prev));
    else removeCollections.add(after.id);
  }
  for (const id of patch.deleted ?? []) {
    const prev = beforeCollections.get(id);
    if (prev) collections.set(prev.id, structuredClone(prev));
  }

  for (const after of patch.changedFolders ?? []) {
    const prev = beforeFolders.get(after.id);
    if (prev === after) continue;
    if (prev) folders.set(prev.id, structuredClone(prev));
    else removeFolders.add(after.id);
  }
  for (const id of patch.deletedFolders ?? []) {
    const prev = beforeFolders.get(id);
    if (prev) folders.set(prev.id, structuredClone(prev));
  }

  if (!collections.size && !removeCollections.size && !folders.size && !removeFolders.size) return null;
  return {
    collections: [...collections.values()],
    removeCollections: [...removeCollections],
    folders: [...folders.values()],
    removeFolders: [...removeFolders],
  };
}

// Turns a captured snapshot into an updateTree patch that restores every affected record,
// advancing updatedAt so sync uploads the restored state rather than keeping a deletion or old edit.
export function applyUndo(snapshot, current = {}, now = Date.now()) {
  if (!snapshot) return { changed: [], deleted: [], changedFolders: [], deletedFolders: [] };
  const currentCollections = new Map((current.collections ?? []).map((c) => [c.id, c]));
  const currentFolders = new Map((current.folders ?? []).map((f) => [f.id, f]));
  return {
    changed: snapshot.collections.map((c) => ({
      ...structuredClone(c),
      updatedAt: nextUpdatedAt(c, currentCollections.get(c.id), now),
    })),
    deleted: [...snapshot.removeCollections],
    changedFolders: snapshot.folders.map((f) => ({
      ...structuredClone(f),
      updatedAt: nextUpdatedAt(f, currentFolders.get(f.id), now),
    })),
    deletedFolders: [...snapshot.removeFolders],
  };
}

// How many tabs a patch removed across modified and deleted collections.
export function removedTabCount(before, patch = {}) {
  const beforeCollections = new Map((before.collections ?? []).map((c) => [c.id, c]));
  let removed = 0;
  for (const after of patch.changed ?? []) {
    const prev = beforeCollections.get(after.id);
    if (prev) removed += Math.max(0, prev.tabs.length - after.tabs.length);
  }
  for (const id of patch.deleted ?? []) {
    const prev = beforeCollections.get(id);
    if (prev) removed += prev.tabs.length;
  }
  return removed;
}
