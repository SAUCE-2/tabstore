import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { newCollection } from '../src/lib/collections.js';
import { fakeBrowser } from './fake-browser.js';

// This file's own process is desktop Firefox; scenarios for another browser run in a child process.
const browser = (globalThis.browser = fakeBrowser({ firefox: true }));
const actions = await import('../src/lib/actions.js');
const omnibox = await import('../src/lib/omnibox.js');
const store = await import('../src/lib/store.js');

const execFileAsync = promisify(execFile);
const root = new URL('../', import.meta.url).href;
const ICON = 'data:image/png;base64,AAAA';

beforeEach(() => browser.reset());

// Runs a small ES module snippet in a fresh Node process so each scenario can stub a different
// browser API surface before importing src/ modules (which bind `api` and `isFirefox` at load).
async function runInIsolatedBrowser(script) {
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TABSTORE_ROOT: root },
  });
  return JSON.parse(stdout.trim());
}

test('Firefox creates restored background tabs already discarded, and a URL it refuses stays saved', async () => {
  await store.updateSettings(() => ({ discardRestoredTabs: true }));
  const { windowId } = browser.openWindow([{ url: browser.runtime.getURL('tabstore.html'), active: true }]);
  const collection = newCollection([
    { url: 'https://a.test/', title: 'Alpha' },
    { url: 'about:config', title: 'Config' },
  ]);
  await store.putCollections([collection]);

  await actions.restoreCollection(collection.id, windowId);

  const [, ...restored] = browser.allTabs();
  assert.deepEqual(
    restored.map((t) => [t.url, t.title, t.discarded, t.active]),
    [['https://a.test/', 'Alpha', true, false]],
  );
  assert.deepEqual((await store.getCollection(collection.id)).tabs.map((t) => t.url), ['about:config']);
});

test('Firefox leaves a loading tab open, since it reports only about:blank for it, however tabs are saved', async () => {
  const a = { url: 'https://a.test/' };
  const loading = { url: 'about:blank', status: 'loading', title: 'slow.test/article' };
  const saves = [
    ({ windowId }) => actions.saveWindow(windowId),
    async ({ windowId }) => (await actions.saveAllWindows(windowId))[0],
    async ({ windowId, tabIds }) => (await actions.saveChosenTabs(windowId, tabIds)).collection,
  ];
  for (const save of saves) {
    browser.reset();
    const opened = browser.openWindow([a, loading]);
    const collection = await save(opened);
    assert.deepEqual(collection.tabs.map((t) => t.url), ['https://a.test/']);
    assert.deepEqual(browser.allTabs().map((t) => t.id).slice(1), [opened.tabIds[1]]);
  }
});

test('Firefox caches the favicons of every tab it saves, however it saves them', async () => {
  const one = browser.openWindow([{ url: 'https://a.test/', favIconUrl: ICON, active: true }]);
  const collection = await actions.saveWindow(one.windowId);
  const two = browser.openWindow([{ url: 'https://b.test/', favIconUrl: ICON }]);
  await actions.saveChosenTabs(two.windowId, two.tabIds, { collectionId: collection.id });
  const three = browser.openWindow([{ url: 'https://c.test/', favIconUrl: ICON }]);
  await actions.saveAllWindows(three.windowId);

  const { byUrl } = await store.getFavicons();
  assert.deepEqual(Object.keys(byUrl).sort(), ['https://a.test/', 'https://b.test/', 'https://c.test/']);
});

test('Firefox opens a private window only once TabStore may run in private windows', async () => {
  assert.equal(await actions.privateWindowNeedsPermission(), true);
  browser.extension.incognitoAllowed = true;
  assert.equal(await actions.privateWindowNeedsPermission(), false);
});

test('Firefox shows address bar suggestions as plain text', async () => {
  await store.putCollections([newCollection([{ url: 'https://a.test/', title: 'Apple <pie>' }])]);
  assert.equal(omnibox.defaultSuggestion.description, 'Search your saved tabs in TabStore');
  assert.deepEqual(await omnibox.suggestions('apple'), [{ content: 'https://a.test/', description: 'Apple <pie> - https://a.test/' }]);
});

test('background startup and tab actions work on Firefox for Android without contextMenus, omnibox, commands or windows', async () => {
  const result = await runInIsolatedBrowser(`
    const root = process.env.TABSTORE_ROOT;
    const { fakeBrowser } = await import(root + 'test/fake-browser.js');
    const browser = (globalThis.browser = fakeBrowser({ firefox: true, android: true }));
    browser.openWindow([
      { url: 'https://example.com/a', title: 'Alpha', active: true },
      { url: 'https://example.com/b', title: 'Beta' },
    ]);
    const tabs = () => browser.allTabs().map((t) => [t.url, t.pinned, t.active]);

    await import(root + 'src/background.js');
    await Promise.all(browser.runtime.onInstalled.emit({ reason: 'install' }));

    const actions = await import(root + 'src/lib/actions.js');
    const winId = await actions.currentWindowId();
    const privateHint = await actions.privateWindowNeedsPermission();
    const [saved] = await actions.saveAllWindows();
    const afterSave = tabs();
    const restoredPrivate = await actions.restoreCollectionInPrivateWindow(saved.id);
    await actions.restoreCollectionInNewWindow(saved.id);

    console.log(JSON.stringify({
      popup: browser.action.popup,
      winId,
      privateHint,
      savedId: saved.id,
      afterSave,
      restoredPrivate,
      afterRestore: tabs(),
    }));
  `);

  const ext = 'moz-extension://fake/';
  assert.equal(result.popup, '');
  assert.equal(result.winId, undefined);
  assert.equal(result.privateHint, false);
  assert.deepEqual(result.afterSave, [
    [`${ext}onboarding.html`, false, false],
    [`${ext}tabstore.html#${result.savedId}`, false, true],
  ]);
  assert.equal(result.restoredPrivate, null);
  assert.deepEqual(result.afterRestore, [
    ...result.afterSave,
    ['https://example.com/a', false, false],
    ['https://example.com/b', false, false],
  ]);
});

test('the toolbar button on Firefox for Android saves every tab, though each has a windowId of its own', async () => {
  const result = await runInIsolatedBrowser(`
    const root = process.env.TABSTORE_ROOT;
    const { fakeBrowser } = await import(root + 'test/fake-browser.js');
    const browser = (globalThis.browser = fakeBrowser({ firefox: true, android: true }));
    browser.openWindow([
      { url: 'https://a.test/', title: 'A', active: true },
      { url: 'https://b.test/', title: 'B' },
      { url: 'https://private.test/', title: 'Private', incognito: true },
    ]);
    const actions = await import(root + 'src/lib/actions.js');
    const pressButton = () => actions.runToolbarAction(browser.allTabs().find((t) => t.active));
    const saved = await pressButton();
    const afterSave = browser.allTabs().map((t) => t.url);
    await pressButton();
    console.log(JSON.stringify({ saved: saved.tabs.map((t) => t.url), id: saved.id, afterSave, afterSecond: browser.allTabs().length }));
  `);
  assert.deepEqual(result.saved, ['https://a.test/', 'https://b.test/']);
  assert.deepEqual(result.afterSave, ['https://private.test/', `moz-extension://fake/tabstore.html#${result.id}`]);
  assert.equal(result.afterSecond, 2, 'the open TabStore page is used again');
});

test('on Firefox for Android, windowTabs and popup saves never mix private and normal tabs', async () => {
  const result = await runInIsolatedBrowser(`
    const root = process.env.TABSTORE_ROOT;
    const { fakeBrowser } = await import(root + 'test/fake-browser.js');
    const browser = (globalThis.browser = fakeBrowser({ firefox: true, android: true }));
    const actions = await import(root + 'src/lib/actions.js');

    // Normal tab active: only normal tabs are listed and saved.
    const { tabIds: normalRunIds } = browser.openWindow([
      { url: 'https://normal.test/a', title: 'Normal A', active: true },
      { url: 'https://normal.test/b', title: 'Normal B' },
      { url: 'https://private.test/secret', title: 'Secret', incognito: true },
    ]);
    const listedNormal = (await actions.windowTabs(undefined)).map((t) => t.url);
    const savedNormal = await actions.saveChosenTabs(undefined, normalRunIds, { closeTabs: false });

    // Private tab active: only private tabs are listed and saved.
    browser.reset();
    const { tabIds: privateRunIds } = browser.openWindow([
      { url: 'https://normal.test/a', title: 'Normal A' },
      { url: 'https://private.test/secret', title: 'Secret', incognito: true, active: true },
      { url: 'https://private.test/other', title: 'Other', incognito: true },
    ]);
    const listedPrivate = (await actions.windowTabs(undefined)).map((t) => t.url);
    const savedPrivate = await actions.saveChosenTabs(undefined, privateRunIds, { closeTabs: false });

    console.log(JSON.stringify({
      listedNormal,
      savedNormal: savedNormal.collection.tabs.map((t) => t.url),
      listedPrivate,
      savedPrivate: savedPrivate.collection.tabs.map((t) => t.url),
    }));
  `);

  assert.deepEqual(result.listedNormal, ['https://normal.test/a', 'https://normal.test/b']);
  assert.deepEqual(result.savedNormal, ['https://normal.test/a', 'https://normal.test/b']);
  assert.deepEqual(result.listedPrivate, ['https://private.test/secret', 'https://private.test/other']);
  assert.deepEqual(result.savedPrivate, ['https://private.test/secret', 'https://private.test/other']);
});

test('Firefox sync requests browsingActivity synchronously, handles denial/fallback and stops sync on revocation', async () => {
  const result = await runInIsolatedBrowser(`
    const root = process.env.TABSTORE_ROOT;
    const localData = {};
    const alarms = new Map();
    const onRemovedListeners = [];
    const requestCalls = [];
    const containsCalls = [];
    let requestMode = 'grant';
    let inUserGesture = false;
    let requestSawGesture = false;
    let fallbackSawGesture = false;

    Object.defineProperty(globalThis, 'navigator', {
      value: { locks: { request: (_name, fn) => fn() } },
      configurable: true,
    });

    globalThis.browser = {
      alarms: {
        onAlarm: { addListener() {} },
        get: async (name) => alarms.get(name),
        create: async (name, info) => { alarms.set(name, { name, ...info }); },
        clear: async (name) => alarms.delete(name),
      },
      permissions: {
        onRemoved: { addListener: (fn) => onRemovedListeners.push(fn) },
        contains: async (perms) => {
          containsCalls.push(perms);
          return perms.data_collection?.includes('browsingActivity') ?? false;
        },
        request: (perms) => {
          requestCalls.push(perms);
          if (requestMode === 'grant') {
            requestSawGesture = inUserGesture;
            return Promise.resolve(true);
          }
          if (requestMode === 'deny') {
            return Promise.resolve(false);
          }
          if (requestMode === 'unsupported-data-collection') {
            if (perms.data_collection) {
              throw new TypeError('Property "data_collection" is unsupported by Firefox');
            }
            fallbackSawGesture = inUserGesture;
            return Promise.resolve(true);
          }
          return Promise.resolve(false);
        },
      },
      runtime: {
        getBrowserInfo: async () => ({ name: 'Firefox' }),
        onStartup: { addListener() {} },
      },
      storage: {
        onChanged: { addListener() {} },
        local: {
          get: async (keys) => {
            if (keys == null) return { ...localData };
            if (typeof keys === 'string') return { [keys]: localData[keys] };
            return Object.fromEntries(keys.map((k) => [k, localData[k]]));
          },
          set: async (obj) => { Object.assign(localData, obj); },
          remove: async (keys) => {
            for (const k of Array.isArray(keys) ? keys : [keys]) delete localData[k];
          },
        },
        session: {
          get: async () => ({}),
          set: async () => {},
          remove: async () => {},
        },
      },
    };

    const sync = await import(root + 'src/lib/sync.js');
    sync.initBackgroundSync();

    const config = {
      enabled: true,
      endpoint: 'https://r2.example.com:8443',
      bucket: 'tabs',
      accessKeyId: 'k',
      secretAccessKey: 's',
      intervalMinutes: 15,
    };

    // 1. Grant: must invoke permissions.request synchronously during user gesture.
    inUserGesture = true;
    const grantPromise = sync.prepareSyncEndpoint(config);
    inUserGesture = false;
    const granted = await grantPromise;

    // 2. Deny: must not retry without data_collection.
    requestMode = 'deny';
    const denied = await sync.prepareSyncEndpoint(config);

    // 3. Unsupported data_collection: must fall back synchronously to origins alone.
    requestMode = 'unsupported-data-collection';
    inUserGesture = true;
    const fallbackPromise = sync.prepareSyncEndpoint(config);
    inUserGesture = false;
    const fallback = await fallbackPromise;

    // 4. hasEndpointPermission includes data_collection.
    const hasPerm = await sync.hasEndpointPermission(config.endpoint);

    // 5. Revoking browsingActivity in about:addons disables sync and clears the alarm.
    await sync.saveSyncConfig(config);
    const alarmBefore = alarms.has('tabstore-sync-periodic');
    for (const fn of onRemovedListeners) await fn({ data_collection: ['browsingActivity'] });
    const afterRevoke = await sync.getSyncConfig();
    const alarmAfter = alarms.has('tabstore-sync-periodic');

    console.log(JSON.stringify({
      requestCalls,
      containsCalls,
      requestSawGesture,
      fallbackSawGesture,
      granted,
      denied,
      fallback,
      hasPerm,
      alarmBefore,
      enabledAfterRevoke: afterRevoke.enabled,
      alarmAfter,
    }));
  `);

  assert.equal(result.requestSawGesture, true);
  assert.equal(result.fallbackSawGesture, true);
  assert.deepEqual(result.granted, { ok: true });
  assert.equal(result.denied.ok, false);
  assert.match(result.denied.error, /was not granted/);
  assert.deepEqual(result.fallback, { ok: true });
  assert.equal(result.hasPerm, true);
  assert.deepEqual(result.requestCalls, [
    { origins: ['https://r2.example.com/*'], data_collection: ['browsingActivity'] },
    { origins: ['https://r2.example.com/*'], data_collection: ['browsingActivity'] },
    { origins: ['https://r2.example.com/*'], data_collection: ['browsingActivity'] },
    { origins: ['https://r2.example.com/*'] },
  ]);
  assert.deepEqual(result.containsCalls, [
    { origins: ['https://r2.example.com/*'], data_collection: ['browsingActivity'] },
  ]);
  assert.equal(result.alarmBefore, true);
  assert.equal(result.enabledAfterRevoke, false);
  assert.equal(result.alarmAfter, false);
});

test('Chromium sync requests and checks only origins without data_collection', async () => {
  const result = await runInIsolatedBrowser(`
    const root = process.env.TABSTORE_ROOT;
    const calls = [];

    Object.defineProperty(globalThis, 'navigator', {
      value: { locks: { request: (_name, fn) => fn() } },
      configurable: true,
    });

    globalThis.chrome = {
      permissions: {
        request: async (perms) => {
          if ('data_collection' in perms) throw new TypeError('Unexpected property: data_collection');
          calls.push(['request', perms]);
          return true;
        },
        contains: async (perms) => {
          if ('data_collection' in perms) throw new TypeError('Unexpected property: data_collection');
          calls.push(['contains', perms]);
          return true;
        },
      },
      runtime: {},
      storage: {
        onChanged: { addListener() {} },
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      },
      alarms: { onAlarm: { addListener() {} }, get: async () => undefined, create: async () => {}, clear: async () => {} },
    };

    const sync = await import(root + 'src/lib/sync.js');
    const config = {
      enabled: true,
      endpoint: 'https://s3.example.com',
      bucket: 'tabs',
      accessKeyId: 'k',
      secretAccessKey: 's',
    };
    const prepared = await sync.prepareSyncEndpoint(config);
    const hasPerm = await sync.hasEndpointPermission(config.endpoint);
    console.log(JSON.stringify({ prepared, hasPerm, calls }));
  `);

  assert.deepEqual(result.prepared, { ok: true });
  assert.equal(result.hasPerm, true);
  assert.deepEqual(result.calls, [
    ['request', { origins: ['https://s3.example.com/*'] }],
    ['contains', { origins: ['https://s3.example.com/*'] }],
  ]);
});
