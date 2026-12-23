import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as tick } from 'node:timers/promises';
import { newCollection, newFolder, removeTab } from '../src/lib/collections.js';
import { fakeBrowser } from './fake-browser.js';

const browser = (globalThis.browser = fakeBrowser({ firefox: true }));
const store = await import('../src/lib/store.js');
const { data } = browser.storage.local;

const ICON_A = 'data:image/png;base64,AAAA';
const ICON_B = 'data:image/png;base64,BBBB';
const collection = (...urls) => newCollection(urls.map((url) => ({ url, title: url })));

// Every storage change from now on, as [area, keys].
async function recordChanges() {
  await tick();
  const seen = [];
  const listener = (changes, area) => seen.push([area, Object.keys(changes)]);
  browser.storage.onChanged.addListener(listener);
  return async () => {
    await tick();
    browser.storage.onChanged.removeListener(listener);
    return seen;
  };
}

beforeEach(async () => {
  await tick();
  for (const key of Object.keys(data)) delete data[key];
});

test('collections and folders are stored one key each and read back together', async () => {
  const older = { ...collection('https://a.test/'), createdAt: 1 };
  const newer = { ...collection('https://b.test/'), createdAt: 2 };
  const folder = newFolder('Work');
  await store.putCollections([newer, older]);
  await store.putFolders([folder]);
  await store.putCollections([]);

  assert.deepEqual(Object.keys(data).sort(), [`folder:${folder.id}`, `list:${newer.id}`, `list:${older.id}`].sort());
  assert.deepEqual(await store.getTree(), { collections: [newer, older], folders: [folder] });
  assert.deepEqual(await store.getCollections(), [newer, older]);
  assert.deepEqual(await store.getCollection(older.id), older);
  assert.equal(await store.getCollection('missing'), undefined);
});

test('updateCollection writes a change, deletes on null or no tabs, and reports a missing collection', async () => {
  const c = collection('https://a.test/', 'https://b.test/');
  await store.putCollections([c]);
  const changes = await recordChanges();

  assert.equal(await store.updateCollection(c.id, (x) => x), true);
  assert.deepEqual(await changes(), [], 'returning the same collection writes nothing');

  assert.equal(await store.updateCollection(c.id, (x) => ({ ...x, name: 'Home' })), true);
  assert.equal((await store.getCollection(c.id)).name, 'Home');

  assert.equal(await store.updateCollection(c.id, (x) => ({ ...x, tabs: [] })), true);
  assert.equal(await store.getCollection(c.id), undefined);
  assert.equal(await store.updateCollection(c.id, (x) => x), false);

  const d = collection('https://d.test/');
  await store.putCollections([d]);
  await store.updateCollection(d.id, () => null);
  assert.equal(await store.getCollection(d.id), undefined);
});

test('updateTree writes and deletes collections and folders in one locked pass', async () => {
  const [a, b] = [collection('https://a.test/'), collection('https://b.test/')];
  const [keep, drop] = [newFolder('Keep'), newFolder('Drop')];
  await store.putCollections([a, b]);
  await store.putFolders([keep, drop]);

  let seen;
  await store.updateTree((tree) => {
    seen = tree;
    return { changed: [{ ...a, folderId: keep.id }], deleted: [b.id], changedFolders: [{ ...keep, name: 'Kept' }], deletedFolders: [drop.id] };
  });

  assert.deepEqual(seen.folders.map((f) => f.name).sort(), ['Drop', 'Keep']);
  assert.equal(seen.collections.length, 2);
  assert.deepEqual(await store.getTree(), { collections: [{ ...a, folderId: keep.id }], folders: [{ ...keep, name: 'Kept' }] });

  const changes = await recordChanges();
  await store.updateTree(() => ({}));
  assert.deepEqual(await changes(), [], 'an empty patch writes nothing');
});

test('concurrent updateTree calls each see the other’s write', async () => {
  await Promise.all(['A', 'B', 'C'].map((name) => store.updateTree(({ folders }) => ({ changedFolders: [newFolder(`${name}${folders.length}`)] }))));
  assert.deepEqual((await store.getTree()).folders.map((f) => f.name).sort(), ['A0', 'B1', 'C2']);
});

test('deleteCollections removes collections and the favicons only they used', async () => {
  const [a, b] = [collection('https://a.test/'), collection('https://b.test/')];
  await store.putCollections([a, b]);
  await store.cacheFavicons([
    { url: 'https://a.test/', favIconUrl: ICON_A },
    { url: 'https://b.test/', favIconUrl: ICON_B },
  ]);

  await store.deleteCollections([a.id]);
  assert.deepEqual(await store.getCollections(), [b]);
  const favicons = await store.getFavicons();
  assert.deepEqual(Object.keys(favicons.byUrl), ['https://b.test/']);
  assert.deepEqual(Object.values(favicons.icons), [ICON_B]);

  await store.deleteCollections([b.id]);
  assert.equal('favicons' in data, false, 'an empty cache is removed');
  assert.deepEqual(await store.getFavicons(), { byUrl: {}, icons: {} });
});

test('removing a saved tab prunes its favicon; editing other fields keeps it', async () => {
  const c = collection('https://a.test/', 'https://b.test/');
  await store.putCollections([c]);
  await store.cacheFavicons([{ url: 'https://a.test/', favIconUrl: ICON_A }, { url: 'https://b.test/', favIconUrl: ICON_B }]);

  await store.updateCollection(c.id, (x) => ({ ...x, name: 'Renamed' }));
  assert.deepEqual(Object.keys(data.favicons.byUrl).sort(), ['https://a.test/', 'https://b.test/']);

  await store.updateCollection(c.id, (x) => removeTab(x, x.tabs[0].id));
  assert.deepEqual(Object.keys(data.favicons.byUrl), ['https://b.test/']);

  await store.updateTree(({ collections }) => ({ changed: [{ ...collections[0], tabs: [] }] }));
  assert.equal('favicons' in data, false);
});

test('cacheFavicons stores safe icons once and nothing for tabs without one', async () => {
  const changes = await recordChanges();
  await store.cacheFavicons([]);
  await store.cacheFavicons([{ url: 'https://a.test/', favIconUrl: 'https://a.test/favicon.ico' }]);
  assert.equal('favicons' in data, false);

  await store.cacheFavicons([{ url: 'https://a.test/', favIconUrl: ICON_A }]);
  await store.cacheFavicons([{ url: 'https://a.test/', favIconUrl: ICON_A }]);
  assert.deepEqual(await changes(), [['local', ['favicons']]], 'one write for the first safe icon only');
  assert.equal(Object.values(data.favicons.icons)[0], ICON_A);
});

test('settings start from the defaults and keep what was changed', async () => {
  assert.deepEqual(await store.getSettings(), store.DEFAULT_SETTINGS);

  await store.updateSettings(() => ({ skipDuplicates: true }));
  await store.updateSettings((s) => ({ excludedSites: [...s.excludedSites, 'a.test'] }));
  assert.deepEqual(await store.getSettings(), { ...store.DEFAULT_SETTINGS, skipDuplicates: true, excludedSites: ['a.test'] });
});

test('concurrent settings changes all land', async () => {
  await Promise.all(['a.test', 'b.test', 'c.test'].map((site) => store.updateSettings((s) => ({ excludedSites: [...s.excludedSites, site] }))));
  assert.deepEqual((await store.getSettings()).excludedSites.sort(), ['a.test', 'b.test', 'c.test']);
});

test('a legacy useActionPopup reads as the popup toolbar action and is dropped on the next change', async () => {
  data.settings = { useActionPopup: true, toolbarAction: 'smart' };
  const settings = await store.getSettings();
  assert.equal(settings.toolbarAction, 'popup');
  assert.equal('useActionPopup' in settings, false);

  await store.updateSettings(() => ({ toolbarAction: 'window' }));
  assert.deepEqual(data.settings, { ...store.DEFAULT_SETTINGS, toolbarAction: 'window' });
});

test('onStorageChanged reports local changes until it is unsubscribed', async () => {
  const seen = [];
  const stop = store.onStorageChanged((changes) => seen.push(Object.keys(changes)));
  await browser.storage.session.set({ syncing: true });
  await store.putFolders([{ id: 'f', name: 'F', parentId: null, createdAt: 1, updatedAt: 1 }]);
  await tick();
  stop();
  await store.updateSettings(() => ({ skipDuplicates: true }));
  await tick();
  assert.deepEqual(seen, [['folder:f']]);
});

test('touchesTree is true only for collection and folder keys', () => {
  assert.equal(store.touchesTree({ 'list:a': {} }), true);
  assert.equal(store.touchesTree({ 'folder:a': {} }), true);
  assert.equal(store.touchesTree({ settings: {}, favicons: {} }), false);
});

test('no change to saved tabs writes anything while storage can’t be read', async () => {
  const c = collection('https://a.test/', 'https://b.test/');
  await store.putCollections([c]);
  const before = structuredClone(data);
  const { get, getKeys } = browser.storage.local;
  const refuse = async () => {
    throw new Error('storage read failed');
  };
  Object.assign(browser.storage.local, { get: refuse, getKeys: refuse });
  try {
    const changes = [
      () => store.updateCollection(c.id, () => null),
      () => store.updateCollection('new', () => c),
      () => store.updateTree(() => ({ changed: [{ ...c, tabs: [] }], deleted: [c.id] })),
      () => store.updateSettings(() => ({ skipDuplicates: true })),
      () => store.pruneStoredFavicons(),
    ];
    for (const change of changes) await assert.rejects(change, /storage read failed/);
  } finally {
    Object.assign(browser.storage.local, { get, getKeys });
  }
  assert.deepEqual(data, before);
});

test('getCollections and getTree skip unrelated storage keys when getKeys is available, and fall back without it', async () => {
  const c = collection('https://a.test/');
  const f = newFolder('Work');
  await store.putCollections([c]);
  await store.putFolders([f]);
  await browser.storage.local.set({ favicons: { byUrl: { 'https://a.test/': 'i0' }, icons: { i0: ICON_A } } });

  const requested = [];
  const origGet = browser.storage.local.get;
  const origGetKeys = browser.storage.local.getKeys;
  browser.storage.local.get = async (keys) => {
    requested.push(keys);
    return origGet(keys);
  };
  try {
    assert.deepEqual(await store.getCollections(), [c]);
    assert.deepEqual(await store.getTree(), { collections: [c], folders: [f] });
    assert.deepEqual(requested, [[`list:${c.id}`], [`list:${c.id}`, `folder:${f.id}`]]);

    delete browser.storage.local.getKeys;
    assert.deepEqual(await store.getTree(), { collections: [c], folders: [f] });
    assert.equal(requested.at(-1), null);
  } finally {
    browser.storage.local.get = origGet;
    browser.storage.local.getKeys = origGetKeys;
  }
});
