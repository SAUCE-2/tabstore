import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { fakeBrowser } from './fake-browser.js';

const browser = (globalThis.chrome = fakeBrowser());
await import('../src/background.js');
const store = await import('../src/lib/store.js');

const PAGE = browser.runtime.getURL('tabstore.html');
const site = (name) => `https://${name}.test/`;
const urls = (tabs) => tabs.map((t) => t.url);
const savedUrls = async () => (await store.getCollections()).map((c) => urls(c.tabs));

// Listeners that don't hand back their promise finish within a few turns of the event loop.
async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await flush();
  }
  assert.fail(`timed out waiting for ${what}`);
}

beforeEach(() => browser.reset());

test('installing builds the right-click menus and opens onboarding; an update only rebuilds the menus', async () => {
  browser.openWindow([{ url: site('x'), active: true }]);
  await Promise.all(browser.runtime.onInstalled.emit({ reason: 'install' }));
  const { items } = browser.contextMenus;
  assert.deepEqual(
    items.filter((i) => i.type !== 'separator').map((i) => i.id),
    ['open', 'save:window', 'save:group', 'save:selected', 'save:this', 'save:others', 'save:left', 'save:right', 'save-all', 'exclude'],
  );
  const contexts = Object.fromEntries(items.map((i) => [i.id, i.contexts]));
  assert.ok(contexts.open.includes('action') && contexts.open.includes('tab') && contexts.open.includes('link'));
  assert.ok(!contexts['save:window'].includes('action'));
  assert.equal(items.find((i) => i.id === 'exclude').documentUrlPatterns.length, 2);
  assert.deepEqual(urls(browser.allTabs()), [site('x'), browser.runtime.getURL('onboarding.html')]);

  await Promise.all(browser.runtime.onInstalled.emit({ reason: 'update' }));
  assert.equal(browser.contextMenus.items.length, items.length);
  assert.equal(browser.allTabs().length, 2);
});

test('each right-click menu item runs its action on the clicked tab', async () => {
  const { windowId, tabIds: [a, b] } = browser.openWindow([{ url: site('a') }, { url: site('b'), active: true }, { url: site('c') }]);
  const clicked = await browser.tabs.get(b);
  const click = (menuItemId, pageUrl) => browser.contextMenus.onClicked.emit({ menuItemId, pageUrl }, clicked);

  click('save:right');
  await until(async () => (await savedUrls()).length === 1, 'the tabs on the right to be saved');
  assert.deepEqual(await savedUrls(), [[site('c')]]);

  click('exclude', `${site('a')}page`);
  await until(async () => (await store.getSettings()).excludedSites.length, 'the site to be excluded');
  assert.deepEqual((await store.getSettings()).excludedSites, ['a.test']);

  click('save:window');
  await until(async () => (await savedUrls()).length === 2, 'the window to be saved');
  assert.deepEqual((await savedUrls())[0], [site('b')]);

  browser.openWindow([{ url: site('d') }]);
  click('save-all');
  await until(async () => (await savedUrls()).length === 3, 'every window to be saved');
  assert.deepEqual((await savedUrls())[0], [site('d')]);

  browser.openWindow([{ url: site('e') }]);
  await browser.tabs.update(a, { active: true });
  click('open');
  await until(() => browser.windows.focusedId() === windowId, 'the clicked tab’s window to be focused');
  const active = browser.allTabs().find((t) => t.windowId === windowId && t.active);
  assert.ok(active.url.startsWith(PAGE));
});

test('keyboard commands run on the tab they were pressed in', async () => {
  const { tabIds: [a] } = browser.openWindow([{ url: site('a'), active: true }, { url: site('b') }]);
  await Promise.all(browser.commands.onCommand.emit('save-this', await browser.tabs.get(a)));
  assert.deepEqual(await savedUrls(), [[site('a')]]);
});

test('clicking the toolbar button saves the window', async () => {
  const { tabIds: [a] } = browser.openWindow([{ url: site('a'), active: true }, { url: site('b') }]);
  await Promise.all(browser.action.onClicked.emit(await browser.tabs.get(a)));
  assert.deepEqual(await savedUrls(), [[site('a'), site('b')]]);
});

test('the popup’s save message saves the chosen tabs and answers with the collection id', async () => {
  const { windowId, tabIds: [a, b] } = browser.openWindow([{ url: site('a') }, { url: site('b') }]);
  const send = (message) =>
    new Promise((resolve) => {
      const [keepsChannelOpen] = browser.runtime.onMessage.emit(message, {}, resolve);
      if (!keepsChannelOpen) resolve('ignored');
    });

  assert.equal(await send({ type: 'something-else' }), 'ignored');
  const answer = await send({ type: 'save-chosen', windowId, tabIds: [b], collectionId: null, name: 'Later', closeTabs: false });
  const [collection] = await store.getCollections();
  assert.deepEqual(answer, { ok: true, id: collection.id });
  assert.equal(collection.name, 'Later');
  assert.equal(browser.allTabs().length, 2);

  assert.deepEqual(await send({ type: 'save-chosen', windowId, tabIds: [a], collectionId: 'missing', name: '', closeTabs: true }), { ok: false, id: null });
  assert.deepEqual(await send({ type: 'save-chosen', windowId: 'nope', tabIds: [a], collectionId: null, name: '', closeTabs: true }), {
    ok: false,
    error: 'Invalid windowId: nope',
  });
});

test('the toolbar popup follows the toolbar action setting, also after a restart', async () => {
  await store.updateSettings(() => ({ toolbarAction: 'popup' }));
  await until(() => browser.action.popup === 'popup.html', 'the popup to be set');

  await store.updateSettings(() => ({ toolbarAction: 'window' }));
  await until(() => browser.action.popup === '', 'the popup to be cleared');

  browser.storage.local.data.settings = { toolbarAction: 'popup' };
  await Promise.all(browser.runtime.onStartup.emit());
  await until(() => browser.action.popup === 'popup.html', 'the popup to be set on startup');
});

test('the address bar keyword suggests saved tabs and opens what is picked', async () => {
  await store.putCollections([{ id: 'c', name: '', createdAt: 1, updatedAt: 1, tabs: [{ id: 't', url: site('apple'), title: 'Apple' }] }]);
  const { windowId } = browser.openWindow([{ url: site('x'), active: true }]);

  const [suggested] = await new Promise((resolve) => browser.omnibox.onInputChanged.emit('apple', resolve));
  assert.equal(suggested.content, site('apple'));

  await Promise.all(browser.omnibox.onInputEntered.emit('banana', 'currentTab'));
  assert.deepEqual(urls(browser.allTabs()), [`${PAGE}?search=banana`, site('x')]);
  assert.equal(browser.windows.focusedId(), windowId);
});
