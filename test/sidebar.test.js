import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree } from '../src/lib/collections.js';
import { findNode, isTypeaheadKey, openState, reveal, setOpen, tabStop, treeKey, typeahead, visibleRows } from '../src/lib/sidebar.js';

// Alpha holds Bravo (which holds x) and z; Charlie is empty; y is at the top level.
const folders = [
  { id: 'a', name: 'Alpha', parentId: null, createdAt: 1 },
  { id: 'b', name: 'Bravo', parentId: 'a', createdAt: 1 },
  { id: 'c', name: 'Charlie', parentId: null, createdAt: 1 },
];
const tab = { id: 't', url: 'https://t.test/', title: 'T' };
const collections = [
  { id: 'x', name: 'Xray', folderId: 'b', tabs: [tab], createdAt: 1 },
  { id: 'y', name: '', folderId: null, tabs: [tab], createdAt: 2 },
  { id: 'z', name: 'Zulu', folderId: 'a', tabs: [tab], createdAt: 3 },
];
const tree = buildTree(folders, collections);
const labelOf = (c) => c.name || `saved ${c.createdAt}`;
const rows = (...open) => visibleRows(tree, new Set(open), labelOf);
const outline = (list) => list.map((r) => `${r.parentId ?? '-'}>${r.id}${{ true: '+', false: '·' }[r.open] ?? ''}`);

test('findNode finds a folder at any depth and nothing else', () => {
  assert.equal(findNode('a', tree).folder.name, 'Alpha');
  assert.equal(findNode('b', tree).collections[0].id, 'x');
  assert.equal(findNode('x', tree), null, 'a collection is not a folder node');
  assert.equal(findNode('gone', tree), null);
});

test('openState is open or closed for a folder with contents, and undefined for an empty one', () => {
  assert.equal(openState(findNode('a', tree), new Set(['a'])), true);
  assert.equal(openState(findNode('a', tree), new Set()), false);
  assert.equal(openState(findNode('c', tree), new Set(['c'])), undefined);
});

test('visibleRows lists folders then collections, with open folders showing their contents', () => {
  assert.deepEqual(outline(rows()), ['->a·', '->c', '->y']);
  assert.deepEqual(outline(rows('a')), ['->a+', 'a>b·', 'a>z', '->c', '->y']);
  assert.deepEqual(outline(rows('a', 'b')), ['->a+', 'a>b+', 'b>x', 'a>z', '->c', '->y']);
  assert.deepEqual(outline(rows('b')), ['->a·', '->c', '->y'], 'a folder inside a closed one stays hidden');
  assert.deepEqual(rows('a').map((r) => r.label), ['Alpha', 'Bravo', 'Zulu', 'Charlie', 'saved 2']);
});

test('tabStop is the focused item, else the selected one, else the first, while they are on screen', () => {
  const list = rows('a');
  assert.equal(tabStop(list, 'z', 'y'), 'z');
  assert.equal(tabStop(list, 'x', 'y'), 'y', 'x is inside closed Bravo');
  assert.equal(tabStop(list, '', 'x'), 'a');
  assert.equal(tabStop([], 'a', 'b'), '');
});

test('setOpen opens and closes a folder without changing the set it was given', () => {
  const before = new Set(['a']);
  assert.equal(setOpen(before, 'a', true), before, 'already open');
  assert.equal(setOpen(before, 'b', false), before, 'already closed');
  assert.deepEqual([...setOpen(before, 'b', true)], ['a', 'b']);
  assert.deepEqual([...setOpen(before, 'a', false)], []);
  assert.deepEqual([...before], ['a']);
});

test('reveal opens every folder above an item so the tree shows it', () => {
  const none = new Set();
  assert.deepEqual([...reveal(none, 'x', collections, folders)].sort(), ['a', 'b'], 'a collection opens its own folder too');
  assert.deepEqual([...reveal(none, 'b', collections, folders)], ['a'], 'a folder opens its parents only');
  assert.deepEqual([...reveal(new Set(['c']), 'z', collections, folders)].sort(), ['a', 'c'], 'and keeps what was open');
  const open = new Set(['a', 'b']);
  assert.equal(reveal(open, 'x', collections, folders), open, 'the same set when nothing needs opening');
  assert.equal(reveal(none, 'a', collections, folders), none, 'a top-level folder');
  assert.equal(reveal(none, 'y', collections, folders), none, 'a top-level collection');
  assert.equal(reveal(none, 'all', collections, folders), none);
  const lost = [{ id: 'l', folderId: 'gone', tabs: [] }];
  assert.equal(reveal(none, 'l', lost, folders), none, 'a collection whose folder is gone shows at the top level');
});

test('treeKey moves along the visible items, opens and closes folders and chooses items', () => {
  const list = rows('a');
  assert.deepEqual(treeKey(list, 'a', 'ArrowDown'), { focus: 'b' });
  assert.deepEqual(treeKey(list, 'y', 'ArrowDown'), { focus: undefined });
  assert.deepEqual(treeKey(list, 'b', 'ArrowUp'), { focus: 'a' });
  assert.deepEqual(treeKey(list, 'a', 'ArrowUp'), { focus: undefined });
  assert.deepEqual(treeKey(list, 'z', 'Home'), { focus: 'a' });
  assert.deepEqual(treeKey(list, 'a', 'End'), { focus: 'y' });
  assert.deepEqual(treeKey(list, 'b', 'ArrowRight'), { expand: true }, 'Right opens a closed folder');
  assert.deepEqual(treeKey(list, 'a', 'ArrowRight'), { focus: 'b' }, 'Right on an open folder goes to its first item');
  assert.deepEqual(treeKey(list, 'z', 'ArrowRight'), { focus: null }, 'Right on a collection does nothing');
  assert.deepEqual(treeKey(list, 'c', 'ArrowRight'), { focus: null }, 'nor on an empty folder');
  assert.deepEqual(treeKey(list, 'a', 'ArrowLeft'), { expand: false }, 'Left closes an open folder');
  assert.deepEqual(treeKey(list, 'z', 'ArrowLeft'), { focus: 'a' }, 'Left goes to the parent');
  assert.deepEqual(treeKey(list, 'b', 'ArrowLeft'), { focus: 'a' }, 'from a closed folder too');
  assert.deepEqual(treeKey(list, 'y', 'ArrowLeft'), { focus: null }, 'not past the top level');
  assert.deepEqual(treeKey(list, 'z', 'Enter'), { choose: true });
  assert.deepEqual(treeKey(list, 'c', ' '), { choose: true });
  assert.equal(treeKey(list, 'a', 'x'), null);
  assert.equal(treeKey(list, 'a', 'toString'), null);
});

test('isTypeaheadKey takes printable characters except "/" and spaces', () => {
  assert.equal(isTypeaheadKey('c'), true);
  assert.equal(isTypeaheadKey('7'), true);
  assert.equal(isTypeaheadKey('/'), false);
  assert.equal(isTypeaheadKey(' '), false);
  assert.equal(isTypeaheadKey('\u00a0'), false);
  assert.equal(isTypeaheadKey('Tab'), false);
});

test('typeahead jumps to the next item starting with the typed text, wrapping round', () => {
  const list = [{ id: '1', label: 'Cat' }, { id: '2', label: 'Cow' }, { id: '3', label: 'Dog' }];
  assert.equal(typeahead(list, '1', 'c'), '2', 'a first letter starts after the current item');
  assert.equal(typeahead(list, '2', 'c'), '1', 'and wraps round');
  assert.equal(typeahead(list, '1', 'ca'), '1', 'more letters keep the current item while it matches');
  assert.equal(typeahead(list, '2', 'ca'), '1');
  assert.equal(typeahead(list, '3', 'd'), '3', 'the only match is the current item');
  assert.equal(typeahead(list, '1', 'q'), undefined);
  assert.equal(typeahead(rows('a'), 'a', 's'), 'y', 'a collection goes by its shown label');
});
