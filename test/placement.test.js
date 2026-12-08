import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropPlace, isTabLike, placeCollection, placeFolder, placeTab, reorderBefore } from '../src/lib/placement.js';

const tab = { kind: 'tab', tabId: 't', collectionId: 'c' };
const outside = { kind: 'outside' };
const collection = { kind: 'collection', id: 'c' };
const folder = { kind: 'folder', id: 'f' };
const open = { id: 'z', locked: false, half: 'before', topLevel: false };
const locked = { ...open, locked: true };

test('isTabLike is a saved tab or a link from outside', () => {
  assert.deepEqual([tab, outside, collection, folder].map(isTabLike), [true, true, false, false]);
});

test('a tab row takes tabs and links above or below it, unless its collection is locked', () => {
  assert.equal(dropPlace('tab', tab, open), 'before');
  assert.equal(dropPlace('tab', outside, { ...open, half: 'after' }), 'after');
  assert.equal(dropPlace('tab', tab, locked), null);
  assert.equal(dropPlace('tab', collection, open), null);
  assert.equal(dropPlace('tab', folder, open), null);
});

test('a collection in the main pane takes tabs and links into it, unless it is locked', () => {
  assert.equal(dropPlace('tabs', tab, open), 'into');
  assert.equal(dropPlace('tabs', outside, open), 'into');
  assert.equal(dropPlace('tabs', tab, locked), null);
  assert.equal(dropPlace('tabs', collection, open), null);
});

test('a collection in the sidebar takes collections above or below it and tabs into it', () => {
  assert.equal(dropPlace('collection', collection, { ...open, half: 'after' }), 'after');
  assert.equal(dropPlace('collection', collection, locked), 'before', 'a locked collection still moves');
  assert.equal(dropPlace('collection', tab, open), 'into');
  assert.equal(dropPlace('collection', outside, open), 'into');
  assert.equal(dropPlace('collection', tab, locked), null);
  assert.equal(dropPlace('collection', folder, open), null);
});

test('a folder takes collections and other folders into it, but not itself or tabs', () => {
  assert.equal(dropPlace('folder', collection, { ...open, id: 'f' }), 'into');
  assert.equal(dropPlace('folder', folder, open), 'into');
  assert.equal(dropPlace('folder', folder, { ...open, id: 'f' }), null);
  assert.equal(dropPlace('folder', tab, open), null);
  assert.equal(dropPlace('folder', outside, open), null);
});

test('empty space in the main pane makes a new collection from tabs and links', () => {
  assert.equal(dropPlace('new', tab, {}), 'into');
  assert.equal(dropPlace('new', outside, {}), 'into');
  assert.equal(dropPlace('new', collection, {}), null);
  assert.equal(dropPlace('new', folder, {}), null);
});

test('the sidebar takes tabs and links, and moves nested collections and folders to the top level', () => {
  assert.equal(dropPlace('sidebar', tab, { topLevel: true }), 'into');
  assert.equal(dropPlace('sidebar', outside, { topLevel: true }), 'into');
  assert.equal(dropPlace('sidebar', collection, { topLevel: false }), 'into');
  assert.equal(dropPlace('sidebar', folder, { topLevel: false }), 'into');
  assert.equal(dropPlace('sidebar', collection, { topLevel: true }), null, 'already there');
  assert.equal(dropPlace('sidebar', folder, { topLevel: true }), null);
});

const saved = (id, titles, extra = {}) => ({ id, name: id, createdAt: 1, tabs: titles.map((t) => ({ id: t, url: `https://${t}.test/`, title: t })), ...extra });
const tabsOf = (patch) => Object.fromEntries(patch.changed.map((c) => [c.id, c.tabs.map((t) => t.id)]));

test('placeTab moves a tab within or between collections, or into a new one', () => {
  const cols = [saved('a', ['a1', 'a2', 'a3']), saved('b', ['b1'])];
  assert.deepEqual(tabsOf(placeTab(cols, { collectionId: 'a', tabId: 'a3' }, 'a', 'a1')), { a: ['a3', 'a1', 'a2'] });
  assert.deepEqual(tabsOf(placeTab(cols, { collectionId: 'a', tabId: 'a1' }, 'b')), { a: ['a2', 'a3'], b: ['b1', 'a1'] }, 'to the end');
  const fresh = placeTab(cols, { collectionId: 'b', tabId: 'b1' }, null);
  assert.deepEqual(fresh.deleted, ['b'], 'the emptied collection goes');
  assert.equal(fresh.changed.length, 1);
  assert.notEqual(fresh.changed[0].id, 'b');
  assert.deepEqual(fresh.changed[0].tabs.map((t) => t.id), ['b1']);
});

test('placeCollection reorders a collection among those in its folder, or moves it to another', () => {
  const cols = [
    saved('top1', [], { position: 1 }),
    saved('top2', [], { position: 2 }),
    saved('in1', [], { position: 1, folderId: 'f' }),
    saved('in2', [], { position: 2, folderId: 'f' }),
  ];
  const order = (patch) => patch.changed.map((c) => [c.id, c.folderId ?? null, c.position]);
  assert.deepEqual(order(placeCollection(cols, 'top2', 'top1')), [['top2', null, 0]], 'before top1, keeping its folder');
  assert.deepEqual(order(placeCollection(cols, 'top1', null)), [['top1', null, 3]], 'to the end');
  assert.deepEqual(order(placeCollection(cols, 'top1', 'in1', 'f')), [['top1', 'f', 0]], 'into the folder before in1');
  assert.deepEqual(order(placeCollection(cols, 'top1', 'in2', 'f')), [['top1', 'f', 1]], 'only its folder changes when its position already fits');
  assert.deepEqual(order(placeCollection(cols, 'in2', null, null)), [['in2', null, 3]], 'to the end of the top level');
  assert.deepEqual(placeCollection(cols, 'in2', null, 'f'), {}, 'already last in its folder');
  assert.deepEqual(placeCollection(cols, 'top2', null), {}, 'already last');
  assert.deepEqual(placeCollection(cols, 'gone', null), {});
  const alone = [saved('only', [], { position: 1 })];
  assert.deepEqual(order(placeCollection(alone, 'only', null, 'f')), [['only', 'f', 1]], 'into an empty folder');
});

test('placeFolder moves a folder, but never into itself or a folder inside it', () => {
  const flds = [
    { id: 'a', name: 'A', parentId: null },
    { id: 'b', name: 'B', parentId: 'a' },
  ];
  assert.deepEqual(placeFolder(flds, 'b', null).changedFolders.map((f) => [f.id, f.parentId]), [['b', null]]);
  assert.deepEqual(placeFolder(flds, 'a', 'b'), { changedFolders: [] }, 'into its own child');
  assert.deepEqual(placeFolder(flds, 'b', 'a'), { changedFolders: [] }, 'already there');
  assert.deepEqual(placeFolder(flds, 'gone', null), { changedFolders: [] });
});

test('reorderBefore moves an item one place up or down among its siblings', () => {
  const ids = ['x', 'y', 'z'];
  assert.equal(reorderBefore(ids, 'y', true), 'x');
  assert.equal(reorderBefore(ids, 'z', true), 'y');
  assert.equal(reorderBefore(ids, 'x', true), undefined, 'already first');
  assert.equal(reorderBefore(ids, 'x', false), 'z', 'below y means before z');
  assert.equal(reorderBefore(ids, 'y', false), null, 'to the end');
  assert.equal(reorderBefore(ids, 'z', false), undefined, 'already last');
});
