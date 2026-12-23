import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree } from '../src/lib/collections.js';
import {
  ALL,
  blankState,
  deletedMessage,
  deletedTabsMessage,
  deletePatch,
  deletesItem,
  editableCount,
  formatLabel,
  holdsAll,
  isKnown,
  menuClick,
  movedMessage,
  moveChoices,
  newFolderParentId,
  pageView,
  parentFolderId,
  pickingKey,
  plural,
  privateWindowStatus,
  rowClick,
  samePicked,
  savedAt,
  shownId,
} from '../src/lib/tabstore-page.js';

// Work holds Inner (which holds "in") and "work"; Play is empty; "top" is at the top level.
const folders = [
  { id: 'w', name: 'Work', parentId: null, createdAt: 1 },
  { id: 'i', name: 'Inner', parentId: 'w', createdAt: 1 },
  { id: 'p', name: 'Play', parentId: null, createdAt: 1 },
];
const tabs = (...titles) => titles.map((title) => ({ id: `t-${title}`, url: `https://${title}.test/`, title }));
const collections = [
  { id: 'top', name: 'Top', folderId: null, tabs: tabs('apple', 'pear'), createdAt: 3 },
  { id: 'work', name: 'Desk', folderId: 'w', tabs: tabs('plum'), createdAt: 2 },
  { id: 'in', name: '', folderId: 'i', tabs: tabs('fig'), createdAt: 1 },
];
const tree = buildTree(folders, collections);
const view = (id, query = '') => pageView(collections, folders, tree, id, query);
const shownTitles = (v) => v.shown.map(({ collection, tabs }) => `${collection.id}:${tabs.map((t) => t.title)}`);

test('plural adds an s to anything but one', () => {
  assert.equal(plural(0, 'tab'), '0 tabs');
  assert.equal(plural(1, 'tab'), '1 tab');
  assert.equal(plural(2, 'link'), '2 links');
});

test('formatLabel is the name, or when it was saved for a collection without one', () => {
  assert.equal(formatLabel(collections[0]), 'Top');
  assert.equal(formatLabel(collections[2]), savedAt(collections[2]));
  assert.equal(savedAt({ createdAt: 0 }), new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(0));
});

test('shownId keeps a selection that exists and otherwise falls back to the first collection, then folder', () => {
  assert.equal(shownId('work', collections, folders, tree), 'work');
  assert.equal(shownId('i', collections, folders, tree), 'i');
  assert.equal(shownId(ALL, collections, folders, tree), ALL);
  assert.equal(shownId('gone', collections, folders, tree), 'top');
  assert.equal(shownId('', collections, folders, tree), 'top');
  assert.equal(shownId('gone', [], folders, buildTree(folders, [])), 'p', 'Play sorts before Work');
  assert.equal(shownId('gone', [], [], buildTree([], [])), '');
});

test('pageView shows one collection, with its menu', () => {
  const v = view('work');
  assert.deepEqual(shownTitles(v), ['work:plum']);
  assert.equal(v.folderNode, null);
  assert.equal(v.selectedItem, collections[1]);
  assert.equal(v.actionable, true);
});

test('pageView shows a folder with its own collections, and the folder as the selected item', () => {
  const v = view('w');
  assert.equal(v.folderNode.folder.name, 'Work');
  assert.equal(v.selectedItem, folders[0]);
  assert.deepEqual(shownTitles(v), ['work:plum'], 'not the collections in Inner');
  assert.equal(v.actionable, true);
  assert.deepEqual(shownTitles(view('p')), [], 'an empty folder shows no collections');
});

test('pageView shows every collection in sidebar order for "all", with no item menu', () => {
  const v = view(ALL);
  assert.deepEqual(shownTitles(v), ['in:fig', 'work:plum', 'top:apple,pear']);
  assert.equal(v.folderNode, null);
  assert.equal(v.selectedItem, undefined);
  assert.equal(v.actionable, false);
});

test('pageView shows search results instead, trimmed, and the menu only while they show the open item', () => {
  const open = view('top', '  pear ');
  assert.equal(open.query, 'pear');
  assert.deepEqual(shownTitles(open), ['top:pear']);
  assert.equal(open.actionable, true);
  const hidden = view('work', 'pear');
  assert.deepEqual(shownTitles(hidden), ['top:pear']);
  assert.equal(hidden.actionable, false, 'the open collection is not among the results');
  const folder = view('w', 'plum');
  assert.equal(folder.folderNode.folder.id, 'w');
  assert.deepEqual(shownTitles(folder), ['work:plum']);
  assert.equal(folder.actionable, false, 'a search hides the open folder');
  assert.equal(view('top', '   ').query, '', 'spaces are no search');
});

const picked = (...ids) => ({ selected: new Set(ids), anchor: ids[0] ?? null });

test('editableCount counts the picked tabs in unlocked collections', () => {
  assert.equal(editableCount([{ locked: false, tabs: [1, 2] }, { locked: true, tabs: [3] }, { tabs: [4] }]), 3);
  assert.equal(editableCount([]), 0);
});

test('samePicked compares which tabs are picked, not the anchor or the order', () => {
  assert.equal(samePicked(picked('a', 'b'), { selected: new Set(['b', 'a']), anchor: 'b' }), true);
  assert.equal(samePicked(picked('a', 'b'), picked('a')), false);
  assert.equal(samePicked(picked('a', 'b'), picked('a', 'c')), false);
  assert.equal(samePicked(picked(), picked()), true);
});

test('deletedTabsMessage counts the tabs a patch removed', () => {
  const before = { collections };
  assert.equal(deletedTabsMessage(before, { changed: [{ ...collections[0], tabs: [] }], deleted: [] }), 'Deleted 2 tabs.');
  assert.equal(deletedTabsMessage(before, { changed: [], deleted: ['work'] }), 'Deleted 1 tab.');
});

test('movedMessage says how many tabs move where, leaving out locked ones and those already there', () => {
  const cols = [...collections, { id: 'safe', name: 'Safe', locked: true, tabs: tabs('kiwi'), createdAt: 4 }];
  const ids = new Set(['top/t-apple', 'work/t-plum', 'safe/t-kiwi']);
  assert.equal(movedMessage(cols, ids, 'work'), 'Moved 1 tab to Desk.', 'plum is already in Desk and kiwi is locked');
  assert.equal(movedMessage(cols, ids, null), 'Moved 2 tabs to a new collection.');
  assert.equal(movedMessage(cols, ids, 'in'), `Moved 2 tabs to ${savedAt(collections[2])}.`);
  assert.equal(movedMessage(cols, ids, 'gone'), '');
});

test('pickingKey is Escape to clear and Ctrl or Cmd+A alone to pick every shown tab', () => {
  assert.equal(pickingKey({ key: 'Escape' }), 'clear');
  assert.equal(pickingKey({ key: 'a', ctrlKey: true }), 'all');
  assert.equal(pickingKey({ key: 'A', metaKey: true }), 'all');
  assert.equal(pickingKey({ key: 'a' }), null);
  assert.equal(pickingKey({ key: 'a', ctrlKey: true, altKey: true }), null);
  assert.equal(pickingKey({ key: 'a', ctrlKey: true, shiftKey: true }), null);
  assert.equal(pickingKey({ key: 'c', ctrlKey: true }), null);
});

test('parentFolderId is the folder holding a folder or collection, or null', () => {
  assert.equal(parentFolderId('i', collections, folders), 'w');
  assert.equal(parentFolderId('in', collections, folders), 'i');
  assert.equal(parentFolderId('w', collections, folders), null);
  assert.equal(parentFolderId('top', collections, folders), null);
  assert.equal(parentFolderId('gone', collections, folders), null);
  assert.equal(parentFolderId('lost', [{ id: 'lost', folderId: 'deleted-elsewhere' }], folders), null);
});

test('newFolderParentId puts a new folder inside the open folder or beside the open collection', () => {
  assert.equal(newFolderParentId('w', collections, folders), 'w');
  assert.equal(newFolderParentId('in', collections, folders), 'i');
  assert.equal(newFolderParentId('top', collections, folders), null);
  assert.equal(newFolderParentId(ALL, collections, folders), null);
});

test('deletePatch deletes an unlocked collection, and a folder by moving what was in it up a level', () => {
  const before = { collections, folders };
  assert.deepEqual(deletePatch(before, 'top'), { deleted: ['top'] });
  const locked = { collections: [{ ...collections[0], locked: true }], folders };
  assert.deepEqual(deletePatch(locked, 'top'), {}, 'a locked collection stays');
  assert.deepEqual(deletePatch(before, 'gone'), {});
  const patch = deletePatch(before, 'i');
  assert.deepEqual(patch.deletedFolders, ['i']);
  assert.deepEqual(patch.changed.map((c) => [c.id, c.folderId]), [['in', 'w']], 'its collection moves into Work');
  assert.deepEqual(deletePatch(before, 'w').changedFolders.map((f) => [f.id, f.parentId]), [['i', null]], 'its folder moves to the top level');
});

test('deletedMessage names what was deleted and where its contents went', () => {
  const before = { collections, folders };
  assert.equal(deletedMessage(before, deletePatch(before, 'top'), 'top'), 'Deleted “Top”.');
  assert.equal(deletedMessage(before, deletePatch(before, 'in'), 'in'), `Deleted “${savedAt(collections[2])}”.`);
  assert.equal(deletedMessage(before, deletePatch(before, 'p'), 'p'), 'Deleted “Play”.', 'an empty folder');
  assert.equal(deletedMessage(before, deletePatch(before, 'i'), 'i'), 'Deleted “Inner”. What was in it moved to “Work”.');
  assert.equal(deletedMessage(before, deletePatch(before, 'w'), 'w'), 'Deleted “Work”. What was in it moved to the top level.');
  const onlyFolders = { collections: [], folders };
  assert.equal(deletedMessage(onlyFolders, deletePatch(onlyFolders, 'w'), 'w'), 'Deleted “Work”. What was in it moved to the top level.', 'a folder holding only a folder');
  const onlyCollections = { collections, folders: folders.filter((f) => f.id !== 'i') };
  assert.equal(deletedMessage(onlyCollections, deletePatch(onlyCollections, 'w'), 'w'), 'Deleted “Work”. What was in it moved to the top level.', 'a folder holding only a collection');
});

test('moveChoices offers the top level and every folder by depth, never a folder into itself', () => {
  const pad = (depth) => '\u00a0\u00a0\u00a0'.repeat(depth);
  assert.deepEqual(moveChoices('in', collections, folders, tree), {
    title: savedAt(collections[2]),
    current: 'i',
    options: [
      { value: '', text: 'Top level' },
      { value: 'p', text: `${pad(1)}Play` },
      { value: 'w', text: `${pad(1)}Work` },
      { value: 'i', text: `${pad(2)}Inner` },
    ],
  });
  assert.deepEqual(moveChoices('w', collections, folders, tree), {
    title: 'Work',
    current: '',
    options: [{ value: '', text: 'Top level' }, { value: 'p', text: `${pad(1)}Play` }],
  });
  assert.equal(moveChoices('i', collections, folders, tree).current, 'w');
  assert.equal(moveChoices('top', collections, folders, tree).current, '');
});

test('isKnown is true for "all" and saved collections and folders only', () => {
  assert.deepEqual(
    [ALL, 'top', 'w', 'gone', ''].map((id) => isKnown(id, collections, folders)),
    [true, true, true, false, false],
  );
});

test('deletesItem is whether a patch deletes this collection or folder', () => {
  assert.equal(deletesItem({ deleted: ['top'] }, 'top'), true);
  assert.equal(deletesItem({ deletedFolders: ['w'], changed: [] }, 'w'), true);
  assert.equal(deletesItem({ deleted: ['top'], deletedFolders: [] }, 'w'), false);
  assert.equal(deletesItem({ changed: [] }, 'top'), false);
});

test('menuClick runs an enabled action on the selected item, and arms Delete first', () => {
  const page = { selectedId: 'top', actionable: true };
  assert.equal(menuClick({ action: 'copy' }, 'top', page), 'run');
  assert.equal(menuClick({ action: 'delete' }, 'top', page), 'arm');
  assert.equal(menuClick({ action: 'delete', armedFor: 'work' }, 'top', page), 'arm', 'armed for another item');
  assert.equal(menuClick({ action: 'delete', armedFor: 'top' }, 'top', page), 'run');
});

test('menuClick ignores clicks off an action, on a disabled one, or when the menu no longer applies', () => {
  const page = { selectedId: 'top', actionable: true };
  assert.equal(menuClick(null, 'top', page), '');
  assert.equal(menuClick({ action: undefined }, 'top', page), '');
  assert.equal(menuClick({ action: 'copy', disabled: true }, 'top', page), '');
  assert.equal(menuClick({ action: 'copy' }, 'work', page), '', 'opened for another item');
  assert.equal(menuClick({ action: 'copy' }, 'top', { ...page, actionable: false }), '');
});

test('privateWindowStatus counts the tabs opened, says when none could, and nothing without a window', () => {
  assert.equal(privateWindowStatus(2, 'a private window'), 'Opened 2 tabs in a private window.');
  assert.equal(privateWindowStatus(1, 'a private window'), 'Opened 1 tab in a private window.');
  assert.equal(privateWindowStatus(0, 'an incognito window'), 'None of these tabs can open in an incognito window.');
  assert.equal(privateWindowStatus(null, 'a private window'), '');
});

test('rowClick opens a tab from its link and otherwise picks it, leaving the row buttons alone', () => {
  const keys = (mods = {}) => ({ ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
  assert.equal(rowClick('move', keys()), null);
  assert.equal(rowClick('remove', keys({ ctrlKey: true })), null);
  assert.equal(rowClick('open', keys()), 'open');
  assert.deepEqual(rowClick('open', keys({ ctrlKey: true })), { range: false, toggle: true });
  assert.deepEqual(rowClick('open', keys({ metaKey: true })), { range: false, toggle: true });
  assert.deepEqual(rowClick('open', keys({ shiftKey: true })), { range: true, toggle: false });
  assert.deepEqual(rowClick('pick', keys()), { range: false, toggle: true });
  assert.deepEqual(rowClick('pick', keys({ shiftKey: true })), { range: true, toggle: true });
  assert.deepEqual(rowClick('', keys()), { range: false, toggle: true });
  assert.deepEqual(rowClick('', keys({ shiftKey: true })), { range: true, toggle: true });
});

test('blankState says there are no saved tabs only once they were read and there are none', () => {
  const state = (initialised, failed, hasContent) => blankState({ initialised, failed, hasContent });
  assert.equal(state(false, false, false), '', 'loading');
  assert.equal(state(false, true, false), 'failed');
  assert.equal(state(true, false, false), 'empty');
  assert.equal(state(true, true, false), 'failed', 'a later read failed');
  assert.equal(state(true, false, true), '');
  assert.equal(state(true, true, true), '', 'what was read before stays');
});

test('holdsAll is whether a collection already has every picked tab', () => {
  const [top] = collections;
  assert.equal(holdsAll(top, new Set(['top/t-apple', 'top/t-pear'])), true);
  assert.equal(holdsAll(top, new Set(['top/t-apple'])), true);
  assert.equal(holdsAll(top, new Set(['top/t-apple', 'work/t-plum'])), false);
  assert.equal(holdsAll(top, new Set(['work/t-apple'])), false, 'a tab with its id in another collection');
  assert.equal(holdsAll(top, new Set()), false, 'nothing picked');
});

test('parentFolderId is the nearest folder above, however deep', () => {
  const deep = [...folders, { id: 'd', name: 'Deep', parentId: 'i', createdAt: 1 }];
  assert.equal(parentFolderId('d', collections, deep), 'i');
});
