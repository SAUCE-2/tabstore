// The optional toolbar action popup: setting toggle, tab selection, naming/appending and Open TabStore.
import { availableParallelism } from 'node:os';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { inExtension, launch, openTabStore, startSite } from './harness.js';

async function setup(t) {
  const env = await launch();
  const site = await startSite();
  t.after(async () => {
    await env.browser.close();
    site.close();
  });
  const control = await openTabStore(env.browser, env.pageUrl);
  for (const page of await env.browser.pages()) if (page !== control) await page.close();
  return { ...env, site, control };
}

function newWindow(control, urls, pinned = []) {
  return inExtension(
    control,
    async ({ api }, { urls, pinned }) => {
      const { id } = await api.windows.create({ url: urls });
      for (;;) {
        const tabs = await api.tabs.query({ windowId: id });
        const loaded =
          tabs.length === urls.length &&
          tabs.every((t, i) => t.url === urls[i] && t.status === 'complete' && t.title && !t.title.startsWith('http'));
        if (loaded) {
          for (const i of pinned) await api.tabs.update(tabs[i].id, { pinned: true });
          return id;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    { urls, pinned },
  );
}

const windowState = (control, windowId) =>
  inExtension(
    control,
    async ({ api, actions, store }, windowId) => {
      let tabs;
      for (let i = 0; i < 100; i++) {
        tabs = await api.tabs.query({ windowId });
        if (!tabs.some((t) => t.url === 'about:blank')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      return {
        collections: await store.getCollections(),
        tabs: tabs.map((t) => ({ url: t.url, pinned: t.pinned, active: t.active, page: t.url.startsWith(actions.pageUrl()) })),
      };
    },
    windowId,
  );

const until = async (check, what = check.toString()) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
};

const getPopup = (control) => inExtension(control, ({ api }) => api.action.getPopup({}));

// Navigates an already-opened tab (in the control window) to `url` and waits for its ready marker.
async function navigateReady(page, url) {
  for (let attempt = 1; ; attempt++) {
    page.goto(url).catch(() => {});
    try {
      await page.waitForSelector('html[data-ready]', { timeout: 10_000 });
      return page;
    } catch (error) {
      if (attempt === 5) throw error;
      await new Promise((r) => setTimeout(r, 100 * attempt));
    }
  }
}

describe('Action popup', { concurrency: Math.min(4, availableParallelism()) }, () => {
  test('off by default, selecting popup configures and clears the toolbar popup, and legacy useActionPopup still works', async (t) => {
    const { browser, optionsUrl, control } = await setup(t);
    assert.equal(await getPopup(control), '');

    const options = await openTabStore(browser, optionsUrl);
    assert.equal(await options.$('#use-action-popup'), null, 'no duplicate toolbar button control');
    assert.equal(await options.$eval('#toolbar-action', (el) => el.value), 'window');

    await options.select('#toolbar-action', 'popup');
    await until(async () => (await getPopup(control)).endsWith('/popup.html'), 'popup to be set');

    await options.select('#toolbar-action', 'window');
    await until(async () => (await getPopup(control)) === '', 'popup to be cleared');

    // Legacy stored useActionPopup: true still resolves to popup and clears when changed.
    await inExtension(control, ({ api }) => api.storage.local.set({ settings: { useActionPopup: true, toolbarAction: 'smart' } }));
    await until(async () => (await getPopup(control)).endsWith('/popup.html'), 'legacy useActionPopup to set popup');
    await until(async () => (await options.$eval('#toolbar-action', (el) => el.value)) === 'popup');

    await options.select('#toolbar-action', 'smart');
    await until(async () => (await getPopup(control)) === '', 'changing away from legacy popup clears it');
    assert.equal((await inExtension(control, ({ store }) => store.getSettings())).toolbarAction, 'smart');
  });

  test('lists saveable tabs, supports select all/none, and saves checked tabs into a named collection', async (t) => {
    const { browser, popupUrl, control, site } = await setup(t);
    const popup = await browser.newPage();
    const win = await newWindow(control, [site.url('pinned'), site.url('a'), site.url('b'), site.url('c')], [0]);
    await navigateReady(popup, `${popupUrl}?windowId=${win}`);

    const listed = await popup.$$eval('.popup-tab-title', (els) => els.map((el) => el.textContent));
    assert.deepEqual(listed, ['a', 'b', 'c'], 'pinned tabs are excluded');
    assert.equal(await popup.$eval('#tab-count', (el) => el.textContent), '3 of 3 tabs');

    await popup.click('#select-none');
    assert.equal(await popup.$eval('#tab-count', (el) => el.textContent), '0 of 3 tabs');
    assert.equal(await popup.$eval('#save', (el) => el.disabled), true);

    await popup.click('#select-all');
    assert.equal(await popup.$eval('#tab-count', (el) => el.textContent), '3 of 3 tabs');
    assert.equal(await popup.$eval('#save', (el) => el.disabled), false);

    // Uncheck the second saveable tab ("b") and name the new collection.
    await popup.click('#tab-list li:nth-child(2) .pick');
    assert.equal(await popup.$eval('#tab-count', (el) => el.textContent), '2 of 3 tabs');
    await popup.type('#collection-name', 'Research');
    await popup.click('#save');

    await until(async () => {
      const { collections, tabs } = await windowState(control, win);
      return collections.length === 1 && tabs.length === 3 && tabs[0].page;
    });
    const { collections, tabs } = await windowState(control, win);
    assert.equal(collections[0].name, 'Research');
    assert.deepEqual(collections[0].tabs.map((x) => x.title), ['a', 'c']);
    assert.deepEqual(
      tabs.map((x) => [x.page ? 'tabstore' : x.url, x.pinned, x.active]),
      [
        ['tabstore', true, true],
        [site.url('pinned'), true, false],
        [site.url('b'), false, false],
      ],
    );
  });

  test('appends checked tabs to an existing unlocked collection and hides locked collections', async (t) => {
    const { browser, popupUrl, control, site } = await setup(t);
    const { unlockedId } = await inExtension(
      control,
      async ({ store }, { u1, u2 }) => {
        const { newCollection, setLocked } = await import('/lib/collections.js');
        const unlocked = newCollection([{ url: u1, title: 'first' }], { name: 'Reading', now: 100 });
        const locked = setLocked(newCollection([{ url: u2, title: 'kept' }], { name: 'Archive', now: 200 }), true, 200);
        await store.putCollections([unlocked, locked]);
        return { unlockedId: unlocked.id };
      },
      { u1: site.url('first'), u2: site.url('kept') },
    );

    const popup = await browser.newPage();
    const win = await newWindow(control, [site.url('d'), site.url('e')]);
    await navigateReady(popup, `${popupUrl}?windowId=${win}`);

    const options = await popup.$$eval('#destination option', (els) => els.map((el) => [el.value, el.textContent]));
    assert.deepEqual(options, [
      ['', 'New collection'],
      [unlockedId, 'Reading (1 tab)'],
    ]);

    await popup.select('#destination', unlockedId);
    assert.equal(await popup.$eval('#collection-name', (el) => el.hidden), true);
    await popup.click('#save');

    await until(async () => {
      const { collections, tabs } = await windowState(control, win);
      return collections.find((c) => c.id === unlockedId)?.tabs.length === 3 && tabs.length === 1 && tabs[0].page;
    });
    const { collections, tabs } = await windowState(control, win);
    assert.deepEqual(
      collections.find((c) => c.id === unlockedId).tabs.map((x) => x.title),
      ['first', 'd', 'e'],
    );
    assert.deepEqual(
      tabs.map((x) => [x.page ? 'tabstore' : x.url, x.active]),
      [['tabstore', true]],
    );
  });

  test('pre-checks only highlighted tabs when multiple tabs are selected in the browser', async (t) => {
    const { browser, popupUrl, control, site } = await setup(t);
    // Create the popup tab in the control window before opening `win`, so it never clears `win`'s highlight.
    const popup = await browser.newPage();
    const win = await newWindow(control, [site.url('a'), site.url('b'), site.url('c')]);
    await inExtension(control, ({ api }, windowId) => api.tabs.highlight({ windowId, tabs: [0, 2] }), win);
    await navigateReady(popup, `${popupUrl}?windowId=${win}`);
    const checked = await popup.$$eval('#tab-list li', (els) =>
      els.map((li) => [li.querySelector('.popup-tab-title').textContent, li.querySelector('.pick').checked]),
    );
    assert.deepEqual(checked, [
      ['a', true],
      ['b', false],
      ['c', true],
    ]);
    assert.equal(await popup.$eval('#tab-count', (el) => el.textContent), '2 of 3 tabs');
  });

  test('unchecking "Close saved tabs" saves tabs without closing them or opening TabStore', async (t) => {
    const { browser, popupUrl, control, site } = await setup(t);
    const popup = await browser.newPage();
    const win = await newWindow(control, [site.url('a'), site.url('b')]);
    await navigateReady(popup, `${popupUrl}?windowId=${win}`);

    assert.equal(await popup.$eval('#close-tabs', (el) => el.checked), true);
    await popup.click('#close-tabs');
    await popup.type('#collection-name', 'Keep open');
    await popup.click('#save');

    await until(async () => (await windowState(control, win)).collections.length === 1);
    const { collections, tabs } = await windowState(control, win);
    assert.equal(collections[0].name, 'Keep open');
    assert.deepEqual(collections[0].tabs.map((x) => x.title), ['a', 'b']);
    assert.deepEqual(
      tabs.map((x) => [x.url, x.page]),
      [
        [site.url('a'), false],
        [site.url('b'), false],
      ],
      'tabs stay open and TabStore is not opened in that window',
    );
  });

  test('respects skipDuplicates when creating or appending from the popup', async (t) => {
    const { browser, popupUrl, control, site } = await setup(t);
    const { existingId } = await inExtension(
      control,
      async ({ store }, url) => {
        const { newCollection } = await import('/lib/collections.js');
        const existing = newCollection([{ url, title: 'a' }], { name: 'Saved', now: 100 });
        await store.putCollections([existing]);
        await store.updateSettings(() => ({ skipDuplicates: true }));
        return { existingId: existing.id };
      },
      site.url('a'),
    );

    // Partial duplicates into a new collection: only one copy of "b" is saved, all chosen tabs close.
    const popup1 = await browser.newPage();
    const win1 = await newWindow(control, [site.url('a'), site.url('b'), site.url('b')]);
    await navigateReady(popup1, `${popupUrl}?windowId=${win1}`);
    await popup1.type('#collection-name', 'Fresh');
    await popup1.click('#save');

    await until(async () => {
      const { collections, tabs } = await windowState(control, win1);
      return collections.length === 2 && tabs.length === 1 && tabs[0].page;
    });
    const after1 = await windowState(control, win1);
    assert.deepEqual(
      after1.collections.find((c) => c.name === 'Fresh').tabs.map((x) => x.title),
      ['b'],
    );

    // All chosen tabs already saved: no new collection created, chosen tabs still close cleanly.
    const popup2 = await browser.newPage();
    const win2 = await newWindow(control, [site.url('a')]);
    await navigateReady(popup2, `${popupUrl}?windowId=${win2}`);
    await popup2.click('#save');

    await until(async () => {
      const { tabs } = await windowState(control, win2);
      return tabs.length === 1 && tabs[0].page;
    });
    assert.equal((await windowState(control, win2)).collections.length, 2);

    // Appending with skipDuplicates on and closeTabs off: only new URL appended, tabs stay open.
    const popup3 = await browser.newPage();
    const win3 = await newWindow(control, [site.url('b'), site.url('c')]);
    await navigateReady(popup3, `${popupUrl}?windowId=${win3}`);
    await popup3.select('#destination', existingId);
    await popup3.click('#close-tabs');
    await popup3.click('#save');

    await until(async () => {
      const { collections } = await windowState(control, win3);
      return collections.find((c) => c.id === existingId)?.tabs.length === 2;
    });
    const after3 = await windowState(control, win3);
    assert.deepEqual(
      after3.collections.find((c) => c.id === existingId).tabs.map((x) => x.title),
      ['a', 'c'],
    );
    assert.deepEqual(
      after3.tabs.map((x) => x.url),
      [site.url('b'), site.url('c')],
    );
  });

  test('"Open TabStore" opens a pinned TabStore tab without saving anything', async (t) => {
    const { browser, popupUrl, control, site } = await setup(t);
    const popup = await browser.newPage();
    const win = await newWindow(control, [site.url('a')]);
    await navigateReady(popup, `${popupUrl}?windowId=${win}`);

    await popup.click('#open-tabstore');
    await until(async () => (await windowState(control, win)).tabs.some((x) => x.page));
    const { collections, tabs } = await windowState(control, win);
    assert.equal(collections.length, 0);
    assert.deepEqual(
      tabs.map((x) => [x.page ? 'tabstore' : x.url, x.pinned, x.active]),
      [
        ['tabstore', true, true],
        [site.url('a'), false, false],
      ],
    );
  });
});
