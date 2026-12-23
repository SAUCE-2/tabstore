import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { newCollection, setLocked } from '../src/lib/collections.js';
import { fakeBrowser } from './fake-browser.js';

const browser = (globalThis.chrome = fakeBrowser());
const actions = await import('../src/lib/actions.js');
const store = await import('../src/lib/store.js');

const PAGE = browser.runtime.getURL('tabstore.html');
const site = (name) => `https://${name}.test/`;
const tab = (name, extra) => ({ url: site(name), title: name, ...extra });
const urls = (tabs) => tabs.map((t) => t.url);
const tabsIn = (windowId) => browser.allTabs().filter((t) => t.windowId === windowId);
const windowIds = () => [...new Set(browser.allTabs().map((t) => t.windowId))];

async function saved(...names) {
  const collection = newCollection(names.map((n) => tab(n)));
  await store.putCollections([collection]);
  return collection;
}

beforeEach(() => browser.reset());

test('saving a window stores its tabs, shows them on a pinned TabStore tab and closes them', async () => {
  const { windowId } = browser.openWindow([tab('pinned', { pinned: true }), tab('a', { active: true }), tab('b')]);

  const collection = await actions.saveWindow(windowId);

  assert.deepEqual(urls(collection.tabs), [site('a'), site('b')]);
  assert.deepEqual(await store.getCollections(), [collection]);
  assert.deepEqual(
    tabsIn(windowId).map((t) => [t.url, t.pinned, t.active]),
    [
      [`${PAGE}#${collection.id}`, true, true],
      [site('pinned'), true, false],
    ],
  );
});

test('Chromium keeps no favicon cache: its /_favicon/ endpoint serves them', async () => {
  const { windowId } = browser.openWindow([tab('a', { favIconUrl: 'data:image/png;base64,AAAA' })]);
  await actions.saveWindow(windowId);
  assert.equal('favicons' in browser.storage.local.data, false);
});

test('saving a window with nothing to save only opens TabStore', async () => {
  const { windowId } = browser.openWindow([tab('a', { pinned: true })]);
  assert.equal(await actions.saveWindow(windowId), null);
  assert.deepEqual(await store.getCollections(), []);
  assert.deepEqual(urls(tabsIn(windowId)), [PAGE, site('a')]);
});

// Chromium's tabs before their first page arrives: one whose address it knows, one it doesn't.
const slowTab = { url: '', pendingUrl: site('slow') };
const blankTab = { url: '' };

test('saving a window stores a loading tab at the address it is going to, and leaves one with no address open', async () => {
  const { windowId, tabIds: [, , blank] } = browser.openWindow([tab('a'), slowTab, blankTab, tab('b')]);

  const collection = await actions.saveWindow(windowId);

  assert.deepEqual(urls(collection.tabs), [site('a'), site('slow'), site('b')]);
  assert.deepEqual(tabsIn(windowId).map((t) => t.id).slice(1), [blank]);
});

test('saving only a tab with no address stores and closes nothing', async () => {
  const { windowId, tabIds: [blank] } = browser.openWindow([blankTab]);
  assert.equal(await actions.runCommand('save-this', await browser.tabs.get(blank)), null);
  assert.deepEqual(await store.getCollections(), []);
  assert.deepEqual(urls(tabsIn(windowId)), [PAGE, '']);
});

test('saving all windows treats loading tabs as saving one window does', async () => {
  const one = browser.openWindow([tab('a'), blankTab]);
  const two = browser.openWindow([slowTab]);

  const collections = await actions.saveAllWindows(two.windowId);

  assert.deepEqual(collections.map((c) => urls(c.tabs)), [[site('a')], [site('slow')]]);
  assert.deepEqual(tabsIn(one.windowId).map((t) => t.id), [one.tabIds[1]]);
  assert.deepEqual(urls(tabsIn(two.windowId)), [`${PAGE}#${collections[0].id}`]);
});

test('with skip duplicates on, a loading tab going to a saved address closes without being saved again', async () => {
  await store.updateSettings(() => ({ skipDuplicates: true }));
  await saved('slow');
  const { windowId } = browser.openWindow([slowTab, blankTab]);
  assert.equal(await actions.saveWindow(windowId), null);
  assert.equal((await store.getCollections()).length, 1);
  assert.deepEqual(urls(tabsIn(windowId)), [PAGE, '']);
});

test('an open TabStore tab is reused, focused, and reloaded only for a search or a collection', async () => {
  const { windowId, tabIds: [page, a] } = browser.openWindow([{ url: `${PAGE}?search=x` }, tab('a', { active: true })]);
  browser.openWindow([tab('elsewhere')]);

  assert.equal((await actions.openPage(windowId)).id, page);
  assert.deepEqual(tabsIn(windowId).map((t) => [t.url, t.active]), [[`${PAGE}?search=x`, true], [site('a'), false]]);
  assert.equal(browser.windows.focusedId(), windowId);

  await browser.tabs.update(a, { active: true });
  await actions.openPage(windowId, { search: 'apple pie' });
  assert.deepEqual(tabsIn(windowId).map((t) => [t.url, t.active]), [[`${PAGE}?search=apple+pie`, true], [site('a'), false]]);
  await actions.openPage(windowId, { collectionId: 'c1' });
  assert.equal(tabsIn(windowId)[0].url, `${PAGE}#c1`);
  assert.equal(browser.allTabs().length, 3);

  assert.equal((await actions.openPage()).id, page, 'omitting windowId still opens or focuses TabStore');
});

test('with skip duplicates on, saved and repeated URLs close without being saved again', async () => {
  await store.updateSettings(() => ({ skipDuplicates: true }));
  await saved('a');
  const first = browser.openWindow([tab('a'), tab('b'), tab('b')]);

  const collection = await actions.saveWindow(first.windowId);
  assert.deepEqual(urls(collection.tabs), [site('b')]);
  assert.deepEqual(urls(tabsIn(first.windowId)), [`${PAGE}#${collection.id}`]);

  const second = browser.openWindow([tab('a'), tab('b')]);
  assert.equal(await actions.saveWindow(second.windowId), null);
  assert.deepEqual(urls(tabsIn(second.windowId)), [PAGE]);
  assert.equal((await store.getCollections()).length, 2);

  const third = browser.openWindow([tab('a'), tab('c')]);
  const [all] = await actions.saveAllWindows(third.windowId);
  assert.deepEqual(urls(all.tabs), [site('c')]);
  assert.deepEqual(urls(tabsIn(third.windowId)), [`${PAGE}#${all.id}`]);
});

test('the toolbar button saves the clicked tab, the highlighted tabs or the window, as set', async () => {
  const one = browser.openWindow([tab('a'), tab('b', { active: true })]);
  await store.updateSettings(() => ({ toolbarAction: 'current' }));
  assert.deepEqual(urls((await actions.runToolbarAction(await browser.tabs.get(one.tabIds[1]))).tabs), [site('b')]);

  const two = browser.openWindow([tab('c', { highlighted: true }), tab('d'), tab('e', { highlighted: true, active: true })]);
  await store.updateSettings(() => ({ toolbarAction: 'smart' }));
  assert.deepEqual(urls((await actions.runToolbarAction(await browser.tabs.get(two.tabIds[2]))).tabs), [site('c'), site('e')]);
  assert.deepEqual(urls((await actions.runToolbarAction(await browser.tabs.get(two.tabIds[1]))).tabs), [site('d')]);
});

test('keyboard commands run on the given tab, or the active tab of the last focused window', async () => {
  assert.equal(await actions.runCommand('not-a-command'), null);
  const { windowId, tabIds: [a, b] } = browser.openWindow([tab('a'), tab('b', { active: true }), tab('c')]);

  assert.deepEqual(urls((await actions.runCommand('save-right')).tabs), [site('c')]);
  assert.deepEqual(urls((await actions.runCommand('save-this', await browser.tabs.get(a))).tabs), [site('a')]);
  const [page] = tabsIn(windowId);
  assert.equal((await actions.runCommand('open', await browser.tabs.get(b))).id, page.id);

  browser.openWindow([tab('d', { active: true })]);
  assert.deepEqual(urls((await actions.runCommand('save-window')).tabs), [site('d')]);

  const last = browser.openWindow([tab('e', { active: true })]);
  const all = await actions.runCommand('save-all');
  assert.deepEqual(all.map((c) => urls(c.tabs)), [[site('b')], [site('e')]]);
  assert.deepEqual(urls(tabsIn(last.windowId)), [`${PAGE}#${all[0].id}`]);
});

test('a command with no tab to act on does nothing', async () => {
  assert.equal(await actions.runCommand('save-window'), null);
  assert.deepEqual(browser.allTabs(), []);
});

test('saving all windows makes one collection per window and opens TabStore in the given window', async () => {
  const one = browser.openWindow([tab('a'), tab('b')]);
  const two = browser.openWindow([tab('c'), { url: PAGE }]);
  const pinnedOnly = browser.openWindow([tab('p', { pinned: true })]);

  const collections = await actions.saveAllWindows(two.windowId);

  assert.deepEqual(collections.map((c) => urls(c.tabs)), [[site('a'), site('b')], [site('c')]]);
  assert.deepEqual(await store.getCollections(), [...collections].reverse(), 'newest first');
  assert.deepEqual(urls(tabsIn(two.windowId)), [`${PAGE}#${collections[0].id}`]);
  assert.deepEqual(urls(tabsIn(pinnedOnly.windowId)), [site('p')]);
  assert.deepEqual(tabsIn(one.windowId), [], 'a window whose tabs were all saved closes');
  assert.equal(browser.windows.focusedId(), two.windowId);
});

test('saving all windows with nothing to save only opens TabStore', async () => {
  const { windowId } = browser.openWindow([tab('p', { pinned: true })]);
  assert.deepEqual(await actions.saveAllWindows(windowId), []);
  assert.deepEqual(urls(tabsIn(windowId)), [PAGE, site('p')]);
  assert.deepEqual(await actions.saveAllWindows(), [], 'omitting windowId still opens TabStore without crashing');
});

test('the popup saves chosen tabs into a new named collection, optionally leaving them open', async () => {
  const { windowId, tabIds: [a, b, c, pinned] } = browser.openWindow([tab('a'), tab('b'), tab('c'), tab('p', { pinned: true })]);

  const kept = await actions.saveChosenTabs(windowId, [b, a], { name: ' Reading ', closeTabs: false });
  assert.equal(kept.ok, true);
  assert.equal(kept.collection.name, 'Reading');
  assert.deepEqual(urls(kept.collection.tabs), [site('a'), site('b')]);
  assert.equal(tabsIn(windowId).length, 4);

  const closed = await actions.saveChosenTabs(windowId, [c]);
  assert.deepEqual(urls(closed.collection.tabs), [site('c')]);
  assert.deepEqual(urls(tabsIn(windowId)), [`${PAGE}#${closed.collection.id}`, site('a'), site('b'), site('p')]);

  assert.deepEqual(await actions.saveChosenTabs(windowId, [pinned]), { ok: false, collection: null });
});

test('the popup saves a chosen loading tab at the address it is going to, and leaves one with no address open', async () => {
  const { windowId, tabIds } = browser.openWindow([tab('a'), slowTab, blankTab]);
  const { collection } = await actions.saveChosenTabs(windowId, tabIds);
  assert.deepEqual(urls(collection.tabs), [site('a'), site('slow')]);
  assert.deepEqual(tabsIn(windowId).map((t) => t.id).slice(1), [tabIds[2]]);
  assert.deepEqual(await actions.saveChosenTabs(windowId, [tabIds[2]]), { ok: false, collection: null });
});

test('the popup appends chosen tabs to an unlocked collection, and fails on a locked or missing one', async () => {
  const target = await saved('x');
  const locked = setLocked(await saved('y'), true);
  await store.putCollections([locked]);
  const { windowId, tabIds: [a, b] } = browser.openWindow([tab('a'), tab('b')]);

  assert.deepEqual(await actions.saveChosenTabs(windowId, [a], { collectionId: locked.id }), { ok: false, collection: null });
  assert.deepEqual(await actions.saveChosenTabs(windowId, [a], { collectionId: 'missing' }), { ok: false, collection: null });
  assert.equal(tabsIn(windowId).length, 2, 'nothing closes when the save fails');

  const result = await actions.saveChosenTabs(windowId, [a], { collectionId: target.id });
  assert.equal(result.ok, true);
  assert.deepEqual(urls(result.collection.tabs), [site('x'), site('a')]);
  assert.deepEqual(await store.getCollection(target.id), result.collection);
  assert.deepEqual(urls(tabsIn(windowId)), [`${PAGE}#${target.id}`, site('b')]);
  assert.equal(b, tabsIn(windowId)[1].id);
});

test('with skip duplicates on, the popup closes already-saved tabs and still reports the target', async () => {
  await store.updateSettings(() => ({ skipDuplicates: true }));
  const target = await saved('a');
  const locked = setLocked(await saved('l'), true);
  await store.putCollections([locked]);
  const { windowId, tabIds: [dupe, other] } = browser.openWindow([tab('a'), tab('l')]);

  assert.deepEqual(await actions.saveChosenTabs(windowId, [other], { collectionId: locked.id }), { ok: false, collection: null });
  assert.deepEqual(await actions.saveChosenTabs(windowId, [dupe], { collectionId: target.id }), { ok: true, collection: target });
  assert.deepEqual(await store.getCollection(target.id), target, 'unchanged');
  assert.deepEqual(urls(tabsIn(windowId)), [`${PAGE}#${target.id}`, site('l')]);

  assert.deepEqual(await actions.saveChosenTabs(windowId, [other]), { ok: true, collection: null });
  assert.deepEqual(urls(tabsIn(windowId)), [`${PAGE}#${target.id}`]);
});

test('dropped links are saved into a new collection or before a saved tab, leaving out never-saved sites', async () => {
  await actions.excludeSiteOf(site('never'));
  await actions.excludeSiteOf(`${site('never')}page`);
  assert.deepEqual((await store.getSettings()).excludedSites, ['never.test']);

  const links = [tab('a'), tab('never'), tab('b')];
  assert.deepEqual(await actions.saveInto(links, null), [links[0], links[2]]);
  const [collection] = await store.getCollections();
  assert.deepEqual(urls(collection.tabs), [site('a'), site('b')]);

  assert.deepEqual(await actions.saveInto([tab('x')], collection.id, collection.tabs[1].id), [tab('x')]);
  assert.deepEqual(urls((await store.getCollection(collection.id)).tabs), [site('a'), site('x'), site('b')]);

  await store.updateCollection(collection.id, (c) => setLocked(c, true));
  assert.deepEqual(await actions.saveInto([tab('y')], collection.id), []);
  assert.deepEqual(await actions.saveInto([tab('never')], null), []);
  assert.equal((await store.getCollections()).length, 1);
  assert.deepEqual(browser.allTabs(), [], 'saving links opens and closes nothing');
});

test('restoring opens the tabs in the background in order and takes them out of the collection', async () => {
  const { windowId } = browser.openWindow([{ url: PAGE, active: true }]);
  const collection = await saved('a', 'b');

  await actions.restoreCollection(collection.id, windowId);

  assert.deepEqual(tabsIn(windowId).map((t) => [t.url, t.active]), [[PAGE, true], [site('a'), false], [site('b'), false]]);
  assert.deepEqual(await store.getCollections(), [], 'an emptied collection is deleted');
});

// Runs `during` once, while the restore started by `restore` is opening the tab for `url`.
async function whileOpening(url, restore, during) {
  const create = browser.tabs.create;
  let result;
  browser.tabs.create = async (options) => {
    if (options.url === url) {
      browser.tabs.create = create;
      result = await during();
    }
    return create(options);
  };
  try {
    await restore();
  } finally {
    browser.tabs.create = create;
  }
  return result;
}

// Every address that is open in a tab or in a collection.
const kept = async () => new Set([...urls(browser.allTabs()), ...(await store.getCollections()).flatMap((c) => urls(c.tabs))]);

test('with skip duplicates on, saving during a restore leaves every restored tab open or saved', async () => {
  const saves = {
    window: (windowId) => actions.saveWindow(windowId),
    'all windows': (windowId) => actions.saveAllWindows(windowId),
    'other tabs': async (windowId) => actions.saveTabs('others', tabsIn(windowId)[0]),
    popup: (windowId) => actions.saveChosenTabs(windowId, tabsIn(windowId).map((t) => t.id)),
  };
  const restores = {
    collection: (id, windowId) => actions.restoreCollection(id, windowId),
    'some tabs': async (id, windowId) => actions.openTabs(id, new Set((await store.getCollection(id)).tabs.map((t) => t.id)), windowId),
    'new window': (id) => actions.restoreCollectionInNewWindow(id),
  };
  for (const [how, save] of Object.entries(saves)) {
    for (const [what, restore] of Object.entries(restores)) {
      browser.reset();
      await store.updateSettings(() => ({ skipDuplicates: true }));
      const { windowId } = browser.openWindow([{ url: PAGE, active: true }]);
      const collection = await saved('a', 'b', 'c');
      await whileOpening(site('c'), () => restore(collection.id, windowId), () => save(browser.windows.focusedId()));
      const all = await kept();
      for (const name of ['a', 'b', 'c']) assert.ok(all.has(site(name)), `${name}: saving ${how} while restoring ${what}`);
      assert.equal(await store.getCollection(collection.id), undefined, 'the restore still empties its collection');
    }
  }
});

test('with skip duplicates on, saving during a restore still skips tabs saved in other collections, or kept in this one', async () => {
  await store.updateSettings(() => ({ skipDuplicates: true }));
  const { windowId } = browser.openWindow([{ url: PAGE, active: true }, tab('other')]);
  await saved('other');
  const collection = await saved('a', 'b');
  const result = await whileOpening(site('b'), () => actions.restoreCollection(collection.id, windowId), () => actions.saveWindow(windowId));
  assert.deepEqual(urls(result.tabs), [site('a')]);

  browser.reset();
  await store.updateSettings(() => ({ skipDuplicates: true, keepAfterRestore: true }));
  const again = browser.openWindow([{ url: PAGE, active: true }]);
  const keeping = await saved('a', 'b');
  const nothing = await whileOpening(site('b'), () => actions.restoreCollection(keeping.id, again.windowId), () => actions.saveWindow(again.windowId));
  assert.equal(nothing, null);
  assert.deepEqual(await store.getCollections(), [keeping]);
});

// Opens the only tab of a new collection in the current tab, which stays on its old page until
// browser.tabs.commit(tabId). `opening` settles once the restore is done.
async function startReplacing(t) {
  browser.tabs.commitLater = true;
  t.after(() => (browser.tabs.commitLater = false));
  const { windowId, tabIds: [tabId] } = browser.openWindow([tab('old', { active: true }), { url: PAGE }]);
  const collection = await saved('a');
  const opening = actions.openTab(collection.id, collection.tabs[0].id, windowId, 'currentTab');
  await flush();
  assert.ok(browser.tabs.uncommitted.has(tabId), 'the page is loading');
  return { windowId, tabId, collection, opening };
}

test('a saved tab opened in the current tab leaves its collection once the old page is gone', async (t) => {
  const { tabId, collection, opening } = await startReplacing(t);
  assert.deepEqual(await store.getCollection(collection.id), collection);
  browser.tabs.commit(tabId);
  await opening;
  assert.equal(await store.getCollection(collection.id), undefined);
});

test('saving while a saved tab is replacing the current page keeps both', async (t) => {
  const { windowId, tabId, collection, opening } = await startReplacing(t);
  assert.deepEqual(urls((await actions.saveWindow(windowId)).tabs), [site('old')], 'the save isn’t ignored');
  await opening;
  assert.equal(browser.allTabs().some((x) => x.id === tabId), false);
  assert.deepEqual(await store.getCollection(collection.id), collection);
});

test('a saved tab whose page never replaces the current one stays in its collection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { collection, opening } = await startReplacing(t);
  t.mock.timers.tick(15_000);
  await opening;
  assert.deepEqual(await store.getCollection(collection.id), collection);
});

test('a saved tab that replaces the current page during a save stays in its collection when the save closes it', async (t) => {
  const { windowId, tabId, collection, opening } = await startReplacing(t);
  const set = browser.storage.local.set;
  t.after(() => (browser.storage.local.set = set));
  browser.storage.local.set = async (items) => {
    browser.storage.local.set = set;
    browser.tabs.commit(tabId);
    await flush();
    return set(items);
  };
  await actions.saveWindow(windowId);
  await opening;
  assert.deepEqual(await store.getCollection(collection.id), collection);
  assert.ok((await kept()).has(site('old')));
});

test('a saved tab opened in the current tab during a save isn’t closed as the page that was there', async () => {
  const { windowId } = browser.openWindow([tab('old', { active: true })]);
  const collection = await saved('a');
  const set = browser.storage.local.set;
  let opening;
  browser.storage.local.set = async (items) => {
    browser.storage.local.set = set;
    opening = actions.openTab(collection.id, collection.tabs[0].id, windowId, 'currentTab');
    await flush();
    return set(items);
  };
  try {
    await actions.saveWindow(windowId);
    await opening;
  } finally {
    browser.storage.local.set = set;
  }
  const all = await kept();
  assert.ok(all.has(site('a')), 'the opened tab');
  assert.ok(all.has(site('old')), 'the page it would have replaced');
});

test('a URL the browser refuses stays in the collection; locked collections and "keep" keep everything', async () => {
  const { windowId } = browser.openWindow([{ url: PAGE, active: true }]);
  const refused = newCollection([tab('a'), { url: 'javascript:void(0)', title: 'js' }]);
  await store.putCollections([refused]);
  await actions.restoreCollection(refused.id, windowId);
  assert.deepEqual(urls((await store.getCollection(refused.id)).tabs), ['javascript:void(0)']);

  const locked = setLocked(await saved('l'), true);
  await store.putCollections([locked]);
  await actions.restoreCollection(locked.id, windowId);
  assert.deepEqual(await store.getCollection(locked.id), locked);

  await store.updateSettings(() => ({ keepAfterRestore: true }));
  const kept = await saved('k');
  await actions.restoreCollection(kept.id, windowId);
  assert.deepEqual(await store.getCollection(kept.id), kept);
  assert.deepEqual(urls(tabsIn(windowId)), [PAGE, site('a'), site('l'), site('k')]);

  await actions.restoreCollection('missing', windowId);
  assert.equal(tabsIn(windowId).length, 4);
});

test('with "unload restored tabs" on, a background tab is discarded once its first navigation commits', async (t) => {
  t.after(() => (browser.tabs.commitLater = false));
  await store.updateSettings(() => ({ discardRestoredTabs: true }));
  const { windowId } = browser.openWindow([{ url: PAGE, active: true }]);
  const collection = await saved('a', 'b', 'c', 'd');
  browser.tabs.commitLater = true;

  await actions.restoreCollection(collection.id, windowId);
  const [, a, b, c, d] = tabsIn(windowId);
  assert.deepEqual(urls([a, b, c, d]), Array(4).fill('about:blank'));

  await browser.tabs.update(b.id, { active: true });
  await browser.tabs.remove(c.id);
  browser.tabs.commit(a.id);
  browser.tabs.commit(b.id);
  await flush();
  assert.deepEqual(tabsIn(windowId).map((x) => [x.url, Boolean(x.discarded)]), [
    [PAGE, false],
    [site('a'), true],
    [site('b'), false],
    ['about:blank', false],
  ]);

  await browser.tabs.update(d.id, { url: site('d') });
  browser.tabs.commit(d.id);
  await flush();
  assert.equal((await browser.tabs.get(d.id)).discarded, true, 'a later navigation also counts');
});

test('a tab that never commits is left alone after 15 seconds', async (t) => {
  t.after(() => (browser.tabs.commitLater = false));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await store.updateSettings(() => ({ discardRestoredTabs: true }));
  const { windowId } = browser.openWindow([{ url: PAGE, active: true }]);
  const collection = await saved('a');
  browser.tabs.commitLater = true;

  await actions.restoreCollection(collection.id, windowId);
  await flush();
  t.mock.timers.tick(15_000);
  const [, a] = tabsIn(windowId);
  browser.tabs.commit(a.id);
  await flush();
  assert.equal((await browser.tabs.get(a.id)).discarded, false);
});

test('a new window restored with "unload restored tabs" on keeps its first tab loaded and in front', async () => {
  await store.updateSettings(() => ({ discardRestoredTabs: true }));
  await actions.restoreCollectionInNewWindow((await saved('a', 'b')).id);
  await flush();
  assert.deepEqual(browser.allTabs().map((t) => [t.url, t.active, t.discarded]), [
    [site('a'), true, false],
    [site('b'), false, true],
  ]);
});

test('the default restore target picks this window or a new one', async () => {
  const { windowId } = browser.openWindow([{ url: PAGE, active: true }, tab('x')]);

  await store.updateSettings(() => ({ restoreTarget: 'new-window' }));
  await actions.restoreCollectionDefault((await saved('a', 'b')).id, windowId);
  const [, created] = windowIds();
  assert.deepEqual(tabsIn(created).map((t) => [t.url, t.active]), [[site('a'), true], [site('b'), false]]);
  assert.equal(browser.windows.focusedId(), created);

  await store.updateSettings(() => ({ restoreTarget: 'new-window-unless-only' }));
  await actions.restoreCollectionDefault((await saved('c')).id, windowId);
  assert.equal(windowIds().length, 3, 'TabStore is not alone in the window');

  const alone = browser.openWindow([{ url: PAGE, active: true }]);
  await actions.restoreCollectionDefault((await saved('d')).id, alone.windowId);
  assert.deepEqual(urls(tabsIn(alone.windowId)), [PAGE, site('d')]);

  await store.updateSettings(() => ({ restoreTarget: 'current' }));
  await actions.restoreCollectionDefault((await saved('e')).id, windowId);
  assert.deepEqual(urls(tabsIn(windowId)), [PAGE, site('x'), site('e')]);
});

test('restoring in a new window whose tabs all fail keeps the new window as it was', async () => {
  const collection = newCollection([{ url: 'javascript:void(0)', title: 'js' }]);
  await store.putCollections([collection]);
  await actions.restoreCollectionInNewWindow(collection.id);
  assert.deepEqual(urls(browser.allTabs()), ['about:newtab']);
  await actions.restoreCollectionInNewWindow('missing');
  assert.equal(windowIds().length, 1);
});

test('a private window gets the collection’s web pages and the collection keeps them', async () => {
  const collection = newCollection([tab('a'), { url: 'file:///tmp/x', title: 'x' }, tab('b')]);
  await store.putCollections([collection]);

  assert.equal(await actions.privateWindowNeedsPermission(), false);
  browser.openWindow([tab('x')]);
  assert.equal(await actions.restoreCollectionInPrivateWindow(collection.id), 2);
  const [, privateWindow] = windowIds();
  assert.deepEqual(tabsIn(privateWindow).map((t) => [t.url, t.incognito]), [[site('a'), true], [site('b'), true]]);
  assert.equal(browser.windows.focusedId(), privateWindow);
  assert.deepEqual(await store.getCollection(collection.id), collection);

  const local = newCollection([{ url: 'file:///tmp/y', title: 'y' }]);
  await store.putCollections([local]);
  assert.equal(await actions.restoreCollectionInPrivateWindow(local.id), 0);
  assert.equal(await actions.restoreCollectionInPrivateWindow('missing'), null);
  assert.equal(windowIds().length, 2);
});

test('opening one saved tab uses the current tab, a foreground tab or a background tab, as asked', async () => {
  const { windowId } = browser.openWindow([tab('x', { active: true })]);
  const collection = await saved('a', 'b', 'c', 'd');
  const [a, b, c, d] = collection.tabs;

  await actions.openTab(collection.id, a.id, windowId, 'currentTab');
  assert.deepEqual(urls(tabsIn(windowId)), [site('a')], 'the current tab navigates');

  await actions.openPage(windowId);
  await actions.openTab(collection.id, b.id, windowId, 'currentTab');
  assert.deepEqual(tabsIn(windowId).map((t) => [t.url, t.active]), [[PAGE, false], [site('a'), false], [site('b'), true]]);

  await actions.openTabs(collection.id, new Set([c.id, d.id]), windowId, 'newForegroundTab');
  assert.equal(tabsIn(windowId).find((t) => t.active).url, site('d'));
  assert.deepEqual(await store.getCollections(), []);

  await actions.openTabs(collection.id, new Set([a.id]), windowId);
  assert.equal(tabsIn(windowId).length, 5);
});

test('currentWindowId is the focused window', async () => {
  browser.openWindow([tab('a')]);
  const { windowId } = browser.openWindow([tab('b')]);
  assert.equal(await actions.currentWindowId(), windowId);
});

test('repeated concurrent toolbar clicks, window saves and save-all only create one collection', async () => {
  const many = Array.from({ length: 100 }, (_, i) => tab(`site-${i}`, { active: i === 0 }));
  const { windowId, tabIds } = browser.openWindow(many);
  const clicked = await browser.tabs.get(tabIds[0]);

  const toolbarResults = await Promise.all([
    actions.runToolbarAction(clicked),
    actions.runToolbarAction(clicked),
    actions.runToolbarAction(clicked),
  ]);
  assert.equal(toolbarResults.filter(Boolean).length, 1);
  assert.equal((await store.getCollections()).length, 1);
  assert.equal((await store.getCollections())[0].tabs.length, 100);
  assert.equal(tabsIn(windowId).length, 1, 'only one TabStore tab opens');

  const second = browser.openWindow([tab('x'), tab('y')]);
  const windowResults = await Promise.all([actions.saveWindow(second.windowId), actions.saveWindow(second.windowId)]);
  assert.equal(windowResults.filter(Boolean).length, 1);
  assert.equal((await store.getCollections()).length, 2);

  const third = browser.openWindow([tab('z')]);
  const allResults = await Promise.all([actions.saveAllWindows(third.windowId), actions.saveAllWindows(third.windowId)]);
  assert.deepEqual(
    allResults.map((r) => r.length),
    [1, 0],
  );
  assert.equal((await store.getCollections()).length, 3);

  await store.updateSettings(() => ({ toolbarAction: 'smart' }));
  const smart = browser.openWindow([tab('h1', { highlighted: true }), tab('h2', { highlighted: true, active: true }), tab('stay')]);
  const smartClicked = await browser.tabs.get(smart.tabIds[1]);
  await Promise.all([actions.runToolbarAction(smartClicked), actions.runToolbarAction(smartClicked)]);
  assert.deepEqual(urls(tabsIn(smart.windowId)).slice(1), [site('stay')], 'a second smart click does not fall through to save the rest of the window');
});

test('concurrent saveChosenTabs calls with the same tabs do not create duplicates', async () => {
  const { windowId, tabIds } = browser.openWindow([tab('a'), tab('b')]);
  const [first, second] = await Promise.all([
    actions.saveChosenTabs(windowId, tabIds),
    actions.saveChosenTabs(windowId, tabIds),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal((await store.getCollections()).length, 1);
});

test('back-to-back saves reuse a newly created TabStore tab that still reports about:blank', async () => {
  const { windowId } = browser.openWindow([tab('a')]);
  const create = browser.tabs.create;
  // Firefox reports a newly created tab as about:blank until its navigation commits.
  browser.tabs.create = async (options) => {
    const created = await create({ ...options, url: 'about:blank' });
    return created;
  };
  try {
    await actions.saveWindow(windowId);
    await actions.saveWindow(windowId);
    assert.equal(tabsIn(windowId).length, 1, 'reuses the uncommitted TabStore tab instead of opening a second');

    // Once that tab navigates elsewhere, it is no longer treated as TabStore.
    const [page] = tabsIn(windowId);
    await browser.tabs.update(page.id, { url: site('elsewhere') });
    await actions.openPage(windowId);
    assert.equal(tabsIn(windowId).length, 2);
  } finally {
    browser.tabs.create = create;
  }
});
