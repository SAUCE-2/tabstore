import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newList,
  tabsToSave,
  removeTab,
  renameList,
  dedupeList,
  dedupeAll,
  exportText,
  importText,
} from '../src/lib/lists.js';

const PAGE = 'moz-extension://abc/tabstore.html';
const tab = (url, extra = {}) => ({ url, title: url.toUpperCase(), pinned: false, ...extra });
let n = 0;
const ids = () => `id${++n}`;

test('a saved list keeps the tabs in order, with url and title only', () => {
  const list = newList([tab('https://a.test/'), tab('https://b.test/')], { now: 1000, id: ids });
  assert.equal(list.createdAt, 1000);
  assert.equal(list.updatedAt, 1000);
  assert.equal(list.name, '', 'unnamed lists show their date and time');
  assert.deepEqual(list.tabs.map((t) => t.url), ['https://a.test/', 'https://b.test/']);
  assert.deepEqual(Object.keys(list.tabs[0]).sort(), ['id', 'title', 'url']);
});

test('saving skips pinned tabs and TabStore\'s own page', () => {
  const tabs = [tab('https://a.test/', { pinned: true }), tab(PAGE), tab(`${PAGE}#settings`), tab('https://b.test/')];
  assert.deepEqual(tabsToSave(tabs, PAGE).map((t) => t.url), ['https://b.test/']);
});

test('opening or deleting a tab removes it from its list', () => {
  const list = newList([tab('https://a.test/'), tab('https://b.test/')], { now: 1, id: ids });
  const after = removeTab(list, list.tabs[0].id, 5);
  assert.deepEqual(after.tabs.map((t) => t.url), ['https://b.test/']);
  assert.equal(after.updatedAt, 5);
  assert.equal(list.tabs.length, 2, 'lists are not mutated');
});

test('renaming a list sets its name and trims it', () => {
  const list = newList([tab('https://a.test/')], { now: 1, id: ids });
  assert.equal(renameList(list, '  Reading  ', 9).name, 'Reading');
  assert.equal(renameList(list, '  Reading  ', 9).updatedAt, 9);
  assert.equal(renameList(list, ' ', 9), list, 'an unchanged name changes nothing');
});

test('removing duplicates in a list keeps the first copy of each exact URL', () => {
  const list = newList(
    [tab('https://a.test/'), tab('https://a.test/#x'), tab('https://a.test/'), tab('https://a.test')],
    { now: 1, id: ids },
  );
  const after = dedupeList(list, 2);
  assert.deepEqual(after.tabs.map((t) => t.url), ['https://a.test/', 'https://a.test/#x', 'https://a.test']);
  assert.equal(after.tabs[0].id, list.tabs[0].id);
  assert.equal(dedupeList(after, 3), after, 'an unchanged list is returned as is');
});

test('removing duplicates in all lists keeps the copy in the oldest list and drops lists left empty', () => {
  const newer = newList([tab('https://a.test/'), tab('https://b.test/')], { now: 20, id: ids });
  const older = newList([tab('https://a.test/')], { now: 10, id: ids });
  const onlyDupes = newList([tab('https://b.test/')], { now: 30, id: ids });
  const { changed, deleted } = dedupeAll([newer, onlyDupes, older], 99);
  assert.deepEqual(deleted, [onlyDupes.id]);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].id, newer.id);
  assert.deepEqual(changed[0].tabs.map((t) => t.url), ['https://b.test/']);
});

test('export writes "url | title" lines with a blank line between lists, oldest list first', () => {
  const a = newList([tab('https://a.test/')], { now: 2, id: ids });
  const b = newList([{ url: 'https://b.test/', title: '' }, tab('https://c.test/')], { now: 1, id: ids });
  assert.equal(exportText([a, b]), 'https://b.test/ | \nhttps://c.test/ | HTTPS://C.TEST/\n\nhttps://a.test/ | HTTPS://A.TEST/\n');
});

test('import reads lists separated by blank lines, titles optional, and round-trips export', () => {
  const text = '\r\nhttps://a.test/ | A | with bar\nhttps://b.test/\n\n\n  https://c.test/   |  C \n';
  const lists = importText(text, { now: 50, id: ids });
  assert.equal(lists.length, 2);
  assert.deepEqual(lists[0].tabs.map(({ url, title }) => [url, title]), [
    ['https://a.test/', 'A | with bar'],
    ['https://b.test/', 'https://b.test/'],
  ]);
  assert.deepEqual(lists[1].tabs.map(({ url, title }) => [url, title]), [['https://c.test/', 'C']]);
  assert.ok(lists[0].createdAt < lists[1].createdAt, 'import keeps the order of the text');
  assert.equal(exportText(importText(exportText(lists), { now: 1, id: ids })), exportText(lists));
});
