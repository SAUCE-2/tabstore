import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { newCollection, newFolder } from '../src/lib/collections.js';
import { fakeBrowser } from './fake-browser.js';

const browser = (globalThis.chrome = fakeBrowser());
const omnibox = await import('../src/lib/omnibox.js');
const store = await import('../src/lib/store.js');

const PAGE = browser.runtime.getURL('tabstore.html');
const urls = (tabs) => tabs.map((t) => t.url);

beforeEach(() => browser.reset());

test('Chromium’s first row searches TabStore for the typed text', () => {
  assert.equal(omnibox.defaultSuggestion.description, 'Search TabStore for <match>%s</match>');
});

test('typed words suggest at most six saved tabs, matching folder names too', async () => {
  const folder = newFolder('Travel');
  const flights = Array.from({ length: 8 }, (_, i) => ({ url: `https://fly.test/${i}`, title: `Flight <${i}>` }));
  await store.putFolders([folder]);
  await store.putCollections([{ ...newCollection(flights), folderId: folder.id }, newCollection([{ url: 'https://bake.test/', title: 'Flight cake' }])]);

  const suggestions = await omnibox.suggestions('  travel flight ');
  assert.deepEqual(suggestions.map((s) => s.content), urls(flights.slice(0, 6)));
  assert.equal(suggestions[0].description, 'Flight &lt;0&gt; <dim>-</dim> <url>https://fly.test/0</url>');
});

test('picking a suggestion opens that saved tab where the browser asks', async () => {
  const collection = newCollection([{ url: 'https://a.test/', title: 'A' }, { url: 'https://b.test/', title: 'B' }]);
  await store.putCollections([collection]);
  const { windowId } = browser.openWindow([{ url: 'https://x.test/', active: true }]);

  await omnibox.enter(' https://a.test/ ', 'currentTab');
  assert.deepEqual(urls(browser.allTabs()), ['https://a.test/']);
  assert.deepEqual(urls((await store.getCollection(collection.id)).tabs), ['https://b.test/']);

  await omnibox.enter('https://b.test/', 'newBackgroundTab');
  assert.deepEqual(browser.allTabs().map((t) => [t.url, t.active, t.windowId]), [
    ['https://a.test/', true, windowId],
    ['https://b.test/', false, windowId],
  ]);
});

test('pressing Enter on typed words opens TabStore searching for them', async () => {
  browser.openWindow([{ url: 'https://x.test/', active: true }]);
  await omnibox.enter('  banana bread ', 'currentTab');
  assert.deepEqual(urls(browser.allTabs()), [`${PAGE}?search=banana+bread`, 'https://x.test/']);
});

test('with no window open, Enter does nothing', async () => {
  await omnibox.enter('banana', 'currentTab');
  assert.deepEqual(browser.allTabs(), []);
});
