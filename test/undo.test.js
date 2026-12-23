import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dedupeAll,
  dedupeCollection,
  deleteFolder,
  deleteTabs,
  moveCollection,
  moveFolder,
  moveTab,
  moveTabs,
  newCollection,
  newFolder,
  renameCollection,
  reorderCollection,
  setLocked,
  setStarred,
} from '../src/lib/collections.js';
import { placeTab } from '../src/lib/placement.js';
import { resolution } from '../src/lib/sync-plan.js';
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

// Each tab is written as a letter. Its id, URL and title all differ. A capital is another tab with
// the small letter's id.
const idOf = (letter) => `tab-${letter.toLowerCase()}`;
const tabOf = (letter) => ({ id: idOf(letter), url: `https://site.test/${letter}`, title: `Page ${letter}` });
// A collection whose id is its name.
const named = (name, letters, more) => ({
  id: name,
  name,
  createdAt: 100,
  updatedAt: 100,
  tabs: letters.split('').map(tabOf),
  ...more,
});
const tree = (...collections) => ({ collections, folders: [] });
// Each collection's tabs, as { A: 'xy' }, once each is checked to be complete.
const contents = ({ collections }) =>
  Object.fromEntries(
    collections.map((c) => {
      const letters = c.tabs.map((t) => t.title.at(-1)).join('');
      assert.deepEqual(c.tabs, letters.split('').map(tabOf));
      return [c.id, letters];
    }),
  );
const deleting = (id, letters) => (t) => deleteTabs(t.collections.filter((c) => c.id === id), new Set(letters.split('').map(idOf)), 200);
const moving = (letter, from, to, before) => (t) => placeTab(t.collections, { collectionId: from, tabId: idOf(letter) }, to, before && idOf(before));
const editing = (id, change) => (t) => ({ changed: t.collections.filter((c) => c.id === id).map(change) });

// The tree after `change`, then the `since` changes, then undoing `change`.
function undoAfter(before, change, ...since) {
  const patch = change(before);
  const snapshot = captureUndo(before, patch);
  const current = since.reduce((t, next) => applyPatch(t, next(t)), applyPatch(before, patch));
  return applyPatch(current, applyUndo(snapshot, current, 900));
}

test('undo keeps tabs added to the collection since, and puts the deleted ones back in their places', () => {
  const before = tree(named('A', 'xy'), named('B', 'zw'));
  const cases = [
    ['x', [moving('z', 'B', 'A')], { A: 'xyz', B: 'w' }],
    ['x', [moving('z', 'B', 'A', 'y')], { A: 'zxy', B: 'w' }],
    ['y', [moving('z', 'B', 'A')], { A: 'xyz', B: 'w' }],
    ['y', [moving('z', 'B', 'A', 'x')], { A: 'zxy', B: 'w' }],
    ['x', [moving('z', 'B', 'A'), moving('w', 'B', 'A')], { A: 'xyzw' }],
  ];
  for (const [deleted, since, expected] of cases) assert.deepEqual(contents(undoAfter(before, deleting('A', deleted), ...since)), expected);

  const long = tree(named('A', 'abcdefg'), named('B', 'z'));
  assert.deepEqual(contents(undoAfter(long, deleting('A', 'abdeg'), moving('z', 'B', 'A', 'f'))), { A: 'abcdezfg' });
  assert.deepEqual(contents(undoAfter(long, deleting('A', 'bcd'), moving('g', 'A', 'A', 'a'))), { A: 'gabcdef', B: 'z' }, 'reordered');
  const swapped = undoAfter(before, deleting('A', 'x'), moving('z', 'B', 'A'), moving('y', 'A', 'B'));
  assert.deepEqual(contents(swapped), { A: 'xz', B: 'wy' }, 'none of its old neighbours left');
});

test('undo leaves a tab moved out since where it is now', () => {
  const before = tree(named('A', 'xyv'), named('B', 'z'));
  assert.deepEqual(contents(undoAfter(before, deleting('A', 'x'), moving('y', 'A', 'B'))), { A: 'xv', B: 'zy' });
  const toNew = (t) => moveTabs(t.collections, new Set([idOf('y')]), null, { id: () => 'C' });
  assert.deepEqual(contents(undoAfter(before, deleting('A', 'x'), toNew)), { A: 'xv', B: 'z', C: 'y' });
  // Moving every other tab out deletes the collection.
  const emptied = undoAfter(before, deleting('A', 'x'), moving('y', 'A', 'B'), moving('v', 'A', 'B'));
  assert.deepEqual(contents(emptied), { A: 'x', B: 'zyv' });
});

test('undo doesn’t bring back other tabs deleted since', () => {
  const before = tree(named('A', 'xyv'));
  assert.deepEqual(contents(undoAfter(before, deleting('A', 'x'), deleting('A', 'y'))), { A: 'xv' });
});

test('undo keeps what else changed in the collection since', () => {
  const before = tree(named('A', 'xy'), named('B', 'z'));
  const since = [
    editing('A', (c) => renameCollection(c, 'Reading', 300)),
    editing('A', (c) => setStarred(c, true, 300)),
    editing('A', (c) => moveCollection(c, 'f', 300)),
    (t) => reorderCollection(t.collections, 'A', null, 300),
    editing('A', (c) => setLocked(c, true, 300)),
  ];
  const { tabs, updatedAt, ...rest } = undoAfter(before, deleting('A', 'x'), ...since).collections.find((c) => c.id === 'A');
  assert.deepEqual(tabs, ['x', 'y'].map(tabOf));
  assert.equal(updatedAt, 900);
  assert.equal(rest.name, 'Reading');
  assert.equal(rest.starred, true);
  assert.equal(rest.locked, true);
  assert.equal(rest.folderId, 'f');
  assert.notEqual(rest.position, undefined);
});

test('undoing a deleted collection leaves what another browser stored under its id', () => {
  const before = tree(named('A', 'xy'), named('B', 'z'));
  const undone = undoAfter(before, () => ({ deleted: ['A'] }), () => ({ changed: [{ ...named('A', 'yn'), name: 'Theirs' }] }));
  assert.deepEqual(contents(undone), { A: 'xyn', B: 'z' });
  assert.equal(undone.collections.find((c) => c.id === 'A').name, 'Theirs');
});

// Runs `steps` on collections that start as `start` ({ A: 'xy' }), and checks that they end as
// `expected`, comparing everything but updatedAt. `Copy` is what "Keep both" makes of A. A step is
// a change, a change that offers Undo (`offer`), or pressing one of those (`undo`).
const offer = (name, change) => ({ name, change });
const undo = (name) => ({ name });
function checkSteps({ Copy, ...start }, steps, expected) {
  const collections = Object.entries(start).map(([id, letters]) => named(id, letters));
  if (Copy) collections.push(resolution('list:A', 'both', { remote: collections[0] }, named('A', Copy), 'Copy', 100)['list:Copy']);
  const offered = new Map();
  let now = tree(...collections);
  for (const step of steps) {
    const isUndo = step.name && !step.change;
    const patch = isUndo ? applyUndo(offered.get(step.name), now, 900) : (step.change ?? step)(now);
    if (step.change) offered.set(step.name, captureUndo(now, patch));
    now = applyPatch(now, patch);
  }
  const comparable = (records) => records.map((r) => ({ ...r, updatedAt: 0 })).toSorted((a, b) => a.id.localeCompare(b.id));
  const wanted = collections.filter((c) => expected[c.id]).map((c) => ({ ...c, tabs: expected[c.id].split('').map(tabOf) }));
  assert.deepEqual(comparable(now.collections), comparable(wanted));
}
const removing = (id) => () => ({ deleted: [id] });
const storing = (id, letters) => (t) => ({ changed: [{ ...(t.collections.find((c) => c.id === id) ?? named(id, '')), tabs: letters.split('').map(tabOf), updatedAt: 300 }] });
const deduping = (id) => editing(id, (c) => dedupeCollection(c, 200));

const CASES = [
  ['tabs moved in and out since', { A: 'xyv', B: 'zw' }, [offer(1, deleting('A', 'x')), moving('z', 'B', 'A'), moving('y', 'A', 'B'), undo(1)], { A: 'xvz', B: 'wy' }],
  ['a twin moved to another collection since', { A: 'xy', Copy: 'xy', B: 'z' }, [offer(1, deleting('A', 'x')), moving('x', 'Copy', 'B'), undo(1)], { A: 'xy', Copy: 'y', B: 'zx' }],
  ['the same after deleting the whole collection', { A: 'xy', Copy: 'xy', B: 'z' }, [offer(1, removing('A')), moving('x', 'Copy', 'B'), undo(1)], { A: 'xy', Copy: 'y', B: 'zx' }],
  ['twins beside each other', { A: 'zxXy' }, [offer(1, deleting('A', 'y')), undo(1)], { A: 'zxXy' }],
  ['a duplicate with the same id', { A: 'zxx' }, [offer(1, deduping('A')), undo(1)], { A: 'zxx' }],
  ['a duplicate with the same id, and a tab added since', { A: 'zxx', B: 'wv' }, [offer(1, deduping('A')), moving('w', 'B', 'A'), undo(1)], { A: 'zxxw', B: 'v' }],
  ['both copies deleted and undone in that order', { A: 'xy', Copy: 'xy' }, [offer(1, removing('A')), offer(2, removing('Copy')), undo(1), undo(2)], { A: 'xy', Copy: 'xy' }],
  ['both copies deleted and undone in the other order', { A: 'xy', Copy: 'xy' }, [offer(1, removing('A')), offer(2, removing('Copy')), undo(2), undo(1)], { A: 'xy', Copy: 'xy' }],
  ['one tab deleted from both copies and undone in that order', { A: 'xy', Copy: 'xy' }, [offer(1, deleting('A', 'x')), offer(2, deleting('Copy', 'x')), undo(1), undo(2)], { A: 'xy', Copy: 'xy' }],
  ['one tab deleted from both copies and undone in the other order', { A: 'xy', Copy: 'xy' }, [offer(1, deleting('A', 'x')), offer(2, deleting('Copy', 'x')), undo(2), undo(1)], { A: 'xy', Copy: 'xy' }],
  ['one of two twins back in the collection', { A: 'xXy' }, [offer(1, deleting('A', 'x')), storing('A', 'Xy'), undo(1)], { A: 'xXy' }],
  ['one of two twins back in another collection', { A: 'xXy', B: 'z' }, [offer(1, deleting('A', 'x')), storing('B', 'zX'), undo(1)], { A: 'xXy', B: 'zX' }],
  ['one of two identical tabs back in the collection', { A: 'xyx' }, [offer(1, deleting('A', 'x')), storing('A', 'xy'), undo(1)], { A: 'xyx' }],
  ['the collection emptied by a move since', { A: 'xy', Copy: 'xy', B: 'z' }, [offer(1, deleting('A', 'x')), moving('y', 'A', 'B'), deleting('Copy', 'y'), undo(1)], { A: 'x', Copy: 'x', B: 'zy' }],
  ['a twin moved into the collection since', { A: 'xy', Copy: 'xy' }, [offer(1, deleting('A', 'x')), moving('x', 'Copy', 'A'), undo(1)], { A: 'yx', Copy: 'y' }],
  ['a deleted tab back in another collection', { A: 'xyz', B: 'w' }, [offer(1, deleting('A', 'xy')), storing('B', 'wy'), undo(1)], { A: 'xyz', B: 'wy' }],
  ['a deleted tab back in its collection with another title and URL', { A: 'xyz' }, [offer(1, deleting('A', 'x')), storing('A', 'Xyz'), undo(1)], { A: 'Xxyz' }],
  ['the tab before it moved out since', { A: 'vyx', B: 'z' }, [offer(1, deleting('A', 'x')), moving('y', 'A', 'B'), undo(1)], { A: 'vx', B: 'zy' }],
  ['a twin of the tab before it added since', { A: 'xy' }, [offer(1, deleting('A', 'y')), storing('A', 'xX'), undo(1)], { A: 'xyX' }],
  ['the collection deleted separately since', { A: 'xy', B: 'w' }, [offer(1, deleting('A', 'x')), removing('A'), undo(1)], { A: 'x', B: 'w' }],
];
for (const [name, start, steps, expected] of CASES) test(`undo with ${name}`, () => checkSteps(start, steps, expected));

test('undo restores a collection that has gone since as it was, with only the tabs it deleted', () => {
  const a = named('A', 'xyv', { name: 'Reading', folderId: 'f', position: 2, starred: true, locked: false, custom: { kept: true } });
  const { collections } = undoAfter(tree(a, named('B', 'z')), deleting('A', 'xv'), editing('A', (c) => renameCollection(c, 'Later', 300)), removing('A'));
  assert.deepEqual(collections, [named('B', 'z'), { ...a, updatedAt: 900, tabs: ['x', 'v'].map(tabOf) }]);
});

test('undo restores a collection that holds one tab id twice', () => {
  const cases = [
    ['zxXy', 'y'],
    ['zxxy', 'y'],
    ['zxXy', 'x'],
    ['yxy', 'x'],
    ['Xyxz', 'y'],
  ];
  for (const [letters, deleted] of cases) {
    const before = tree(named('A', letters), named('B', 'w'));
    assert.deepEqual(contents(undoAfter(before, deleting('A', deleted))), { A: letters, B: 'w' });
    assert.deepEqual(contents(undoAfter(before, deleting('A', deleted), moving('w', 'B', 'A'))), { A: `${letters}w` }, 'with a tab added since');
  }
});

test('undo restores a collection unchanged since exactly as it was', () => {
  const before = tree(named('A', 'xyv', { folderId: 'f', position: 2, starred: true, custom: { kept: true } }), named('B', 'z'));
  const [a, b] = before.collections;
  for (const change of [deleting('A', 'xv'), () => ({ deleted: ['A'] }), () => ({ changed: [named('A', 'vy', { name: 'Other', updatedAt: 200 })] })]) {
    const { collections } = undoAfter(before, change);
    assert.deepEqual(collections.toSorted((c, d) => c.id.localeCompare(d.id)), [{ ...a, updatedAt: 900 }, b]);
  }
});

test('undo leaves every tab, moved or put back, complete', () => {
  const tab = (id, title, url) => ({ id, title, url });
  const [x, y, v] = [tab('id-1', 'Trains', 'https://rail.test/x'), tab('id-2', 'Maps', 'https://atlas.test/y'), tab('id-3', 'Weather', 'https://sky.test/v')];
  const [z, w] = [tab('id-4', 'Recipes', 'https://food.test/z?q=1#top'), tab('id-5', 'Radio', 'https://waves.test/w')];
  const a = { id: 'a', name: 'Work', createdAt: 100, updatedAt: 100, tabs: [x, y, v] };
  const b = { id: 'b', name: 'Home', createdAt: 110, updatedAt: 110, tabs: [z, w] };
  const move = (from, to, { id }, now) => (t) => moveTab(t.collections, from, id, to, null, now);
  const after = undoAfter(tree(a, b), (t) => deleteTabs(t.collections, new Set([x.id]), 200), move('b', 'a', z, 300), move('a', 'b', y, 400));
  assert.deepEqual(after, tree({ ...a, updatedAt: 900, tabs: [x, v, z] }, { ...b, updatedAt: 400, tabs: [w, y] }));
});

test('undo writes nothing when everything it would put back is already there', () => {
  const before = tree(named('A', 'xy'), named('B', 'z'));
  const snapshot = captureUndo(before, deleting('A', 'x')(before));
  const current = tree(named('A', 'yx', { updatedAt: 300 }), named('B', 'z'));
  assert.deepEqual(applyUndo(snapshot, current, 900), { changed: [], deleted: [], changedFolders: [], deletedFolders: [] });
});

test('undoing removed duplicates keeps tabs added since', () => {
  const twice = named('A', 'xyz');
  twice.tabs[2].url = twice.tabs[0].url;
  const before = tree(twice, named('B', 'w'));
  assert.deepEqual(undoAfter(before, deduping('A'), moving('w', 'B', 'A')).collections[0].tabs, [...twice.tabs, tabOf('w')]);
});

test('undo puts back the tab that was removed, not the one that kept its id', () => {
  const a = named('A', 'wxX');
  a.tabs[1].url = a.tabs[0].url;
  const undone = undoAfter(tree(a, named('B', 'z')), deduping('A'), moving('z', 'B', 'A'));
  assert.deepEqual(undone.collections[0].tabs, [...a.tabs, tabOf('z')]);
});

test('undo puts a tab back after its neighbour when that has a new title', () => {
  const [x, y, z] = ['x', 'y', 'z'].map(tabOf);
  const retitled = { ...y, title: 'New title' };
  const undone = undoAfter(tree(named('A', 'xyz')), deleting('A', 'z'), editing('A', (c) => ({ ...c, tabs: [x, retitled], updatedAt: 300 })));
  assert.deepEqual(undone.collections[0].tabs, [x, retitled, z]);
});

test('undo puts a tab back beside a new one with the same title and URL', () => {
  const [x, y] = ['x', 'y'].map(tabOf);
  const saved = { ...x, id: 'tab-new' };
  const undone = undoAfter(tree(named('A', 'xy')), deleting('A', 'x'), editing('A', (c) => ({ ...c, tabs: [y, saved], updatedAt: 300 })));
  assert.deepEqual(undone.collections[0].tabs, [x, y, saved]);
});

test('undo keeps the order of tabs reordered in the same millisecond as the deletion', () => {
  const reorder = (t) => moveTab(t.collections, 'A', idOf('z'), 'A', idOf('y'), 200);
  assert.deepEqual(contents(undoAfter(tree(named('A', 'xyz')), deleting('A', 'x'), reorder)), { A: 'zxy' });
});

test('undo puts a tab back beside one with its id and only another title, or only another URL', () => {
  const [x, y] = ['x', 'y'].map(tabOf);
  for (const back of [{ ...x, title: 'New title' }, { ...x, url: 'https://site.test/new' }]) {
    const undone = undoAfter(tree(named('A', 'xy')), deleting('A', 'x'), editing('A', (c) => ({ ...c, tabs: [back, y], updatedAt: 300 })));
    assert.deepEqual(undone.collections[0].tabs, [back, x, y]);
  }
});

test('undoing a deleted folder leaves what has been moved or edited since', () => {
  const folder = (id, parentId) => ({ id, name: id, parentId, createdAt: 100, updatedAt: 100 });
  const before = {
    collections: [named('A', 'x', { folderId: 'middle' }), named('B', 'y', { folderId: 'middle' })],
    folders: [folder('outer', null), folder('middle', 'outer'), folder('inner', 'middle'), folder('deep', 'middle')],
  };
  const { collections, folders } = undoAfter(
    before,
    (t) => deleteFolder(t.folders, t.collections, 'middle', 200),
    editing('A', (c) => moveCollection(c, null, 300)),
    editing('B', (c) => renameCollection(c, 'Reading', 300)),
    (t) => ({ changedFolders: [moveFolder(t.folders, 'inner', null, 300)] }),
  );
  const [a, b] = ['A', 'B'].map((id) => collections.find((c) => c.id === id));
  assert.equal(a.folderId, null, 'moved since');
  assert.deepEqual([b.folderId, b.name], ['middle', 'Reading']);
  const parents = Object.fromEntries(folders.map((f) => [f.id, f.parentId]));
  assert.deepEqual(parents, { outer: null, middle: 'outer', inner: null, deep: 'middle' });
});

test('undoing a deleted folder leaves deleted what was in it and has been deleted since', () => {
  const folder = (id, parentId) => ({ id, name: id, parentId, createdAt: 100, updatedAt: 100 });
  const before = {
    collections: [named('A', 'x', { folderId: 'middle' }), named('B', 'y', { folderId: 'middle' })],
    folders: [folder('outer', null), folder('middle', 'outer'), folder('inner', 'middle')],
  };
  const { collections, folders } = undoAfter(
    before,
    (t) => deleteFolder(t.folders, t.collections, 'middle', 200),
    removing('A'),
    (t) => deleteFolder(t.folders, t.collections, 'inner', 300),
  );
  assert.deepEqual(collections, [{ ...before.collections[1], updatedAt: 900 }]);
  assert.deepEqual(folders, [before.folders[0], { ...before.folders[1], updatedAt: 900 }]);
});
