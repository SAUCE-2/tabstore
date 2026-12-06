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
  setLocked,
  setStarred,
  starredFirst,
  deleteCollection,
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

test('locking and starring set the field and bump updatedAt, and setting it again changes nothing', () => {
  const collection = newCollection([tab('https://a.test/')], { now: 1, id: ids });
  const locked = setLocked(collection, true, 5);
  assert.equal(locked.locked, true);
  assert.equal(locked.updatedAt, 5);
  assert.equal(setLocked(locked, true, 9), locked);
  assert.equal(setLocked(collection, false, 9), collection, 'a collection with no field is unlocked');
  assert.equal(setLocked(locked, false, 7).locked, false);
  const starred = setStarred(collection, true, 6);
  assert.deepEqual([starred.starred, starred.updatedAt], [true, 6]);
  assert.equal(setStarred(starred, true, 9), starred);
  assert.equal(setStarred(starred, false, 8).starred, false);
  assert.equal(collection.locked, undefined, 'collections are not mutated');
});

test('a locked collection can\'t be renamed, deleted or lose tabs until it is unlocked', () => {
  const collection = newCollection([tab('https://a.test/'), tab('https://a.test/')], { now: 1, id: ids });
  const locked = setLocked(collection, true, 2);
  assert.equal(removeTab(locked, locked.tabs[0].id, 3), locked, 'restoring or deleting a tab keeps it');
  assert.equal(renameCollection(locked, 'Reading', 3), locked);
  assert.equal(dedupeCollection(locked, 3), locked);
  assert.equal(deleteCollection(locked), locked);
  assert.deepEqual(deleteTabs([locked], new Set([locked.tabs[0].id]), 3), { changed: [], deleted: [] });
  const other = newCollection([tab('https://b.test/')], { now: 2, id: ids });
  assert.deepEqual(moveTabs([locked, other], new Set([locked.tabs[0].id]), other.id, { now: 3 }), { changed: [], deleted: [] });
  assert.deepEqual(moveTabs([locked, other], new Set([other.tabs[0].id]), locked.id, { now: 3 }), { changed: [], deleted: [] });
  const unlocked = setLocked(locked, false, 4);
  assert.equal(removeTab(unlocked, unlocked.tabs[0].id, 5).tabs.length, 1);
  assert.equal(renameCollection(unlocked, 'Reading', 5).name, 'Reading');
  assert.equal(deleteCollection(unlocked), null);
});

test('removing duplicates in all collections never changes a locked one, and its copy wins', () => {
  const older = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 10, id: ids });
  const locked = setLocked(newCollection([tab('https://a.test/'), tab('https://a.test/')], { now: 20, id: ids }), true, 20);
  const { changed, deleted } = dedupeAll([older, locked], 99);
  assert.deepEqual(deleted, []);
  assert.deepEqual(changed.map((c) => [c.id, c.tabs.map((t) => t.url)]), [[older.id, ['https://b.test/']]]);
});

test('starred collections come first in the sidebar, each group keeping its order', () => {
  const [a, b, c, d] = [1, 2, 3, 4].map((now) => newCollection([tab('https://a.test/')], { now, id: ids }));
  const order = starredFirst([a, setStarred(b, true), c, setStarred(d, true)]).map((x) => x.createdAt);
  assert.deepEqual(order, [2, 4, 1, 3]);
});
