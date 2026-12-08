import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dedupeAll, dedupeCollection, deleteFolder, deleteTabs, newCollection, newFolder } from '../src/lib/collections.js';
import { applyUndo, captureUndo, removedTabCount } from '../src/lib/undo.js';

const ids = () => {
  let n = 0;
  return () => `id-${++n}`;
};

// Applies an updateTree-shaped patch to an in-memory { collections, folders } tree.
function applyPatch({ collections = [], folders = [] }, { changed = [], deleted = [], changedFolders = [], deletedFolders = [] }) {
  const nextCollections = new Map(collections.map((c) => [c.id, c]));
  for (const id of deleted) nextCollections.delete(id);
  for (const c of changed) nextCollections.set(c.id, c);

  const nextFolders = new Map(folders.map((f) => [f.id, f]));
  for (const id of deletedFolders) nextFolders.delete(id);
  for (const f of changedFolders) nextFolders.set(f.id, f);

  return { collections: [...nextCollections.values()], folders: [...nextFolders.values()] };
}

test('captureUndo returns null when a patch makes no changes', () => {
  const id = ids();
  const c = newCollection([{ url: 'https://a.test/', title: 'A' }], { now: 100, id });
  const before = { collections: [c], folders: [] };

  assert.equal(captureUndo(before, {}), null);
  assert.equal(captureUndo(before, { changed: [c], deleted: ['missing'] }), null);
});

test('captureUndo and applyUndo restore modified and deleted collections after deleting tabs', () => {
  const id = ids();
  const c1 = {
    ...newCollection(
      [
        { url: 'https://a.test/', title: 'A' },
        { url: 'https://b.test/', title: 'B' },
      ],
      { name: 'Work', now: 100, id },
    ),
    folderId: 'f1',
    position: 2,
    starred: true,
  };
  const c2 = newCollection([{ url: 'https://c.test/', title: 'C' }], { name: 'One', now: 200, id });
  const locked = { ...newCollection([{ url: 'https://d.test/', title: 'D' }], { now: 300, id }), locked: true };
  const before = { collections: [c1, c2, locked], folders: [] };

  const patch = deleteTabs(before.collections, new Set([c1.tabs[0].id, c2.tabs[0].id, locked.tabs[0].id]), 400);
  const snapshot = captureUndo(before, patch);
  assert.equal(removedTabCount(before, patch), 2);

  const afterDelete = applyPatch(before, patch);
  assert.deepEqual(
    afterDelete.collections.map((c) => c.tabs.map((t) => t.title)),
    [['B'], ['D']],
  );

  const undoPatch = applyUndo(snapshot, afterDelete, 900);
  const restored = applyPatch(afterDelete, undoPatch);
  const restoredC1 = restored.collections.find((c) => c.id === c1.id);
  const restoredC2 = restored.collections.find((c) => c.id === c2.id);

  assert.deepEqual(restoredC1, { ...c1, updatedAt: 900 });
  assert.deepEqual(restoredC2, { ...c2, updatedAt: 900 });
  assert.equal(restored.collections.find((c) => c.id === locked.id).updatedAt, 300, 'untouched collection keeps its updatedAt');
});

test('captureUndo and applyUndo restore a deleted folder and put its moved children back', () => {
  const id = ids();
  const outer = newFolder('Outer', null, { now: 100, id });
  const middle = newFolder('Middle', outer.id, { now: 110, id });
  const inner = newFolder('Inner', middle.id, { now: 120, id });
  const col = { ...newCollection([{ url: 'https://a.test/', title: 'A' }], { name: 'Docs', now: 130, id }), folderId: middle.id };
  const before = { collections: [col], folders: [outer, middle, inner] };

  const patch = deleteFolder(before.folders, before.collections, middle.id, 500);
  const snapshot = captureUndo(before, patch);
  const afterDelete = applyPatch(before, patch);
  assert.equal(afterDelete.folders.find((f) => f.id === middle.id), undefined);
  assert.equal(afterDelete.folders.find((f) => f.id === inner.id).parentId, outer.id);
  assert.equal(afterDelete.collections[0].folderId, outer.id);

  const restored = applyPatch(afterDelete, applyUndo(snapshot, afterDelete, 800));
  assert.deepEqual(restored.folders.find((f) => f.id === middle.id), { ...middle, updatedAt: 800 });
  assert.deepEqual(restored.folders.find((f) => f.id === inner.id), { ...inner, updatedAt: 800 });
  assert.deepEqual(restored.collections.find((c) => c.id === col.id), { ...col, updatedAt: 800 });
  assert.equal(restored.folders.find((f) => f.id === outer.id).updatedAt, 100, 'unchanged parent folder is untouched');
});

test('captureUndo and applyUndo restore duplicates removed by dedupeCollection and dedupeAll', () => {
  const id = ids();
  const c1 = newCollection(
    [
      { url: 'https://a.test/', title: 'A' },
      { url: 'https://b.test/', title: 'B' },
      { url: 'https://a.test/', title: 'A copy' },
    ],
    { now: 100, id },
  );
  const singleAfter = dedupeCollection(c1, 200);
  const singlePatch = { changed: [singleAfter] };
  assert.equal(removedTabCount({ collections: [c1] }, singlePatch), 1);
  const singleUndo = applyUndo(captureUndo({ collections: [c1], folders: [] }, singlePatch), { collections: [singleAfter], folders: [] }, 300);
  assert.deepEqual(singleUndo.changed, [{ ...c1, updatedAt: 300 }]);

  const c2 = newCollection([{ url: 'https://a.test/', title: 'A dup' }], { now: 150, id });
  const c3 = newCollection(
    [
      { url: 'https://b.test/', title: 'B dup' },
      { url: 'https://c.test/', title: 'C' },
    ],
    { now: 160, id },
  );
  const before = { collections: [c1, c2, c3], folders: [] };
  const allPatch = dedupeAll(before.collections, 400);
  assert.equal(removedTabCount(before, allPatch), 3);

  const afterAll = applyPatch(before, allPatch);
  assert.equal(afterAll.collections.length, 2);

  const restored = applyPatch(afterAll, applyUndo(captureUndo(before, allPatch), afterAll, 700));
  assert.deepEqual(restored.collections.find((c) => c.id === c1.id), { ...c1, updatedAt: 700 });
  assert.deepEqual(restored.collections.find((c) => c.id === c2.id), { ...c2, updatedAt: 700 });
  assert.deepEqual(restored.collections.find((c) => c.id === c3.id), { ...c3, updatedAt: 700 });
});

test('applyUndo always advances updatedAt past both the snapshot and the current record', () => {
  const id = ids();
  const c = newCollection(
    [
      { url: 'https://a.test/', title: 'A' },
      { url: 'https://b.test/', title: 'B' },
    ],
    { now: 1000, id },
  );
  const before = { collections: [c], folders: [] };
  const patch = deleteTabs(before.collections, new Set([c.tabs[0].id]), 1000);
  const snapshot = captureUndo(before, patch);
  const after = applyPatch(before, patch);

  // Even within the same millisecond (or with a backwards clock), updatedAt strictly increases.
  const sameMs = applyUndo(snapshot, after, 1000);
  assert.equal(sameMs.changed[0].updatedAt, 1001);

  const newerCurrent = { collections: [{ ...after.collections[0], updatedAt: 5000 }], folders: [] };
  const behindCurrent = applyUndo(snapshot, newerCurrent, 4000);
  assert.equal(behindCurrent.changed[0].updatedAt, 5001);

  // A deleted collection, edited on a device whose clock runs ahead of this one.
  const ahead = { ...c, updatedAt: 9000 };
  const deleted = captureUndo({ collections: [ahead], folders: [] }, { deleted: [c.id] });
  assert.equal(applyUndo(deleted, { collections: [], folders: [] }, 4000).changed[0].updatedAt, 9001);
});

test('captureUndo deletes newly created records on undo and isolates snapshots from mutation', () => {
  const id = ids();
  const createdCol = newCollection([{ url: 'https://new.test/', title: 'New' }], { now: 100, id });
  const createdFolder = newFolder('Fresh', null, { now: 100, id });
  const existing = newCollection([{ url: 'https://old.test/', title: 'Old' }], { now: 50, id });
  const before = { collections: [existing], folders: [] };

  const snapshot = captureUndo(before, {
    changed: [createdCol],
    deleted: [existing.id],
    changedFolders: [createdFolder],
  });

  // Mutating the original input afterwards does not corrupt the snapshot.
  existing.tabs.push({ id: 'mutated', url: 'https://mutated.test/', title: 'Mutated' });

  const undoPatch = applyUndo(snapshot, { collections: [createdCol], folders: [createdFolder] }, 200);
  assert.deepEqual(undoPatch.deleted, [createdCol.id]);
  assert.deepEqual(undoPatch.deletedFolders, [createdFolder.id]);
  assert.equal(undoPatch.changed.length, 1);
  assert.equal(undoPatch.changed[0].tabs.length, 1);
  assert.equal(undoPatch.changed[0].updatedAt, 200);
});
