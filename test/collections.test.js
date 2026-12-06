import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newCollection,
  tabsToSave,
  tabsInScope,
  siteOf,
  excludeSite,
  removeTab,
  renameCollection,
  dedupeCollection,
  dedupeAll,
  exportText,
  importText,
  clickSelection,
  limitSelection,
  pickTabs,
  deleteTabs,
  moveTabs,
  newFolder,
  renameFolder,
  moveCollection,
  moveFolder,
  deleteFolder,
  folderPath,
  buildTree,
  flattenFolders,
  matchesQuery,
  findTabs,
  findTabByUrl,
  omniboxDescription,
} from '../src/lib/collections.js';

const EXTENSION = 'moz-extension://abc/';
const PAGE = `${EXTENSION}tabstore.html`;
const tab = (url, extra = {}) => ({ url, title: url.toUpperCase(), pinned: false, ...extra });
let n = 0;
const ids = () => `id${++n}`;

test('a saved collection keeps the tabs in order, with url and title only', () => {
  const collection = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 1000, id: ids });
  assert.equal(collection.createdAt, 1000);
  assert.equal(collection.updatedAt, 1000);
  assert.equal(collection.name, '', 'unnamed collections show their date and time');
  assert.deepEqual(collection.tabs.map((t) => t.url), ['https://a.test/', 'https://b.test/']);
  assert.deepEqual(Object.keys(collection.tabs[0]).sort(), ['id', 'title', 'url']);
});

test('saving skips pinned tabs and TabStore\'s own pages', () => {
  const tabs = [tab('https://a.test/', { pinned: true }), tab(PAGE), tab(`${EXTENSION}options.html`), tab('https://b.test/')];
  assert.deepEqual(tabsToSave(tabs, EXTENSION).map((t) => t.url), ['https://b.test/']);
});

test('saving skips tabs from excluded sites, matched by exact host name', () => {
  const tabs = [tab('https://a.test/x'), tab('http://a.test:8080/'), tab('https://sub.a.test/'), tab('https://b.test/')];
  assert.deepEqual(tabsToSave(tabs, EXTENSION, ['a.test']).map((t) => t.url), ['https://sub.a.test/', 'https://b.test/']);
});
test('excluding a site adds its host name once, and ignores URLs with no site', () => {
  assert.equal(siteOf('https://a.test:8080/x?y'), 'a.test');
  assert.equal(siteOf('file:///home/a.html'), '');
  assert.equal(siteOf('not a url'), '');
  const sites = excludeSite(excludeSite([], 'https://b.test/'), 'https://a.test/x');
  assert.deepEqual(sites, ['a.test', 'b.test']);
  assert.equal(excludeSite(sites, 'https://a.test/y'), sites);
  assert.equal(excludeSite(sites, 'about:blank'), sites);
});
test('each save scope takes the right tabs of the window, in tab order', () => {
  // Five tabs, out of order; tabs 1 and 2 are grouped and selected, tab 2 is the one clicked.
  const tabs = [4, 0, 2, 1, 3].map((index) => ({
    id: `t${index}`,
    index,
    groupId: index === 1 || index === 2 ? 7 : -1,
    highlighted: index === 1 || index === 2,
  }));
  const clicked = tabs.find((t) => t.index === 2);
  const pick = (scope, on = clicked) => tabsInScope(scope, tabs, on).map((t) => t.index);
  assert.deepEqual(pick('window'), [0, 1, 2, 3, 4]);
  assert.deepEqual(pick('group'), [1, 2]);
  assert.deepEqual(pick('group', tabs[0]), [], 'a tab with no group saves nothing');
  assert.deepEqual(pick('selected'), [1, 2]);
  assert.deepEqual(pick('this'), [2]);
  assert.deepEqual(pick('others'), [0, 1, 3, 4]);
  assert.deepEqual(pick('left'), [0, 1]);
  assert.deepEqual(pick('right'), [3, 4]);
});

test('opening or deleting a tab removes it from its collection', () => {
  const collection = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 1, id: ids });
  const after = removeTab(collection, collection.tabs[0].id, 5);
  assert.deepEqual(after.tabs.map((t) => t.url), ['https://b.test/']);
  assert.equal(after.updatedAt, 5);
  assert.equal(collection.tabs.length, 2, 'collections are not mutated');
});

test('renaming a collection sets its name and trims it', () => {
  const collection = newCollection([tab('https://a.test/')], { now: 1, id: ids });
  assert.equal(renameCollection(collection, '  Reading  ', 9).name, 'Reading');
  assert.equal(renameCollection(collection, '  Reading  ', 9).updatedAt, 9);
  assert.equal(renameCollection(collection, ' ', 9), collection, 'an unchanged name changes nothing');
});

test('removing duplicates in a collection keeps the first copy of each exact URL', () => {
  const collection = newCollection(
    [tab('https://a.test/'), tab('https://a.test/#x'), tab('https://a.test/'), tab('https://a.test')],
    { now: 1, id: ids },
  );
  const after = dedupeCollection(collection, 2);
  assert.deepEqual(after.tabs.map((t) => t.url), ['https://a.test/', 'https://a.test/#x', 'https://a.test']);
  assert.equal(after.tabs[0].id, collection.tabs[0].id);
  assert.equal(dedupeCollection(after, 3), after, 'an unchanged collection is returned as is');
});

test('removing duplicates in all collections keeps the copy in the oldest collection and drops collections left empty', () => {
  const newer = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 20, id: ids });
  const older = newCollection([tab('https://a.test/')], { now: 10, id: ids });
  const onlyDupes = newCollection([tab('https://b.test/')], { now: 30, id: ids });
  const { changed, deleted } = dedupeAll([newer, onlyDupes, older], 99);
  assert.deepEqual(deleted, [onlyDupes.id]);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].id, newer.id);
  assert.deepEqual(changed[0].tabs.map((t) => t.url), ['https://b.test/']);
});

test('export writes "url | title" lines with a blank line between collections, oldest collection first', () => {
  const a = newCollection([tab('https://a.test/')], { now: 2, id: ids });
  const b = newCollection([{ url: 'https://b.test/', title: '' }, tab('https://c.test/')], { now: 1, id: ids });
  assert.equal(exportText([a, b]), 'https://b.test/ | \nhttps://c.test/ | HTTPS://C.TEST/\n\nhttps://a.test/ | HTTPS://A.TEST/\n');
});

test('import reads collections separated by blank lines, titles optional, and round-trips export', () => {
  const text = '\r\nhttps://a.test/ | A | with bar\nhttps://b.test/\n\n\n  https://c.test/   |  C \n';
  const collections = importText(text, { now: 50, id: ids });
  assert.equal(collections.length, 2);
  assert.deepEqual(collections[0].tabs.map(({ url, title }) => [url, title]), [
    ['https://a.test/', 'A | with bar'],
    ['https://b.test/', 'https://b.test/'],
  ]);
  assert.deepEqual(collections[1].tabs.map(({ url, title }) => [url, title]), [['https://c.test/', 'C']]);
  assert.ok(collections[0].createdAt < collections[1].createdAt, 'import keeps the order of the text');
  assert.equal(exportText(importText(exportText(collections), { now: 1, id: ids })), exportText(collections));
});

const order = ['a', 'b', 'c', 'd', 'e'];
const sel = (ids, anchor = null) => ({ selected: new Set(ids), anchor });
const selectedIds = ({ selected }) => [...selected].sort();

test('a plain click selects only that tab and makes it the anchor', () => {
  const after = clickSelection(sel(['a', 'b'], 'a'), order, 'd');
  assert.deepEqual(selectedIds(after), ['d']);
  assert.equal(after.anchor, 'd');
});

test('Ctrl/Cmd+click toggles one tab and moves the anchor', () => {
  let s = clickSelection(sel(['a'], 'a'), order, 'c', { toggle: true });
  assert.deepEqual(selectedIds(s), ['a', 'c']);
  assert.equal(s.anchor, 'c');
  s = clickSelection(s, order, 'a', { toggle: true });
  assert.deepEqual(selectedIds(s), ['c']);
});

test('Shift+click selects the range from the anchor, either way round, and keeps the anchor', () => {
  assert.deepEqual(selectedIds(clickSelection(sel(['b', 'e'], 'b'), order, 'd', { range: true })), ['b', 'c', 'd']);
  const up = clickSelection(sel(['d'], 'd'), order, 'b', { range: true });
  assert.deepEqual(selectedIds(up), ['b', 'c', 'd']);
  assert.equal(up.anchor, 'd');
});

test('Shift with toggle adds the range to the selection', () => {
  assert.deepEqual(selectedIds(clickSelection(sel(['a', 'd'], 'd'), order, 'e', { range: true, toggle: true })), ['a', 'd', 'e']);
});

test('Shift+click with no anchor on screen acts like a plain click', () => {
  assert.deepEqual(selectedIds(clickSelection(sel([], 'gone'), order, 'c', { range: true })), ['c']);
});

test('limiting a selection to the tabs on screen drops hidden tabs and a hidden anchor', () => {
  const after = limitSelection(sel(['a', 'x', 'c'], 'x'), order);
  assert.deepEqual(selectedIds(after), ['a', 'c']);
  assert.equal(after.anchor, null);
  assert.equal(limitSelection(sel(['a'], 'a'), order).anchor, 'a');
});

const pile = (cid, tabIds, createdAt = 1) => ({ id: cid, name: '', createdAt, updatedAt: createdAt, tabs: tabIds.map((t) => ({ id: t, url: `https://${t}.test/`, title: t })) });
const tabIdsOf = (c) => c.tabs.map((t) => t.id);

test('picking tabs keeps only collections that hold them, cut down to those tabs', () => {
  const picked = pickTabs([pile('one', ['a', 'b']), pile('two', ['c']), pile('three', ['d', 'e'])], new Set(['b', 'd', 'e']));
  assert.deepEqual(picked.map((c) => [c.id, tabIdsOf(c)]), [['one', ['b']], ['three', ['d', 'e']]]);
});

test('deleting tabs across collections changes the ones that hold them and deletes emptied ones', () => {
  const { changed, deleted } = deleteTabs([pile('one', ['a', 'b']), pile('two', ['c']), pile('three', ['d'])], new Set(['a', 'c']), 5);
  assert.deepEqual(changed.map((c) => [c.id, tabIdsOf(c), c.updatedAt]), [['one', ['b'], 5]]);
  assert.deepEqual(deleted, ['two']);
});

test('moving tabs appends them to the target in order, leaves tabs already there, and deletes emptied sources', () => {
  const collections = [pile('one', ['a', 'b']), pile('two', ['c', 'd']), pile('three', ['e'])];
  const { changed, deleted } = moveTabs(collections, new Set(['b', 'c', 'e']), 'two', { now: 9 });
  assert.deepEqual(changed.map((c) => [c.id, tabIdsOf(c)]), [['one', ['a']], ['two', ['c', 'd', 'b', 'e']]]);
  assert.equal(changed[1].updatedAt, 9);
  assert.deepEqual(deleted, ['three']);
});

test('moving tabs into a new collection keeps their ids and order', () => {
  const { changed, deleted } = moveTabs([pile('one', ['a', 'b']), pile('two', ['c'])], new Set(['b', 'c']), null, { now: 7, id: () => 'new' });
  assert.deepEqual(changed.map((c) => [c.id, tabIdsOf(c)]), [['one', ['a']], ['new', ['b', 'c']]]);
  assert.equal(changed[1].createdAt, 7);
  assert.deepEqual(deleted, ['two']);
});

test('moving nothing, or into a collection that is gone, changes nothing', () => {
  const collections = [pile('one', ['a']), pile('two', ['b'])];
  assert.deepEqual(moveTabs(collections, new Set(['b']), 'two'), { changed: [], deleted: [] });
  assert.deepEqual(moveTabs(collections, new Set(['a']), 'gone'), { changed: [], deleted: [] });
});

// Folders.
const folder = (id, parentId = null, name = id) => ({ id, name, parentId, createdAt: 1, updatedAt: 1 });
const saved = (id, folderId, createdAt = 1) => ({ id, name: '', createdAt, updatedAt: 1, folderId, tabs: [{ id: `${id}t`, url: `https://${id}.test/`, title: id }] });
// A tree as nested arrays of names, so a test reads like the sidebar.
const shape = (level) => [...level.folders.map((n) => [n.folder.name, shape(n)]), ...level.collections.map((c) => c.id)];

test('a new folder has a trimmed name and a parent, and a rename never empties it', () => {
  const f = newFolder('  Work ', 'p1', { now: 5, id: ids });
  assert.deepEqual({ ...f, id: 'x' }, { id: 'x', name: 'Work', parentId: 'p1', createdAt: 5, updatedAt: 5 });
  assert.equal(renameFolder(f, '   ', 9), f, 'an empty name keeps the old one');
  assert.equal(renameFolder(f, 'Work', 9), f);
  assert.deepEqual(renameFolder(f, ' Play ', 9), { ...f, name: 'Play', updatedAt: 9 });
});

test('the tree nests folders and collections, folders first by name, then collections newest first', () => {
  const folders = [folder('b', null, 'Beta'), folder('a', null, 'alpha'), folder('c', 'a', 'Child')];
  const collections = [saved('top1', undefined, 1), saved('top2', null, 2), saved('inA', 'a'), saved('inC', 'c')];
  const tree = buildTree(folders, collections);
  assert.deepEqual(shape(tree), [['alpha', [['Child', ['inC']], 'inA']], ['Beta', []], 'top2', 'top1']);
  assert.equal(tree.tabCount, 4);
  assert.equal(tree.folders[0].tabCount, 2, 'a folder counts the tabs in the folders inside it');
  assert.deepEqual(flattenFolders(tree).map(({ folder, depth }) => [folder.id, depth]), [['a', 0], ['c', 1], ['b', 0]]);
});

test('a collection or folder whose parent is gone shows at the top level', () => {
  const tree = buildTree([folder('a', 'gone')], [saved('x', 'deleted')]);
  assert.deepEqual(shape(tree), [['a', []], 'x']);
});

test('folders that two devices moved into each other show at the top level, and nothing is lost', () => {
  // a and b form a loop; c sits inside a and stays there.
  const folders = [folder('a', 'b'), folder('b', 'a'), folder('c', 'a'), folder('self', 'self')];
  assert.deepEqual(shape(buildTree(folders, [saved('x', 'c')])), [['a', [['c', ['x']]]], ['b', []], ['self', []]]);
  assert.deepEqual(folderPath(folders, 'c'), ['a']);
});

test('moving a collection sets its folder and touches nothing when it stays put', () => {
  const c = saved('x', undefined);
  assert.equal(moveCollection(c, null, 9), c, 'no folder and the top level are the same place');
  assert.deepEqual(moveCollection(c, 'f', 9), { ...c, folderId: 'f', updatedAt: 9 });
  assert.equal(moveCollection(moveCollection(c, 'f', 9), 'f', 10).updatedAt, 9);
  assert.equal(moveCollection(moveCollection(c, 'f', 9), '', 10).folderId, null);
});

test('a folder can move anywhere except into itself or a folder inside it', () => {
  const folders = [folder('a'), folder('b', 'a'), folder('c', 'b'), folder('d')];
  assert.deepEqual(moveFolder(folders, 'a', 'd', 9), { ...folders[0], parentId: 'd', updatedAt: 9 });
  assert.equal(moveFolder(folders, 'a', 'a', 9), folders[0]);
  assert.equal(moveFolder(folders, 'a', 'c', 9), folders[0], 'c is inside a');
  assert.equal(moveFolder(folders, 'b', 'a', 9), folders[1], 'already there');
  assert.deepEqual(moveFolder(folders, 'c', null, 9), { ...folders[2], parentId: null, updatedAt: 9 });
  assert.deepEqual(folderPath(folders, 'c'), ['a', 'b']);
});

test('deleting a folder moves what was in it up to its parent', () => {
  const folders = [folder('a'), folder('b', 'a'), folder('c', 'b'), folder('d')];
  const collections = [saved('x', 'b'), saved('y', 'a'), saved('z', 'd')];
  const { changed, changedFolders, deletedFolders } = deleteFolder(folders, collections, 'b', 9);
  assert.deepEqual(deletedFolders, ['b']);
  assert.deepEqual(changed.map((c) => [c.id, c.folderId, c.updatedAt]), [['x', 'a', 9]]);
  assert.deepEqual(changedFolders.map((f) => [f.id, f.parentId, f.updatedAt]), [['c', 'a', 9]]);
  const top = deleteFolder(folders, collections, 'a', 9);
  assert.deepEqual([top.changed[0].folderId, top.changedFolders[0].parentId], [null, null]);
});

test('search matches when every word of the query is in the title or URL, ignoring case', () => {
  const saved = { url: 'https://docs.test/omnibox', title: 'Address Bar API' };
  assert.ok(matchesQuery(saved, ''), 'an empty query matches everything');
  assert.ok(matchesQuery(saved, '  bar  '));
  assert.ok(matchesQuery(saved, 'OMNIBOX address'), 'words can match in the URL and the title');
  assert.ok(!matchesQuery(saved, 'address tabs'), 'every word has to match');
  assert.ok(!matchesQuery(saved, 'bar api zzz'));
});

test('finding tabs searches the newest collection first, keeps one tab per URL and stops at the limit', () => {
  const older = { ...newCollection([tab('https://a.test/1'), tab('https://a.test/2')], { now: 1, id: ids }) };
  const newer = { ...newCollection([tab('https://a.test/2'), tab('https://b.test/')], { now: 2, id: ids }) };
  const found = findTabs([older, newer], 'test');
  assert.deepEqual(found.map(({ tab }) => tab.url), ['https://a.test/2', 'https://b.test/', 'https://a.test/1']);
  assert.equal(found[0].collection, newer, 'a duplicate URL comes from the newest collection');
  assert.deepEqual(findTabs([older, newer], 'a.test').map(({ tab }) => tab.url), ['https://a.test/2', 'https://a.test/1']);
  assert.equal(findTabs([older, newer], 'test', 2).length, 2);
  assert.deepEqual(findTabs([older, newer], 'nothing'), []);
});

test('finding a tab by URL takes exact matches only, from the newest collection', () => {
  const older = newCollection([tab('https://a.test/')], { now: 1, id: ids });
  const newer = newCollection([tab('https://a.test/')], { now: 2, id: ids });
  assert.equal(findTabByUrl([older, newer], 'https://a.test/').collection, newer);
  assert.equal(findTabByUrl([older, newer], 'https://a.test'), undefined);
});

test('address bar suggestions are XML for Chromium and plain text for Firefox', () => {
  const saved = { url: 'https://a.test/?x=1&y=2', title: 'Tom & Jerry <3' };
  assert.equal(
    omniboxDescription(saved, { markup: true }),
    'Tom &amp; Jerry &lt;3 <dim>-</dim> <url>https://a.test/?x=1&amp;y=2</url>',
  );
  assert.equal(omniboxDescription(saved, { markup: false }), 'Tom & Jerry <3 - https://a.test/?x=1&y=2');
  assert.equal(omniboxDescription({ url: 'https://a.test/', title: '' }, { markup: false }), 'https://a.test/ - https://a.test/');
});
