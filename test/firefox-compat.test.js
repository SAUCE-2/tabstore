import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const execFileAsync = promisify(execFile);
const root = new URL('../', import.meta.url).href;

// Runs a small ES module snippet in a fresh Node process so each scenario can stub a different
// browser API surface before importing src/ modules (which bind `api` and `isFirefox` at load).
async function runInIsolatedBrowser(script) {
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TABSTORE_ROOT: root },
  });
  return JSON.parse(stdout.trim());
}

test('background startup and tab actions work on Firefox for Android without contextMenus, omnibox, commands or windows', async () => {
  const result = await runInIsolatedBrowser(`
    const root = process.env.TABSTORE_ROOT;
    const localData = {};
    const listeners = {};
    const event = (name) => ({
      addListener(fn) { (listeners[name] ??= []).push(fn); },
      removeListener() {},
    });
    const createdTabs = [];
    const updatedTabs = [];
    const removedTabs = [];
    let nextTabId = 10;
    const openTabs = [
      { id: 1, url: 'https://example.com/a', title: 'Alpha', active: true, pinned: false },
      { id: 2, url: 'https://example.com/b', title: 'Beta', active: false, pinned: false },
    ];
    let popup = null;

    Object.defineProperty(globalThis, 'navigator', {
      value: { locks: { request: (_name, fn) => fn() } },
      configurable: true,
    });

    globalThis.browser = {
      action: {
        onClicked: event('action.onClicked'),
        setPopup: async (details) => { popup = details.popup; },
      },
      alarms: {
        onAlarm: event('alarms.onAlarm'),
        get: async () => undefined,
        create: async () => {},
        clear: async () => true,
      },
      extension: {
        isAllowedIncognitoAccess: async () => false,
      },
      permissions: {
        onRemoved: event('permissions.onRemoved'),
        contains: async () => false,
        request: async () => true,
      },
      runtime: {
        getBrowserInfo: async () => ({ name: 'Fennec' }),
        getURL: (path) => 'moz-extension://android-test/' + path,
        onInstalled: event('runtime.onInstalled'),
        onStartup: event('runtime.onStartup'),
        onMessage: event('runtime.onMessage'),
      },
      storage: {
        onChanged: event('storage.onChanged'),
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
      tabs: {
        onUpdated: event('tabs.onUpdated'),
        onRemoved: event('tabs.onRemoved'),
        query: async (filter) => {
          if ('windowId' in filter) throw new Error('unexpected windowId in tabs.query');
          return openTabs.slice();
        },
        create: async (opts) => {
          if (opts.pinned) throw new Error('pinned is not supported on Android');
          const tab = { id: nextTabId++, ...opts };
          createdTabs.push(opts);
          openTabs.push(tab);
          return tab;
        },
        update: async (id, opts) => {
          updatedTabs.push({ id, opts });
          return { id, ...opts };
        },
        remove: async (ids) => {
          removedTabs.push(ids);
        },
      },
    };

    await import(root + 'src/background.js');
    for (const fn of listeners['runtime.onInstalled']) await fn({ reason: 'install' });

    const actions = await import(root + 'src/lib/actions.js');
    const winId = await actions.currentWindowId();
    const privateHint = await actions.privateWindowNeedsPermission();
    const [saved] = await actions.saveAllWindows();
    const restoredPrivate = await actions.restoreCollectionInPrivateWindow(saved.id);
    await actions.restoreCollectionInNewWindow(saved.id);

    console.log(JSON.stringify({
      popup,
      winId,
      privateHint,
      onboardingOpened: createdTabs.some((t) => t.url.endsWith('/onboarding.html')),
      tabstoreOpenedWithoutPinned: createdTabs.some((t) => t.url.endsWith('/tabstore.html') && !t.pinned),
      savedCount: saved.tabs.length,
      removedTabs,
      restoredPrivate,
      restoredTabs: createdTabs.filter((t) => t.url.startsWith('https://example.com/')).map((t) => t.url),
      updatedCount: updatedTabs.length,
    }));
  `);

  assert.equal(result.popup, '');
  assert.equal(result.winId, undefined);
  assert.equal(result.privateHint, false);
  assert.equal(result.onboardingOpened, true);
  assert.equal(result.tabstoreOpenedWithoutPinned, true);
  assert.equal(result.savedCount, 2);
  assert.deepEqual(result.removedTabs, [[1, 2]]);
  assert.equal(result.restoredPrivate, null);
  assert.deepEqual(result.restoredTabs, ['https://example.com/a', 'https://example.com/b']);
  assert.ok(result.updatedCount >= 1);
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
