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
