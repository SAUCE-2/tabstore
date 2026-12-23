// Saving, restoring and managing collections in a real browser with the real extension loaded.
// Reuses a small pool of browsers and wipes all extension state and extra tabs between tests.
import { availableParallelism } from 'node:os';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserPool, inExtension, kind, navigateReady, newWindow, openTabStore, retryDetached, startSite, until } from './harness.js';

const POOL_SIZE = Math.min(3, availableParallelism());
const pool = createBrowserPool(POOL_SIZE);
after(() => pool.close());

async function setup(t) {
  const env = await pool.acquire(t);
  const site = await startSite();
  t.after(() => site.close());
  return { ...env, site };
}

// Firefox shows a just-created tab as about:blank until it starts loading, so this waits until
// no tab in the window is still blank.
const windowState = (control, windowId) =>
  inExtension(
    control,
    async ({ api, actions, store }, windowId) => {
      let tabs;
      for (let i = 0; i < 100; i++) {
        tabs = await api.tabs.query({ windowId });
        if (!tabs.some((t) => !t.url || t.url === 'about:blank')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      return {
        collections: await store.getCollections(),
        tabs: tabs.map((t) => ({ url: t.url, pinned: t.pinned, active: t.active, page: t.url.startsWith(actions.pageUrl()) })),
      };
    },
    windowId,
  );

const save = (control, windowId) => inExtension(control, ({ actions }, id) => actions.saveWindow(id), windowId);
const controlWindow = (control) => inExtension(control, async ({ api }) => (await api.windows.getCurrent()).id);
// Puppeteer's bringToFront() isn't allowed on extension pages in newer Firefox, so the page
// switches to itself through the tabs API.
const focus = (page) => inExtension(page, async ({ api }) => api.tabs.update((await api.tabs.getCurrent()).id, { active: true }));
const collectionsOf = (control) => inExtension(control, ({ store }) => store.getCollections());
const shown = (page) => page.$$eval('.collection', (els) => els.map((el) => [...el.querySelectorAll('.open')].map((a) => a.textContent)));
// The sidebar: each visible item's label and tab count, in tree order.
const tree = (page) =>
  page.$$eval('#tree [role="treeitem"] > .node', (els) => els.map((el) => [el.querySelector('.label').textContent, Number(el.querySelector('.count').textContent)]));
const titles = (collections) => collections.map((c) => c.tabs.map((x) => x.title));
// What the page says when it lists nothing, as [message, link or button], or null while it is hidden.
const emptyState = (page) =>
  page.$eval('#empty', (el) => (el.hidden ? null : el.innerText.split('\n').map((line) => line.trim()).filter(Boolean)));
// Runs inside a TabStore page: setReadsFail(which) makes its storage reads reject from then on, all of
// them (true), none (false) or those of one key.
function failReads(which) {
  const local = (globalThis.browser ?? globalThis.chrome)?.storage?.local;
  if (!local) return;
  globalThis.setReadsFail = (next) => (which = next);
  for (const name of ['get', 'getKeys']) {
    const read = local[name]?.bind(local);
    if (!read) continue;
    local[name] = async (...args) => {
      if (which === true || (which && args[0] === which)) throw new Error('storage read failed');
      return read(...args);
    };
  }
}
// Picks an action from the selected sidebar item’s menu.
async function menu(page, action) {
  await page.click('#tree [aria-selected="true"] > .node .node-menu');
  await page.waitForSelector('#item-menu:popover-open');
  await page.click(`#item-menu [data-action="${action}"]`);
}
// Adds collections from import text straight to storage, for tests that only need them to exist.
const seed = (page, text) =>
  inExtension(page, async ({ store }, text) => store.putCollections((await import('/lib/collections.js')).importText(text)), text);
// Adds one collection directly from raw tab objects, for tests that need non-http(s) URLs.
const seedTabs = (page, tabs) =>
  inExtension(page, async ({ store }, tabs) => store.putCollections([(await import('/lib/collections.js')).newCollection(tabs)]), tabs);

describe('TabStore', { concurrency: POOL_SIZE }, () => {
  test('saving a window stores its unpinned tabs in order, closes them and switches to a pinned TabStore tab', async (t) => {
    const { control, site } = await setup(t);
    const win = await newWindow(control, [site.url('pinned'), site.url('a'), site.url('b')], [0]);
    await save(control, win);

    const { collections, tabs } = await windowState(control, win);
    assert.equal(collections.length, 1);
    assert.deepEqual(collections[0].tabs.map((x) => [x.url, x.title]), [[site.url('a'), 'a'], [site.url('b'), 'b']]);
    assert.deepEqual(
      tabs.map((x) => [x.page ? 'tabstore' : x.url, x.pinned, x.active]),
      [['tabstore', true, true], [site.url('pinned'), true, false]],
      'the pinned tab stays, the TabStore tab is pinned first and active',
    );
  });

  test('saving again reuses the window\'s TabStore tab, and saving nothing adds no collection', async (t) => {
    const { control, site } = await setup(t);
    const win = await newWindow(control, [site.url('a')]);
    await save(control, win);
    await save(control, win);
    const { collections, tabs } = await windowState(control, win);
    assert.equal(collections.length, 1);
    assert.equal(tabs.filter((x) => x.page).length, 1);
  });

  test('saving shows the new collection on the window\'s TabStore page, a new one or one already open', async (t) => {
    const { control, site, browser, pageUrl } = await setup(t);
    // Starred, so it sorts first and the page would fall back to it.
    await seedTabs(control, [{ url: site.url('old'), title: 'old' }]);
    const [old] = await collectionsOf(control);
    await inExtension(control, ({ store }, id) => store.updateCollection(id, (c) => ({ ...c, starred: true })), old.id);

    const win = await newWindow(control, [site.url('a')]);
    await save(control, win);
    // Firefox's Puppeteer can keep reporting a page opened with a hash as about:blank, so ask the page.
    const href = (p) => p.evaluate(() => location.href).catch(() => '');
    let page;
    await until(async () => {
      for (const p of await browser.pages()) if (p !== control && (await href(p)).startsWith(pageUrl)) page = p;
      return page;
    });
    const first = (await collectionsOf(control)).find((c) => c.tabs[0].title === 'a');
    await until(async () => (await href(page)).endsWith(`#${first.id}`) && JSON.stringify(await shown(page)) === '[["a"]]');

    await inExtension(control, ({ api }, { windowId, url }) => api.tabs.create({ windowId, url }), { windowId: win, url: site.url('b') });
    await until(async () => (await inExtension(control, ({ api }, win) => api.tabs.query({ windowId: win }), win)).some((x) => x.title === 'b' && x.status === 'complete'));
    await save(control, win);
    const second = (await collectionsOf(control)).find((c) => c.tabs[0].title === 'b');
    await until(async () => (await href(page)).endsWith(`#${second.id}`) && JSON.stringify(await shown(page)) === '[["b"]]');
    assert.equal((await windowState(control, win)).tabs.filter((x) => x.page).length, 1, 'the open page is reused');
  });

  test('"Open TabStore" opens a pinned TabStore tab in a window without saving anything', async (t) => {
    const { control, site } = await setup(t);
    const win = await newWindow(control, [site.url('a')]);
    await inExtension(control, ({ actions }, id) => actions.openPage(id), win);
    const { collections, tabs } = await windowState(control, win);
    assert.equal(collections.length, 0);
    assert.deepEqual(tabs.map((x) => [x.page, x.pinned, x.active]), [[true, true, true], [false, false, false]]);
  });

  test('"Save tabs from all windows" saves each window into its own collection', async (t) => {
    const { control, site } = await setup(t);
    const one = await newWindow(control, [site.url('a')]);
    const two = await newWindow(control, [site.url('b'), site.url('c')]);
    const pinnedOnly = await newWindow(control, [site.url('p')], [0]);
    await inExtension(control, ({ actions }, id) => actions.saveAllWindows(id), two);
    const collections = await collectionsOf(control);
    assert.equal(collections.length, 2, 'one collection per window with saveable tabs');
    assert.deepEqual(
      collections.map((c) => c.tabs.map((x) => x.title)).sort(),
      [['a'], ['b', 'c']],
    );
    assert.equal((await windowState(control, two)).tabs.filter((x) => !x.page).length, 0);
    assert.equal((await inExtension(control, ({ api }) => api.windows.getAll())).some((w) => w.id === one), false, 'an emptied window closes');
    assert.deepEqual(
      (await windowState(control, pinnedOnly)).tabs.map((x) => x.url),
      [site.url('p')],
      'a window with only pinned tabs stays open',
    );
  });

  test('saving leaves a privileged page such as about:robots open and out of the collection (Firefox)', { skip: kind !== 'firefox' }, async (t) => {
    const { browser, control, site } = await setup(t);
    const win = await newWindow(control, [site.url('a')]);
    // Extensions can't open about: pages in Firefox, so the test browser opens it.
    const privileged = await browser.newPage();
    const openUrls = () => inExtension(control, async ({ api }) => (await api.tabs.query({})).map((x) => x.url));
    // Firefox never reports this navigation as finished to Puppeteer, so wait for the tab's URL instead.
    privileged.goto('about:robots').catch(() => {});
    await until(async () => (await openUrls()).includes('about:robots'), 'about:robots to open');
    await inExtension(control, ({ actions }, id) => actions.saveAllWindows(id), win);
    const urls = (await collectionsOf(control)).flatMap((c) => c.tabs.map((x) => x.url));
    assert.deepEqual(urls, [site.url('a')]);
    assert.ok((await openUrls()).includes('about:robots'), 'the about:robots tab stays open');
  });

  test('a tab that is still loading is saved at the address it is going to (Chromium) or stays open (Firefox)', async (t) => {
    const { control, site } = await setup(t);
    const win = await newWindow(control, [site.url('a')]);
    const { slow, open } = await inExtension(
      control,
      async ({ api, actions }, { windowId, url }) => {
        const { id: slow } = await api.tabs.create({ windowId, url, active: false });
        await actions.saveWindow(windowId);
        return { slow, open: (await api.tabs.query({ windowId })).map((x) => x.id) };
      },
      { windowId: win, url: site.url('never') },
    );
    const [collection] = await collectionsOf(control);
    assert.deepEqual(collection.tabs.map((x) => x.url), kind === 'firefox' ? [site.url('a')] : [site.url('a'), site.url('never')]);
    assert.equal(open.includes(slow), kind === 'firefox');
  });

  test('"Save tabs from all windows" respects skipDuplicates across existing collections and windows', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a')]));
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ skipDuplicates: true })));

    const win1 = await newWindow(control, [site.url('a'), site.url('b')]);
    const win2 = await newWindow(control, [site.url('b'), site.url('c')]);
    const win3 = await newWindow(control, [site.url('a'), site.url('c')]);
    await inExtension(control, ({ actions }, id) => actions.saveAllWindows(id), win2);

    const collections = await collectionsOf(control);
    assert.equal(collections.length, 3);
    assert.deepEqual(
      collections.map((c) => c.tabs.map((x) => x.title)).sort(),
      [['a'], ['b'], ['c']],
    );
    assert.equal((await windowState(control, win2)).tabs.filter((x) => !x.page).length, 0);
    const openIds = (await inExtension(control, ({ api }) => api.windows.getAll())).map((w) => w.id);
    assert.equal(openIds.includes(win1), false);
    assert.equal(openIds.includes(win3), false);
  });

  test('"Restore tabs" opens the tabs in the TabStore window and removes the collection', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a'), site.url('b')]));
    await focus(control);
    await control.waitForSelector('.collection');
    await control.click('.collection .collection-restore');
    await until(async () => (await collectionsOf(control)).length === 0);
    // Firefox reports a new tab as about:blank until it starts loading, so wait for the URLs.
    await until(async () => {
      const urls = (await windowState(control, await controlWindow(control))).tabs.map((x) => x.url);
      return urls.includes(site.url('a')) && urls.includes(site.url('b'));
    });
  });

  test('a URL the browser refuses to open stays in the collection, and the rest still restore', async (t) => {
    const { control, site } = await setup(t);
    await seedTabs(control, [
      { url: site.url('a'), title: 'a' },
      { url: 'javascript:void(0)', title: 'Refused' },
      { url: site.url('b'), title: 'b' },
    ]);
    await control.waitForSelector('.collection');
    await control.click('.collection .collection-restore');
    await until(async () => (await collectionsOf(control))[0]?.tabs.length === 1);
    assert.deepEqual((await collectionsOf(control))[0].tabs.map((x) => x.title), ['Refused']);
    await until(async () => {
      const urls = (await windowState(control, await controlWindow(control))).tabs.map((x) => x.url);
      return urls.includes(site.url('a')) && urls.includes(site.url('b'));
    }, 'the tabs around the refused one to open');
  });

  test('with "Keep collections after restoring" on, restoring keeps the collection and its tabs', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a'), site.url('b')]));
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ keepAfterRestore: true })));
    await focus(control);
    await control.waitForSelector('.collection');
    const tabCount = async () => (await windowState(control, await controlWindow(control))).tabs.length;
    const before = await tabCount();
    await control.click('.collection .collection-restore');
    await control.click('.collection .open');
    await until(async () => (await tabCount()) === before + 3);
    assert.equal((await collectionsOf(control))[0].tabs.length, 2);
  });

  test('the TabStore page opens, deletes, renames and de-duplicates, and every open TabStore tab updates', async (t) => {
    const { browser, pageUrl, control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a'), site.url('b'), site.url('a'), site.url('c')]));
    const other = await openTabStore(browser, pageUrl);
    await focus(control);
    await control.waitForSelector('.collection');
    assert.deepEqual(await shown(control), [['a', 'b', 'a', 'c']]);

    await menu(control, 'dedupe');
    await until(async () => (await shown(other)).flat().length === 3);

    await control.click('.collection li:nth-child(1) .open');
    await until(async () => (await shown(other)).flat().join() === 'b,c');
    assert.ok((await windowState(control, await controlWindow(control))).tabs.some((x) => x.url === site.url('a')), 'the tab opened');

    await control.click('.collection li:nth-child(1) .remove');
    await until(async () => (await shown(other)).flat().join() === 'c');

    await menu(control, 'rename');
    await control.keyboard.type('Reading');
    await control.keyboard.press('Enter');
    await until(async () => (await collectionsOf(control))[0].name === 'Reading');
    // The other tab redraws on the storage change, a moment after the write.
    await until(async () => (await other.$eval('.collection .name', (el) => el.value)) === 'Reading', 'the other tab to show the new name');

    await menu(control, 'delete');
    assert.equal(await control.$eval('#item-menu [data-action="delete"]', (el) => el.textContent), 'Confirm delete');
    assert.equal((await collectionsOf(control)).length, 1, 'the first click only asks for confirmation');
    await control.click('#item-menu [data-action="delete"]');
    await until(async () => (await collectionsOf(control)).length === 0);
    await until(() => other.$eval('#empty', (el) => !el.hidden));
  });

  // Firefox doesn't run evaluateOnNewDocument scripts in extension pages.
  test('saved tabs that can’t be read as the page opens are never shown as none', { skip: kind === 'firefox' }, async (t) => {
    const { browser, pageUrl, control } = await setup(t);
    await seed(control, 'https://example.com/a | a\n\nhttps://example.com/b | b');
    const [, second] = await collectionsOf(control);
    const everything = () => inExtension(control, ({ api }) => api.storage.local.get(null));
    const before = await everything();

    const page = await browser.newPage();
    await page.evaluateOnNewDocument(failReads, true);
    await navigateReady(page, `${pageUrl}#${second.id}`);
    assert.deepEqual(await emptyState(page), ['Couldn’t read your saved tabs.', 'Retry']);
    assert.equal(await page.$eval('#total-tabs', (el) => el.checkVisibility()), false, 'the sidebar doesn’t say 0 tabs');
    assert.deepEqual(await everything(), before, 'nothing was written');

    await page.evaluate(() => globalThis.setReadsFail(false));
    await focus(page);
    await page.click('#retry-read');
    await until(async () => (await shown(page)).length === 1, 'the collection in the address');
    assert.deepEqual(await shown(page), [second.tabs.map((x) => x.title)]);
    assert.equal(await emptyState(page), null);
    assert.equal(await page.$eval('#total-tabs', (el) => el.checkVisibility() && el.textContent), '2 tabs');
  });

  test('an empty page that can’t read tabs saved since says so, and Retry shows them even without the icons', async (t) => {
    const { browser, pageUrl, control } = await setup(t);
    const page = await openTabStore(browser, pageUrl);
    assert.deepEqual(await emptyState(page), ['No saved tabs.', 'Setup guide']);
    await page.evaluate(failReads, true);
    await seed(control, 'https://example.com/a | a');
    const failed = async () => (await emptyState(page))?.[0] === 'Couldn’t read your saved tabs.';
    await until(failed, 'the failed read');

    await focus(page);
    await page.click('#retry-read');
    await inExtension(control, () => new Promise((r) => setTimeout(r, 100)));
    assert.equal(await failed(), true, 'still failing');
    // Only Firefox keeps the icons in storage.
    await page.evaluate(() => globalThis.setReadsFail('favicons'));
    await page.click('#retry-read');
    await until(async () => (await shown(page)).flat().join() === 'a', 'the saved tab');
    assert.equal(await emptyState(page), null);
  });

  // What a page says about a failed read, or null while it says nothing.
  const unread = (page, id) => page.$eval(id, (el) => el.innerText.split('\n').map((line) => line.trim()).filter(Boolean)).catch(() => null);

  test('a page that lists tabs says when it can’t read a change, keeps the tabs and the offered Undo, and catches up on Retry', async (t) => {
    const { browser, pageUrl, control } = await setup(t);
    await seed(control, 'https://example.com/a | a\nhttps://example.com/b | b');
    const page = await openTabStore(browser, pageUrl);
    await page.click('.tabs li:nth-child(1) .remove');
    await until(async () => (await shown(page)).flat().join() === 'b', 'the deletion');
    await page.waitForSelector('#status .status-undo');
    assert.equal(await unread(page, '#tabs-unread'), null);

    await page.evaluate(failReads, true);
    await seed(control, 'https://example.com/c | c');
    await until(() => unread(page, '#tabs-unread'), 'the failed read');
    assert.deepEqual(await unread(page, '#tabs-unread'), ['Couldn’t read your saved tabs.', 'Retry']);
    assert.deepEqual((await shown(page)).flat(), ['b'], 'what was read before stays');
    assert.equal(await emptyState(page), null);
    assert.equal(await page.$eval('#status .status-undo', (el) => el.checkVisibility()), true);

    await focus(page);
    await page.click('#tabs-unread button');
    await inExtension(control, () => new Promise((r) => setTimeout(r, 100)));
    assert.notEqual(await unread(page, '#tabs-unread'), null, 'still failing');
    await page.evaluate(() => globalThis.setReadsFail(false));
    await page.click('#tabs-unread button');
    await until(async () => (await unread(page, '#tabs-unread')) === null, 'the message to go');
    await until(async () => (await tree(page)).length === 2, 'both collections');
  });

  test('Options that can’t be read say so, and Retry shows them', async (t) => {
    const { control } = await setup(t);
    await control.evaluate(failReads, 'settings');
    await control.click('#options');
    await until(() => unread(control, '#options-unread'), 'the failed read');
    assert.deepEqual(await unread(control, '#options-unread'), ['Couldn’t read your options.', 'Retry']);
    assert.equal(await control.$('#keep-after-restore'), null);

    await control.evaluate(() => globalThis.setReadsFail(false));
    await control.click('#options-unread button');
    await control.waitForSelector('#keep-after-restore');
    assert.equal(await unread(control, '#options-unread'), null);

    // Once they are shown, a later failed read leaves them, and what is typed in the sync form.
    await control.type('#sync-bucket', 'typed');
    await control.evaluate(() => globalThis.setReadsFail('settings'));
    await inExtension(control, ({ api }) => api.storage.local.set({ settings: { keepAfterRestore: true } }));
    await until(() => unread(control, '#options-unread'), 'the later failed read');
    await control.evaluate(() => globalThis.setReadsFail(false));
    await control.click('#options-unread button');
    await until(() => control.$eval('#keep-after-restore', (el) => el.checked), 'the changed option');
    assert.equal(await unread(control, '#options-unread'), null);
    assert.equal(await control.$eval('#sync-bucket', (el) => el.value), 'typed');
  });

  // Firefox doesn't run evaluateOnNewDocument scripts in extension pages.
  test('a setup page that can’t read the options says so, and Retry starts it', { skip: kind === 'firefox' }, async (t) => {
    const { browser, onboardingUrl } = await setup(t);
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(failReads, true);
    await navigateReady(page, onboardingUrl);
    assert.deepEqual(await unread(page, '#setup-unread'), ['Couldn’t read your options.', 'Retry']);
    await page.evaluate(() => globalThis.setReadsFail(false));
    await page.click('#setup-unread button');
    await page.waitForSelector('#onb-keep-after-restore');
    assert.equal(await unread(page, '#setup-unread'), null);
  });

  test('search filters tabs by title or URL and hides collections with no match', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('apple'), site.url('banana')]));
    await save(control, await newWindow(control, [site.url('cherry')]));
    await focus(control);
    await control.waitForSelector('.collection');
    await control.type('#search', 'an');
    assert.deepEqual(await shown(control), [['banana']]);
    await control.$eval('#search', (el) => (el.value = ''));
    await control.type('#search', 'BAN 127');
    assert.deepEqual(await shown(control), [['banana']], 'every word has to match, in the title or the URL');
    await control.$eval('#search', (el) => (el.value = ''));
    await control.type('#search', '127.0.0.1');
    assert.equal((await shown(control)).length, 2);
    await control.$eval('#search', (el) => (el.value = ''));
    // The page opened before the second save, so the older collection is still the selected one.
    await control.type('#search', 'cherry');
    assert.equal((await tree(control)).length, 2, 'the sidebar always lists every collection');
    assert.equal((await shown(control)).length, 1, 'only the matching collection is shown');
    assert.equal(await control.$('#restore'), null, 'Restore lives on each collection header');
    await control.click('#tree > li:nth-child(2) > .node');
    assert.equal(await control.$eval('#search', (el) => el.value), '', 'picking a collection ends the search');
    assert.equal((await shown(control)).length, 1);
  });

  test('the sidebar lists every collection, newest first, and picking one shows only that one', async (t) => {
    const { control } = await setup(t);
    await seed(control, 'https://a.test/ | A\nhttps://b.test/ | B\n\nhttps://c.test/ | C\n');
    await until(async () => (await tree(control)).length === 2);
    assert.deepEqual((await tree(control)).map(([, count]) => count), [1, 2]);
    assert.deepEqual(await shown(control), [['C']], 'the newest collection opens first');
    assert.equal(await control.$eval('#tree [aria-selected="true"] > .node', (el) => el.querySelector('.count').textContent), '1');
    await control.click('#tree > li:nth-child(2) > .node');
    assert.deepEqual(await shown(control), [['A', 'B']]);
    assert.equal(await control.$eval('#tree [aria-selected="true"] > .node', (el) => el.querySelector('.count').textContent), '2');
    await menu(control, 'rename');
    await control.keyboard.type('Letters');
    await control.keyboard.press('Enter');
    await until(async () => (await tree(control))[1][0] === 'Letters');
  });

  test('a delete armed for one collection never deletes the next one selected', async (t) => {
    const { control } = await setup(t);
    await seed(control, 'https://a.test/ | A\n\nhttps://b.test/ | B\n');
    await until(async () => (await tree(control)).length === 2);
    await menu(control, 'delete');
    // Another TabStore tab deletes the selected collection, so this page selects the other one.
    const [newest] = await collectionsOf(control);
    await inExtension(control, ({ store }, id) => store.deleteCollections([id]), newest.id);
    await until(async () => (await tree(control)).length === 1);
    assert.equal(await control.$eval('#item-menu', (el) => el.matches(':popover-open')), false, 'the menu closes when its collection goes');
    await menu(control, 'delete');
    assert.equal(await control.$eval('#item-menu [data-action="delete"]', (el) => el.textContent), 'Confirm delete');
    assert.equal((await collectionsOf(control)).length, 1);
  });

  test('"Restore in a new window" opens the tabs in a window of their own', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a'), site.url('b')]));
    await focus(control);
    await control.waitForSelector('.collection');
    await menu(control, 'restore-new-window');
    await until(async () => (await collectionsOf(control)).length === 0);
    const windowsWith = () =>
      inExtension(control, async ({ api }) => (await api.windows.getAll({ populate: true })).map((w) => w.tabs.map((x) => x.url)));
    await until(
      async () => (await windowsWith()).some((urls) => urls.join() === [site.url('a'), site.url('b')].join()),
      'a window with only the restored tabs',
    );
  });

  test('"Restore in a new incognito window" opens the web pages privately and keeps the collection (Chromium)', { skip: kind === 'firefox' }, async (t) => {
    const { browser, control, site } = await setup(t);
    await seedTabs(control, [
      { url: site.url('a'), title: 'a' },
      { url: site.url('b'), title: 'b' },
      { url: 'file:///etc/hosts', title: 'hosts' },
    ]);
    await control.waitForSelector('.collection');
    assert.equal(await control.$eval('[data-action="restore-private-window"]', (el) => el.textContent), 'Restore in a new incognito window');
    await menu(control, 'restore-private-window');
    await until(async () => (await control.$eval('#status', (el) => el.textContent)) === 'Opened 2 tabs in an incognito window.');
    // Chromium hides the window from an extension that isn't allowed in incognito, so look from
    // outside, through CDP: Puppeteer files the incognito pages under its default context, but CDP
    // gives them the incognito profile's own browserContextId.
    const cdp = await browser.target().createCDPSession();
    t.after(async () => {
      try {
        const { targetInfos } = await cdp.send('Target.getTargets');
        const regular = targetInfos.find((x) => x.url === control.url())?.browserContextId;
        for (const info of targetInfos) {
          if (info.type === 'page' && info.browserContextId !== regular) {
            await cdp.send('Target.closeTarget', { targetId: info.targetId }).catch(() => {});
          }
        }
      } finally {
        await cdp.detach().catch(() => {});
      }
    });
    const privatePages = async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const regular = targetInfos.find((x) => x.url === control.url()).browserContextId;
      return targetInfos.filter((x) => x.type === 'page' && x.browserContextId !== regular).map((x) => x.url);
    };
    await until(async () => {
      const urls = await privatePages();
      return [site.url('a'), site.url('b')].every((url) => urls.includes(url));
    }, 'both pages in an incognito window');
    assert.equal((await privatePages()).includes('file:///etc/hosts'), false, 'only web pages open');
    assert.equal((await collectionsOf(control))[0].tabs.length, 3);
  });

  test('"Restore in a new incognito window" says so when a collection has no web pages (Chromium)', { skip: kind === 'firefox' }, async (t) => {
    const { control } = await setup(t);
    await seedTabs(control, [{ url: 'file:///etc/hosts', title: 'hosts' }]);
    await control.waitForSelector('.collection');
    await menu(control, 'restore-private-window');
    await until(async () => (await control.$eval('#status', (el) => el.textContent)) === 'None of these tabs can open in an incognito window.');
  });

  test('"Restore in a new private window" explains how to allow private windows (Firefox)', { skip: kind !== 'firefox' }, async (t) => {
    const { control, site } = await setup(t);
    await seed(control, `${site.url('a')} | a\n`);
    await control.waitForSelector('.collection');
    assert.equal(await control.$eval('[data-action="restore-private-window"]', (el) => el.textContent), 'Restore in a new private window');
    const windows = async () => (await inExtension(control, ({ api }) => api.windows.getAll())).length;
    const before = await windows();
    await menu(control, 'restore-private-window');
    await until(async () => (await control.$eval('#status', (el) => el.textContent)).includes('“Run in Private Windows” to Allow'));
    assert.equal(await windows(), before);
    assert.equal((await collectionsOf(control))[0].tabs.length, 1);
  });

  test('"Copy links" copies the collection as "url | title" lines', async (t) => {
    const { control } = await setup(t);
    await seed(control, 'https://a.test/ | A\nhttps://b.test/ | B\n');
    await control.waitForSelector('.collection');
    await control.evaluate(() => {
      navigator.clipboard.writeText = async (text) => (document.body.dataset.copied = text);
    });
    await menu(control, 'copy');
    await until(async () => (await control.$eval('#status', (el) => el.textContent)) === 'Copied 2 links.');
    assert.equal(await control.$eval('body', (el) => el.dataset.copied), 'https://a.test/ | A\nhttps://b.test/ | B\n');
  });

  test('the options button opens options in-page and closes back to collections', async (t) => {
    const { control, optionsUrl } = await setup(t);
    await seed(control, 'https://a.test/ | A\n');
    await control.waitForSelector('.collection');

    await control.click('#options');
    await control.waitForSelector('#options-panel #keep-after-restore');
    assert.equal(await control.$eval('#options', (el) => el.getAttribute('aria-pressed')), 'true');
    assert.equal(await control.$eval('#collections', (el) => el.hidden), true);
    assert.equal((await inExtension(control, ({ api }) => api.tabs.query({}))).some((x) => x.url === optionsUrl), false);

    await control.click('#keep-after-restore');
    await until(async () => (await inExtension(control, ({ store }) => store.getSettings())).keepAfterRestore === true);

    await control.click('#close-options');
    await until(async () => (await control.$('#options-panel')) === null);
    assert.equal(await control.$eval('#options', (el) => el.getAttribute('aria-pressed')), 'false');
    assert.equal(await control.$eval('#collections', (el) => el.hidden), false);

    await control.click('#options');
    await control.waitForSelector('#options-panel #close-options');
    await control.click('#tree .node');
    await until(async () => (await control.$('#options-panel')) === null);
  });

  test('"Remove duplicates" in a collection header removes duplicates in that collection and is disabled when locked', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a'), site.url('b'), site.url('a')]));
    await focus(control);
    await control.waitForSelector('.collection');
    assert.equal(await control.$('#dedupe-all'), null, 'there is no global dedupe button');
    await control.click('.collection .collection-dedupe');
    await until(async () => (await collectionsOf(control))[0]?.tabs.length === 2);
    assert.deepEqual(titles(await collectionsOf(control)), [['a', 'b']]);

    await menu(control, 'lock');
    await until(async () => (await collectionsOf(control))[0]?.locked === true);
    await until(() =>
      control.$eval(
        '.collection .collection-dedupe',
        (el) => el.disabled || el.getAttribute('aria-disabled') === 'true',
      ),
    );
  });

  test('import from text skips invalid lines and unsafe URLs, and export as text downloads the same format', async (t) => {
    const { browser, optionsUrl } = await setup(t);
    const control = await openTabStore(browser, optionsUrl);

    // Non-URLs and unsafe schemes alone produce an error and save nothing.
    await control.$eval('#import-text', (el) => {
      el.value = '# Notes\njavascript:alert(1) | XSS\ndata:text/html,hi\n';
    });
    await control.click('#import');
    await until(async () => (await control.$eval('#import-result', (el) => el.textContent)) === 'No valid links found to import.');
    assert.equal((await collectionsOf(control)).length, 0);

    // Mixed text keeps only valid http(s) links.
    await control.$eval('#import-text', (el) => {
      el.value = 'Heading\nhttps://a.test/ | A\njavascript:void(0) | Bad\nhttps://b.test/ | B\n\nJust a note\n\nhttps://c.test/ | C\n';
    });
    await control.click('#import');
    // Polled from here: waitForFunction uses Function(), which the extension's CSP blocks in Firefox.
    await until(async () => (await control.$eval('#import-result', (el) => el.textContent)) === 'Imported 3 tabs in 2 collections.');
    assert.deepEqual(titles(await collectionsOf(control)), [['C'], ['A', 'B']]);

    const exported = await control.evaluate(
      () =>
        new Promise((resolve) => {
          HTMLAnchorElement.prototype.click = function () {
            fetch(this.href).then((r) => r.text()).then(resolve);
          };
          document.querySelector('#export').click();
        }),
    );
    assert.equal(exported, 'https://a.test/ | A\nhttps://b.test/ | B\n\nhttps://c.test/ | C\n');
  });

  test('JSON backup exports folders, metadata and order, and restores cleanly from file or text without overwriting', async (t) => {
    const { browser, optionsUrl } = await setup(t);
    const options = await openTabStore(browser, optionsUrl);

    // Seed folders and collections with names, timestamps, manual positions, starred and locked flags.
    await inExtension(options, async ({ store }) => {
      const { newCollection, newFolder, setLocked, setStarred } = await import('/lib/collections.js');
      const parent = newFolder('Work', null, { now: 100 });
      const child = newFolder('Docs', parent.id, { now: 200 });
      const inChild = {
        ...setLocked(setStarred(newCollection([{ url: 'https://a.test/', title: 'Alpha' }, { url: 'https://b.test/', title: '' }], { name: 'Specs', now: 300 }), true, 310), true, 320),
        folderId: child.id,
        position: 2,
      };
      const atRoot = {
        ...newCollection([{ url: 'https://c.test/', title: 'Gamma' }], { name: 'Loose', now: 400 }),
        position: 1,
      };
      await store.updateTree(() => ({ changed: [inChild, atRoot], changedFolders: [parent, child] }));
    });

    const before = await inExtension(options, ({ store }) => store.getTree());

    // Download JSON backup.
    const { filename, text: backup } = await options.evaluate(
      () =>
        new Promise((resolve) => {
          HTMLAnchorElement.prototype.click = function () {
            const filename = this.download;
            fetch(this.href)
              .then((r) => r.text())
              .then((text) => resolve({ filename, text }));
          };
          document.querySelector('#export-json').click();
        }),
    );
    assert.match(filename, /^tabstore-\d{4}-\d{2}-\d{2}\.json$/);
    const parsed = JSON.parse(backup);
    assert.equal(parsed.v, 1);
    assert.equal(parsed.folders.length, 2);
    assert.equal(parsed.collections.length, 2);

    // Invalid .json file reports an error and leaves storage untouched.
    await options.evaluate(() => {
      const input = document.querySelector('#import-file');
      const dt = new DataTransfer();
      dt.items.add(new File(['{"v": 99, "collections": []}'], 'future.json', { type: 'application/json' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await until(async () => (await options.$eval('#import-result', (el) => el.textContent)).includes('newer version of TabStore'));

    // Import the JSON backup file alongside existing data: IDs remap so nothing is overwritten.
    await options.evaluate((content) => {
      const input = document.querySelector('#import-file');
      const dt = new DataTransfer();
      dt.items.add(new File([content], 'backup.json', { type: 'application/json' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, backup);
    await until(
      async () => (await options.$eval('#import-result', (el) => el.textContent)) === 'Imported 3 tabs in 2 collections and 2 folders.',
    );

    const afterFile = await inExtension(options, ({ store }) => store.getTree());
    assert.equal(afterFile.folders.length, 4);
    assert.equal(afterFile.collections.length, 4);
    // Original records are completely untouched.
    const origIds = new Set([...before.folders.map((f) => f.id), ...before.collections.map((c) => c.id)]);
    const importedFolders = afterFile.folders.filter((f) => !origIds.has(f.id));
    const importedCollections = afterFile.collections.filter((c) => !origIds.has(c.id));
    assert.equal(importedFolders.length, 2);
    assert.equal(importedCollections.length, 2);

    const newWork = importedFolders.find((f) => f.name === 'Work');
    const newDocs = importedFolders.find((f) => f.name === 'Docs');
    assert.equal(newWork.parentId, null);
    assert.equal(newDocs.parentId, newWork.id);

    const newSpecs = importedCollections.find((c) => c.name === 'Specs');
    assert.equal(newSpecs.folderId, newDocs.id);
    assert.equal(newSpecs.createdAt, 300);
    assert.equal(newSpecs.position, 2);
    assert.equal(newSpecs.starred, true);
    assert.equal(newSpecs.locked, true);
    assert.deepEqual(
      newSpecs.tabs.map(({ url, title }) => [url, title]),
      [
        ['https://a.test/', 'Alpha'],
        ['https://b.test/', ''],
      ],
    );

    // Pasting JSON into the textarea also works seamlessly.
    await options.$eval('#import-text', (el, content) => {
      el.value = content;
    }, backup);
    await options.click('#import');
    await until(async () => (await inExtension(options, ({ store }) => store.getTree())).collections.length === 6);
    assert.equal(await options.$eval('#import-text', (el) => el.value), '');
  });

  test('the options page turns "Keep collections after restoring" on and off', async (t) => {
    const { browser, optionsUrl } = await setup(t);
    const options = await openTabStore(browser, optionsUrl);
    const keep = async () => (await inExtension(options, ({ store }) => store.getSettings())).keepAfterRestore;
    await options.click('#keep-after-restore');
    await until(keep);
    await options.click('#keep-after-restore');
    await until(async () => !(await keep()));
  });

  test('URL display density updates open TabStore pages live and keeps hrefs and URL search intact', async (t) => {
    const { browser, optionsUrl, control } = await setup(t);
    await seedTabs(control, [
      { url: 'https://www.example.com/docs/intro', title: 'Intro' },
      { url: 'https://sub.example.org/path?q=1', title: 'Sub' },
      { url: 'about:blank', title: 'Blank' },
    ]);
    await control.waitForSelector('.collection .tabs li');

    const tabRows = () =>
      control.$$eval('.collection .tabs li', (els) =>
        els.map((li) => ({
          href: li.querySelector('.open').getAttribute('href'),
          url: li.querySelector('.url').textContent,
          hidden: li.querySelector('.url').hidden,
          display: getComputedStyle(li.querySelector('.url')).display,
        })),
      );

    assert.deepEqual(
      (await tabRows()).map((r) => [r.url, r.hidden]),
      [
        ['https://www.example.com/docs/intro', false],
        ['https://sub.example.org/path?q=1', false],
        ['about:blank', false],
      ],
    );

    const options = await openTabStore(browser, optionsUrl);
    assert.equal(await options.$eval('#url-display', (el) => el.value), 'full');

    await options.select('#url-display', 'domain');
    await until(async () => (await tabRows())[0].url === 'example.com');
    assert.deepEqual(
      (await tabRows()).map((r) => [r.url, r.hidden, r.href]),
      [
        ['example.com', false, 'https://www.example.com/docs/intro'],
        ['sub.example.org', false, 'https://sub.example.org/path?q=1'],
        ['about:blank', false, 'about:blank'],
      ],
    );

    await options.select('#url-display', 'none');
    await until(async () => (await tabRows()).every((r) => r.hidden && r.display === 'none'));
    assert.deepEqual(
      (await tabRows()).map((r) => r.href),
      ['https://www.example.com/docs/intro', 'https://sub.example.org/path?q=1', 'about:blank'],
    );

    // Search still matches against the full URL even when URLs are hidden.
    await focus(control);
    await control.type('#search', 'docs/intro');
    await until(async () => (await shown(control)).length === 1 && (await shown(control))[0].length === 1);
    assert.deepEqual(await shown(control), [['Intro']]);

    await focus(options);
    await options.select('#url-display', 'full');
    await until(async () => (await tabRows())[0].url === 'https://www.example.com/docs/intro' && !(await tabRows())[0].hidden);
  });

  test('the options page changes the copy format and both collection copy and selection copy use it', async (t) => {
    const { browser, optionsUrl, control } = await setup(t);
    const options = await openTabStore(browser, optionsUrl);
    const copyFormat = async () => (await inExtension(options, ({ store }) => store.getSettings())).copyFormat;
    assert.equal(await options.$eval('#copy-format', (el) => el.value), 'url-title');
    assert.equal(await copyFormat(), 'url-title');

    await seed(control, 'https://a.test/ | Alpha [1]\nhttps://b.test/(x) | Beta & Co\n');
    await focus(control);
    await control.waitForSelector('.collection');
    await control.evaluate(() => {
      window.__copied = [];
      navigator.clipboard.writeText = async (text) => {
        window.__copied.push({ kind: 'text', text });
      };
      navigator.clipboard.write = async (items) => {
        const [item] = items;
        const html = item.types.includes('text/html') ? await (await item.getType('text/html')).text() : null;
        const text = item.types.includes('text/plain') ? await (await item.getType('text/plain')).text() : null;
        window.__copied.push({ kind: 'item', html, text });
      };
    });
    const lastCopied = () => control.evaluate(() => window.__copied.at(-1));

    await options.select('#copy-format', 'title-url');
    await until(async () => (await copyFormat()) === 'title-url');
    await menu(control, 'copy');
    await until(async () => (await lastCopied())?.text === 'Alpha [1] | https://a.test/\nBeta & Co | https://b.test/(x)\n');

    await options.select('#copy-format', 'url');
    await until(async () => (await copyFormat()) === 'url');
    await clickRow(control, 'Alpha [1]');
    await control.click('#copy-selected');
    await until(async () => (await lastCopied())?.text === 'https://a.test/\n');
    await control.click('#clear-selection');

    await options.select('#copy-format', 'markdown');
    await until(async () => (await copyFormat()) === 'markdown');
    await menu(control, 'copy');
    await until(
      async () => (await lastCopied())?.text === '[Alpha \\[1\\]](https://a.test/)\n[Beta & Co](https://b.test/%28x%29)\n',
    );

    await options.select('#copy-format', 'rich');
    await until(async () => (await copyFormat()) === 'rich');
    await clickRow(control, 'Beta & Co');
    await control.click('#copy-selected');
    await until(async () => (await lastCopied())?.kind === 'item');
    assert.deepEqual(await lastCopied(), {
      kind: 'item',
      html: '<ul><li><a href="https://b.test/(x)">Beta &amp; Co</a></li></ul>',
      text: 'https://b.test/(x) | Beta & Co\n',
    });

    // When ClipboardItem isn't available, rich format falls back to plain text.
    await control.evaluate(() => {
      window.ClipboardItem = undefined;
    });
    await control.click('#copy-selected');
    await until(async () => (await lastCopied())?.kind === 'text');
    assert.deepEqual(await lastCopied(), {
      kind: 'text',
      text: 'https://b.test/(x) | Beta & Co\n',
    });
  });

  test('clicking the toolbar button saves the window', { skip: kind !== 'chrome' && 'only Chromium can press the toolbar button from a test' }, async (t) => {
    const { browser, id, control, site } = await setup(t);
    const page = await browser.newPage();
    await page.goto(site.url('clicked'));
    await page.triggerExtensionAction((await browser.extensions()).get(id));
    await until(async () => (await collectionsOf(control)).length === 1);
    assert.ok((await collectionsOf(control))[0].tabs.some((x) => x.url === site.url('clicked')));
  });

  test('saving part of a window takes the tabs relative to the given tab', async (t) => {
    const { control, site } = await setup(t);
    const win = await newWindow(control, ['a', 'b', 'c', 'd'].map(site.url));
    const tabOf = (name) =>
      inExtension(control, async ({ api }, { win, url }) => (await api.tabs.query({ windowId: win })).find((x) => x.url === url), { win, url: site.url(name) });
    const saveScope = async (scope, name) => inExtension(control, ({ actions }, { scope, tab }) => actions.saveTabs(scope, tab), { scope, tab: await tabOf(name) });

    await saveScope('right', 'b');
    assert.deepEqual(titles(await collectionsOf(control)), [['c', 'd']]);
    await saveScope('this', 'a');
    assert.deepEqual((await collectionsOf(control))[0].tabs.map((x) => x.title), ['a']);
    const open = (await windowState(control, win)).tabs.filter((x) => !x.page).map((x) => x.url);
    assert.deepEqual(open, [site.url('b')]);
  });

  test('tabs from a site that is never saved stay open, and the site can be removed in options', async (t) => {
    const { browser, optionsUrl, control, site } = await setup(t);
    const win = await newWindow(control, [site.url('a')]);
    await inExtension(control, ({ actions }, url) => actions.excludeSiteOf(url), site.url('a'));
    await save(control, win);
    assert.equal((await collectionsOf(control)).length, 0);
    assert.ok((await windowState(control, win)).tabs.some((x) => x.url === site.url('a')), 'the tab stayed open');

    const options = await openTabStore(browser, optionsUrl);
    await focus(options);
    await options.waitForSelector('#excluded-sites .remove');
    assert.equal(await options.$eval('#excluded-sites li', (el) => el.firstChild.textContent), '127.0.0.1');
    await options.click('#excluded-sites .remove');
    await until(async () => (await inExtension(options, ({ store }) => store.getSettings())).excludedSites.length === 0);
    await until(() => options.$eval('#no-excluded-sites', (el) => !el.hidden));
    await save(control, win);
    assert.equal((await collectionsOf(control)).length, 1);
  });

  test('the browser accepts every right-click menu item', async (t) => {
    const { control } = await setup(t);
    const ids = ['open', 'save:window', 'save:group', 'save:selected', 'save:this', 'save:others', 'save:left', 'save:right', 'save-all', 'exclude'];
    // There's no API to list menu items, but updating one that was never created fails.
    const missing = () =>
      inExtension(
        control,
        async ({ api }, ids) => {
          const results = await Promise.allSettled(ids.map((id) => api.contextMenus.update(id, {})));
          return ids.filter((_, i) => results[i].status === 'rejected');
        },
        ids,
      );
    await until(async () => (await missing()).length === 0, 'every menu item to exist');
  });

  test('excluding two sites at once keeps both', async (t) => {
    const { control } = await setup(t);
    const sites = await inExtension(control, async ({ actions, store }) => {
      await Promise.all([actions.excludeSiteOf('https://a.test/'), actions.excludeSiteOf('https://b.test/')]);
      return (await store.getSettings()).excludedSites;
    });
    assert.deepEqual(sites, ['a.test', 'b.test']);
  });

  // The rows on screen, as [title, picked] pairs, and the selection bar's count.
  const picks = (page) => page.$$eval('.tabs li', (els) => els.map((el) => [el.querySelector('.open').textContent, el.querySelector('.pick').checked]));
  const pickedTitles = async (page) => (await picks(page)).filter(([, on]) => on).map(([title]) => title);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  async function clickRow(page, title, key) {
    if (key) await page.keyboard.down(key);
    await retryDetached(async () => {
      const row = await page.evaluateHandle((title) => [...document.querySelectorAll('.tabs li')].find((li) => li.querySelector('.open').textContent === title), title);
      await (await row.$('.url')).click();
    });
    if (key) await page.keyboard.up(key);
  }

  test('tabs are picked by click, Ctrl/Cmd+click, Shift+click and checkbox, and the selection bar appears', async (t) => {
    const { control } = await setup(t);
    await seed(control, 'https://a.test/ | A\nhttps://b.test/ | B\nhttps://c.test/ | C\nhttps://d.test/ | D\n');
    await control.waitForSelector('.collection');
    assert.equal(await control.$eval('#selection-bar', (el) => el.hidden), true);

    await clickRow(control, 'B');
    assert.deepEqual(await pickedTitles(control), ['B']);
    assert.equal(await control.$eval('#selection-count', (el) => el.textContent), '1 selected');
    assert.equal(await control.$eval('#selection-bar', (el) => el.hidden), false);
    assert.deepEqual(
      await control.$$eval('.collection .collection-restore', (els) => els.map((el) => el.checkVisibility())),
      [false],
    );

    await clickRow(control, 'D', 'Shift');
    assert.deepEqual(await pickedTitles(control), ['B', 'C', 'D']);
    await clickRow(control, 'C', modifier);
    assert.deepEqual(await pickedTitles(control), ['B', 'D']);
    await control.click('.tabs li:nth-child(1) .pick');
    assert.deepEqual(await pickedTitles(control), ['A', 'B', 'D']);
    await clickRow(control, 'C');
    assert.deepEqual(await pickedTitles(control), ['A', 'B', 'C', 'D'], 'clicking the row toggles that tab without clearing the rest');
    await clickRow(control, 'C');
    assert.deepEqual(await pickedTitles(control), ['A', 'B', 'D'], 'clicking a picked row again unpicks it');

    await control.keyboard.press('Escape');
    assert.deepEqual(await pickedTitles(control), []);
    assert.equal(await control.$eval('#selection-bar', (el) => el.hidden), true);
    assert.equal(await control.$eval('.collection .collection-restore', (el) => el.checkVisibility()), true);
    await control.keyboard.down(modifier);
    await control.keyboard.press('a');
    await control.keyboard.up(modifier);
    assert.deepEqual(await pickedTitles(control), ['A', 'B', 'C', 'D'], 'Ctrl/Cmd+A picks every tab on screen');
  });

  test('with one tab id in two collections, as sync can leave, picking or moving either tab leaves the other alone', async (t) => {
    const { control } = await setup(t);
    const [left, right] = await inExtension(control, async ({ store }) => {
      const { importText } = await import('/lib/collections.js');
      const [left, right] = importText('https://a.test/ | Left\nhttps://b.test/ | Alpha\n\nhttps://a.test/ | Right\nhttps://c.test/ | Beta');
      right.tabs[0].id = left.tabs[0].id;
      await store.putCollections([left, right]);
      return [left.id, right.id];
    });
    const tabsIn = async (id) => (await collectionsOf(control)).find((c) => c.id === id)?.tabs.map((x) => x.title);
    await control.type('#search', 'test');
    await until(async () => (await picks(control)).length === 4);

    await clickRow(control, 'Right');
    assert.deepEqual(await pickedTitles(control), ['Right']);
    assert.equal(await control.$eval('#selection-count', (el) => el.textContent), '1 selected');

    await control.click('#move-selected');
    await control.waitForSelector('#move-menu:popover-open');
    await control.click(`#move-menu [data-target="${left}"]`);
    await until(async () => (await tabsIn(left)).length === 3, 'the moved tab');
    assert.deepEqual([await tabsIn(left), await tabsIn(right)], [['Left', 'Alpha', 'Right'], ['Beta']]);

    await until(async () => (await picks(control)).length === 4);
    await clickRow(control, 'Left');
    assert.deepEqual(await pickedTitles(control), ['Left'], 'the moved tab has an id of its own');
    await control.click('#delete-selected');
    await control.click('#delete-selected');
    await until(async () => (await tabsIn(left)).length === 2, 'the deletion');
    assert.deepEqual([await tabsIn(left), await tabsIn(right)], [['Alpha', 'Right'], ['Beta']]);
  });

  test('picked tabs from several collections, found by search, are copied, moved and deleted together', async (t) => {
    const { control } = await setup(t);
    await seed(control, 'https://a.test/ | Apple\nhttps://b.test/ | Banana\n\nhttps://c.test/ | Avocado\nhttps://d.test/ | Cherry\n\nhttps://e.test/ | Elder\n');
    await until(async () => (await tree(control)).length === 3);
    await control.evaluate(() => {
      navigator.clipboard.writeText = async (text) => (document.body.dataset.copied = text);
    });

    await control.type('#search', 'a');
    await clickRow(control, 'Avocado');
    await clickRow(control, 'Banana', 'Shift');
    assert.deepEqual(await pickedTitles(control), ['Avocado', 'Apple', 'Banana'], 'a range spans collections, in screen order');

    await control.click('#copy-selected');
    await until(async () => (await control.$eval('#status', (el) => el.textContent)) === 'Copied 3 links.');
    assert.equal(await control.$eval('body', (el) => el.dataset.copied), 'https://a.test/ | Apple\nhttps://b.test/ | Banana\n\nhttps://c.test/ | Avocado\n');

    // Narrowing the search drops the tabs it hides from the selection.
    await control.type('#search', 'pp');
    assert.deepEqual(await pickedTitles(control), ['Apple']);
    await control.$eval('#search', (el) => (el.value = ''));
    await control.type('#search', 'a');
    await clickRow(control, 'Avocado', modifier);
    assert.deepEqual(await pickedTitles(control), ['Avocado', 'Apple']);

    await control.click('#move-selected');
    await control.waitForSelector('#move-menu:popover-open');
    const elder = (await collectionsOf(control)).find((c) => c.tabs[0].title === 'Elder');
    await control.click(`#move-menu [data-target="${elder.id}"]`);
    await until(async () => (await collectionsOf(control)).find((c) => c.id === elder.id)?.tabs.length === 3);
    assert.deepEqual(titles(await collectionsOf(control)), [['Elder', 'Avocado', 'Apple'], ['Cherry'], ['Banana']]);
    assert.deepEqual(await pickedTitles(control), [], 'the selection clears after an action');

    await clickRow(control, 'Banana');
    await clickRow(control, 'Avocado', modifier);
    await control.click('#move-selected');
    await control.waitForSelector('#move-menu:popover-open');
    await control.click('#move-menu [data-target=""]');
    // There were three collections before the move as well, so wait for the moved tabs instead.
    await until(async () => (await collectionsOf(control)).some((c) => c.tabs.map((t) => t.title).join() === 'Avocado,Banana'));
    assert.deepEqual(titles(await collectionsOf(control)).sort(), [['Avocado', 'Banana'], ['Cherry'], ['Elder', 'Apple']].sort(), 'moved into a new collection, and the emptied one is gone');

    await clickRow(control, 'Avocado');
    await clickRow(control, 'Apple', modifier);
    await control.click('#delete-selected');
    assert.equal(await control.$eval('#delete-selected', (el) => el.textContent), 'Confirm delete');
    assert.equal((await collectionsOf(control)).flatMap((c) => c.tabs).length, 5, 'the first click only asks for confirmation');
    await control.click('#delete-selected');
    await until(async () => (await collectionsOf(control)).flatMap((c) => c.tabs).length === 3);
    assert.deepEqual(titles(await collectionsOf(control)).sort(), [['Banana'], ['Cherry'], ['Elder']].sort());
  });

  test('opening picked tabs opens them in this window and takes them out of their collections', async (t) => {
    const { control, site } = await setup(t);
    await seed(control, `${site.url('a')} | a\n${site.url('b')} | b\n\n${site.url('c')} | c\n`);
    await until(async () => (await tree(control)).length === 2);
    await control.type('#search', '127.0.0.1');
    await clickRow(control, 'c');
    await clickRow(control, 'b', modifier);
    await control.click('#open-selected');
    await until(async () => (await collectionsOf(control)).flatMap((c) => c.tabs).length === 1);
    assert.deepEqual(titles(await collectionsOf(control)), [['a']]);
    await until(async () => {
      const urls = (await windowState(control, await controlWindow(control))).tabs.map((x) => x.url);
      return urls.includes(site.url('b')) && urls.includes(site.url('c'));
    }, 'the picked tabs to open');
  });

  // The address bar itself can't be typed into from Puppeteer, so these call the functions the
  // background script hands to omnibox.onInputChanged and onInputEntered.
  const omnibox = (page, fn, arg) =>
    page.evaluate(`(async () => {
      const omnibox = await import('/lib/omnibox.js');
      return (${fn})(omnibox, ${JSON.stringify(arg ?? null)});
    })()`);

  test('the address bar suggests matching saved tabs, and picking one opens it where the browser asks', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('apple'), site.url('banana')]));
    const win = await newWindow(control, [site.url('elsewhere')]);
    await inExtension(control, ({ api }, win) => api.windows.update(win, { focused: true }), win);

    const suggestions = await omnibox(control, (o) => o.suggestions(' BAN '));
    assert.deepEqual(suggestions.map((s) => s.content), [site.url('banana')]);
    assert.equal(
      suggestions[0].description,
      kind === 'firefox' ? `banana - ${site.url('banana')}` : `banana <dim>-</dim> <url>${site.url('banana')}</url>`,
      'Firefox shows plain text, Chromium parses XML',
    );
    assert.equal((await omnibox(control, (o) => o.suggestions('127'))).length, 2);

    await omnibox(control, (o, url) => o.enter(url, 'newBackgroundTab'), site.url('apple'));
    let state = await windowState(control, win);
    assert.deepEqual(state.tabs.map((x) => [x.url, x.active]), [[site.url('elsewhere'), true], [site.url('apple'), false]]);
    assert.deepEqual(titles(state.collections), [['banana']], 'an opened tab leaves its collection, as from the page');

    await omnibox(control, (o, url) => o.enter(url, 'currentTab'), site.url('banana'));
    await until(async () => (await windowState(control, win)).tabs[0]?.url === site.url('banana'), 'currentTab to navigate');
    // It leaves its collection once the browser has left the old page.
    await until(async () => (await collectionsOf(control)).length === 0, 'the opened tab to leave its collection');
    state = await windowState(control, win);
    assert.deepEqual(state.tabs.map((x) => [x.url, x.active]), [[site.url('banana'), true], [site.url('apple'), false]], 'currentTab replaces the active tab');
  });

  test('pressing Enter on typed words opens the TabStore page searching for them', async (t) => {
    const { browser, control, site, pageUrl } = await setup(t);
    // Seeded rather than saved, so the only other TabStore page is the one the search opens.
    await seed(control, `${site.url('apple')} | apple\n${site.url('banana')} | banana\n`);
    const win = await newWindow(control, [site.url('elsewhere')]);
    await inExtension(control, ({ api }, win) => api.windows.update(win, { focused: true }), win);

    await omnibox(control, (o) => o.enter('banana', 'currentTab'));
    const state = await windowState(control, win);
    assert.deepEqual(state.tabs.map((x) => [x.page ? 'tabstore' : x.url, x.active]), [['tabstore', true], [site.url('elsewhere'), false]]);
    const href = (p) => p.evaluate(() => location.href).catch(() => '');
    let page;
    await until(async () => {
      for (const p of await browser.pages()) {
        if (p !== control && !p.isClosed() && (await href(p)).startsWith(pageUrl)) {
          page = p;
          return true;
        }
      }
      return false;
    });
    await page.waitForSelector('html[data-ready]');
    assert.equal(await page.$eval('#search', (el) => el.value), 'banana');
    assert.deepEqual(await shown(page), [['banana']]);
    assert.equal(new URL(page.url()).search, '', 'the search leaves the URL, so a reload starts afresh');
    assert.equal(state.collections[0].tabs.length, 2, 'searching opens nothing');

    // A second search reloads the same TabStore tab with the new words.
    await omnibox(control, (o) => o.enter('apple', 'newForegroundTab'));
    await until(
      () =>
        page
          .evaluate(() => document.documentElement.hasAttribute('data-ready') && document.querySelector('#search')?.value === 'apple')
          .catch(() => false),
      'the reloaded TabStore page to finish loading the new search',
    );
    assert.deepEqual(await shown(page), [['apple']]);
    assert.equal((await windowState(control, win)).tabs.length, 2);
  });

  const menuItem = (page, action) =>
    page.$eval(`#item-menu [data-action="${action}"]`, (el) => ({ text: el.textContent, disabled: el.disabled }));

  test('a locked collection keeps its tabs when restored, and can\'t be renamed, changed or deleted until unlocked', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a'), site.url('a')]));
    await focus(control);
    await control.waitForSelector('.collection');
    const [before] = await collectionsOf(control);

    await menu(control, 'lock');
    await until(async () => (await collectionsOf(control))[0].locked === true);
    assert.ok((await collectionsOf(control))[0].updatedAt > before.updatedAt, 'locking bumps updatedAt');
    await control.waitForSelector('.collection.locked .locked-badge:not([hidden])');
    assert.equal(await control.$eval('.collection .name', (el) => el.readOnly), true);
    assert.equal(await control.$$eval('.collection .remove', (els) => els.length), 0, 'no tab delete buttons');
    assert.equal(await control.$$eval('.collection .move', (els) => els.length), 0, 'no tab move buttons');
    assert.equal(await control.$$eval('.collection .tabs li[draggable="true"]', (els) => els.length), 0, 'locked tabs are not draggable');
    assert.equal(await control.$eval('#tree .node .lock', (el) => el.hasAttribute('hidden')), false, 'the sidebar shows the lock');

    await control.click('#tree [aria-selected="true"] > .node .node-menu');
    await control.waitForSelector('#item-menu:popover-open');
    assert.deepEqual(await menuItem(control, 'lock'), { text: 'Unlock', disabled: false });
    for (const action of ['rename', 'dedupe', 'delete']) assert.equal((await menuItem(control, action)).disabled, true, action);
    await control.click('#item-menu [data-action="delete"]');
    assert.equal((await menuItem(control, 'delete')).text, 'Delete', 'a disabled delete never arms');
    await control.keyboard.press('Escape');

    const tabCount = async () => (await windowState(control, await controlWindow(control))).tabs.length;
    const open = await tabCount();
    await control.click('.collection .collection-restore');
    await control.click('.collection .open');
    await until(async () => (await tabCount()) === open + 3);
    assert.equal((await collectionsOf(control))[0].tabs.length, 2, 'restoring and opening keep every tab');

    await menu(control, 'lock');
    await until(async () => (await collectionsOf(control))[0].locked === false);
    await control.waitForSelector('.collection .remove');
    await menu(control, 'delete');
    await control.click('#item-menu [data-action="delete"]');
    await until(async () => (await collectionsOf(control)).length === 0);
  });

  test('a starred collection moves to the top of the sidebar with a star, and back when unstarred', async (t) => {
    const { control } = await setup(t);
    await seed(control, 'https://a.test/ | A\n\nhttps://b.test/ | B\n\nhttps://c.test/ | C\n');
    await until(async () => (await tree(control)).length === 3);
    const counts = () => control.$$eval('#tree .node', (els) => els.map((el) => [el.textContent, !el.querySelector('.star').hasAttribute('hidden')]));
    await control.click('#tree li:nth-child(3) .node');
    assert.deepEqual(await shown(control), [['A']]);

    await menu(control, 'star');
    await until(async () => (await counts())[0][1]);
    assert.equal((await tree(control)).length, 3);
    assert.equal(await control.$eval('#tree li:first-child', (el) => el.getAttribute('aria-selected')), 'true', 'it stays selected');
    assert.equal((await collectionsOf(control)).find((c) => c.tabs[0].title === 'A').starred, true);
    await control.click('#tree [aria-selected="true"] > .node .node-menu');
    await control.waitForSelector('#item-menu:popover-open');
    assert.equal((await menuItem(control, 'star')).text, 'Unstar');
    await control.click('#item-menu [data-action="star"]');
    await until(async () => !(await counts()).some(([, starred]) => starred));
    assert.equal(await control.$eval('#tree li:nth-child(3)', (el) => el.getAttribute('aria-selected')), 'true', 'back in date order');
  });

  test('queued Lock clicks stay locked, and unlocking mid-restore still keeps the locked collection', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a'), site.url('b'), site.url('c')]));
    await focus(control);
    await control.waitForSelector('.collection');

    await control.click('#tree [aria-selected="true"] > .node .node-menu');
    await control.waitForSelector('#item-menu:popover-open');
    await control.evaluate(() => {
      const item = document.querySelector('#item-menu [data-action="lock"]');
      item.click();
      item.click();
    });
    await until(async () => (await collectionsOf(control))[0].locked === true);
    // Wait for every queued collection write to finish before checking the final state.
    await inExtension(control, ({ store }) => navigator.locks.request(store.TREE_LOCK, () => {}));
    assert.equal((await collectionsOf(control))[0].locked, true, 'two clicks labelled Lock leave it locked');

    const winId = await controlWindow(control);
    const [{ id }] = await collectionsOf(control);
    await inExtension(
      control,
      async ({ actions, api, store }, { collectionId, targetWindow }) => {
        const { setLocked } = await import('/lib/collections.js');
        let unlocked;
        const onCreated = () => {
          api.tabs.onCreated.removeListener(onCreated);
          unlocked = store.updateCollection(collectionId, (c) => setLocked(c, false));
        };
        api.tabs.onCreated.addListener(onCreated);
        await actions.restoreCollection(collectionId, targetWindow);
        await unlocked;
      },
      { collectionId: id, targetWindow: winId },
    );
    const [after] = await collectionsOf(control);
    assert.equal(after.locked, false);
    assert.equal(after.tabs.length, 3, 'restoring a locked collection keeps its tabs even if unlocked mid-restore');
  });

  test('the options page saves restore behaviour settings and shows the private-window hint only when needed', async (t) => {
    const { browser, optionsUrl } = await setup(t);
    const options = await openTabStore(browser, optionsUrl);
    const settings = () => inExtension(options, ({ store }) => store.getSettings());

    await options.click('#discard-restored-tabs');
    await until(async () => (await settings()).discardRestoredTabs === true);

    await options.select('#restore-target', 'new-window-unless-only');
    await until(async () => (await settings()).restoreTarget === 'new-window-unless-only');

    await options.select('#focus-clicked-tab', 'foreground');
    await until(async () => (await settings()).focusClickedTab === true);

    const hintHidden = await options.$eval('#private-window-hint', (el) => el.hidden);
    if (kind === 'firefox') {
      assert.equal(hintHidden, false, 'Firefox without private-window access shows the hint');
      assert.ok((await options.$eval('#private-window-hint', (el) => el.textContent)).includes('“Run in Private Windows” to Allow'));
    } else {
      assert.equal(hintHidden, true, 'Chromium hides the Firefox private-window hint');
    }
  });

  test('with "Unload restored tabs to save memory" on, restored background tabs are discarded', async (t) => {
    const { control, site } = await setup(t);
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ discardRestoredTabs: true })));
    await seed(control, `${site.url('a')} | a\n${site.url('b')} | b\n`);
    await control.waitForSelector('.collection');
    await control.click('.collection .collection-restore');
    await until(async () => (await collectionsOf(control)).length === 0);

    const winId = await controlWindow(control);
    const restored = () =>
      inExtension(
        control,
        async ({ api, actions }, id) =>
          (await api.tabs.query({ windowId: id }))
            .filter((x) => !x.url.startsWith(actions.pageUrl()))
            .map((x) => ({ url: x.url, active: x.active, discarded: x.discarded })),
        winId,
      );
    await until(
      async () => {
        const tabs = await restored();
        return tabs.length === 2 && tabs[0].url === site.url('a') && tabs[1].url === site.url('b') && tabs.every((x) => !x.active && x.discarded);
      },
      'both restored background tabs to be discarded with their URLs intact',
    );

    // Also verify new-window restore with discardRestoredTabs enabled still activates the first tab.
    await seed(control, `${site.url('c')} | c\n${site.url('d')} | d\n`);
    await control.waitForSelector('.collection');
    await menu(control, 'restore-new-window');
    await until(async () => (await collectionsOf(control)).length === 0);
    const windowsWith = () =>
      inExtension(control, async ({ api }) =>
        (await api.windows.getAll({ populate: true })).map((w) =>
          w.tabs.map((x) => ({ url: x.url || x.pendingUrl, active: x.active, discarded: x.discarded })),
        ),
      );
    await until(
      async () =>
        (await windowsWith()).some(
          (tabs) => tabs.length === 2 && tabs[0].url === site.url('c') && tabs[0].active && tabs[1].url === site.url('d') && !tabs[1].active && tabs[1].discarded,
        ),
      'new window to focus the first tab and keep the second discarded',
    );
  });

  test('default restore target controls whether the Restore button opens a new window', async (t) => {
    const { control, site } = await setup(t);
    const windowsWith = () =>
      inExtension(control, async ({ api }) => (await api.windows.getAll({ populate: true })).map((w) => w.tabs.map((x) => x.url)));

    // "new-window" always opens a new window, even when TabStore is the only tab.
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ restoreTarget: 'new-window' })));
    await seed(control, `${site.url('a')} | a\n`);
    await control.waitForSelector('.collection');
    await control.click('.collection .collection-restore');
    await until(async () => (await collectionsOf(control)).length === 0);
    await until(
      async () => (await windowsWith()).some((urls) => urls.length === 1 && urls[0] === site.url('a')),
      'a new window for new-window target',
    );

    // "new-window-unless-only" stays in the current window when TabStore is the only tab.
    await focus(control);
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ restoreTarget: 'new-window-unless-only' })));
    await seed(control, `${site.url('b')} | b\n`);
    await control.waitForSelector('.collection');
    const winId = await controlWindow(control);
    await control.click('.collection .collection-restore');
    await until(async () => (await collectionsOf(control)).length === 0);
    await until(
      async () => (await windowState(control, winId)).tabs.some((x) => x.url === site.url('b')),
      'restoring in current window when TabStore is the only tab',
    );

    // Now that the current window has another tab alongside TabStore, "new-window-unless-only" opens a new window.
    await seed(control, `${site.url('c')} | c\n`);
    await control.waitForSelector('.collection');
    await control.click('.collection .collection-restore');
    await until(async () => (await collectionsOf(control)).length === 0);
    await until(
      async () => (await windowsWith()).some((urls) => urls.length === 1 && urls[0] === site.url('c')),
      'a new window when TabStore is not the only tab',
    );
  });

  test('single-tab click focus setting controls whether clicking a tab switches to it without breaking multi-select', async (t) => {
    const { control, site } = await setup(t);
    const winId = await controlWindow(control);
    await seed(control, `${site.url('a')} | A\n${site.url('b')} | B\n${site.url('c')} | C\n`);
    await control.waitForSelector('.collection');

    // Default: open in background and stay on TabStore.
    await control.click('.collection li:nth-child(1) .open');
    await until(async () => (await windowState(control, winId)).tabs.some((x) => x.url === site.url('a')));
    let tabs = (await windowState(control, winId)).tabs;
    assert.equal(tabs.find((x) => x.url === site.url('a')).active, false, 'background by default');
    assert.equal(tabs.find((x) => x.page).active, true, 'TabStore stays active');

    // Switch to foreground on single-tab click.
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ focusClickedTab: true })));

    // Ctrl/Cmd+click and Shift+click on the link still multi-select instead of opening.
    const clickLink = async (index, key) => {
      if (key) await control.keyboard.down(key);
      await control.click(`.collection li:nth-child(${index}) .open`);
      if (key) await control.keyboard.up(key);
    };
    await clickLink(1, modifier);
    await clickLink(2, 'Shift');
    assert.deepEqual(await pickedTitles(control), ['B', 'C']);
    assert.equal((await collectionsOf(control))[0].tabs.length, 2, 'modifier clicks select rather than open');
    await control.keyboard.press('Escape');

    // Plain click opens and switches to the tab.
    await control.click('.collection li:nth-child(1) .open');
    await until(async () => {
      const state = (await windowState(control, winId)).tabs;
      return state.find((x) => x.url === site.url('b'))?.active === true;
    }, 'clicked tab to become active');
  });

  test('the options page changes saving options and persists them', async (t) => {
    const { browser, optionsUrl } = await setup(t);
    const options = await openTabStore(browser, optionsUrl);
    const read = () => inExtension(options, ({ store }) => store.getSettings());

    assert.equal((await read()).toolbarAction, 'window');
    assert.equal((await read()).skipDuplicates, false);
    assert.equal((await read()).savePinnedTabs, false);

    await options.select('#toolbar-action', 'smart');
    await until(async () => (await read()).toolbarAction === 'smart');
    await options.select('#toolbar-action', 'current');
    await until(async () => (await read()).toolbarAction === 'current');
    await options.select('#toolbar-action', 'popup');
    await until(async () => (await read()).toolbarAction === 'popup');

    await options.click('#skip-duplicates');
    await until(async () => (await read()).skipDuplicates === true);

    await options.click('#save-pinned-tabs');
    await until(async () => (await read()).savePinnedTabs === true);
  });

  test('toolbar button action respects current, smart and window settings', async (t) => {
    const { control, site } = await setup(t);
    const runAction = (win) =>
      inExtension(
        control,
        async ({ api, actions }, windowId) => {
          const [active] = await api.tabs.query({ windowId, active: true });
          return actions.runToolbarAction(active);
        },
        win,
      );

    // "current" saves only the active tab.
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ toolbarAction: 'current' })));
    const winCurrent = await newWindow(control, [site.url('a'), site.url('b')]);
    await inExtension(
      control,
      async ({ api }, { win, url }) => {
        const target = (await api.tabs.query({ windowId: win })).find((x) => x.url === url);
        await api.tabs.update(target.id, { active: true });
      },
      { win: winCurrent, url: site.url('b') },
    );
    await runAction(winCurrent);
    assert.deepEqual(titles(await collectionsOf(control)), [['b']]);
    assert.deepEqual(
      (await windowState(control, winCurrent)).tabs.filter((x) => !x.page).map((x) => x.url),
      [site.url('a')],
    );

    // "smart" saves highlighted tabs when more than one is highlighted, otherwise the whole window.
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ toolbarAction: 'smart' })));
    const winSmart = await newWindow(control, [site.url('c'), site.url('d'), site.url('e')]);
    await inExtension(
      control,
      async ({ api }, win) => {
        const tabs = await api.tabs.query({ windowId: win });
        await api.tabs.highlight({ windowId: win, tabs: [tabs[0].index, tabs[2].index] });
      },
      winSmart,
    );
    await runAction(winSmart);
    assert.deepEqual(titles(await collectionsOf(control))[0], ['c', 'e']);
    assert.deepEqual(
      (await windowState(control, winSmart)).tabs.filter((x) => !x.page).map((x) => x.url),
      [site.url('d')],
    );

    // Only one tab left (not multi-selected): "smart" falls back to saving the window.
    await inExtension(
      control,
      async ({ api }, { win, url }) => {
        const target = (await api.tabs.query({ windowId: win })).find((x) => x.url === url);
        await api.tabs.update(target.id, { active: true });
      },
      { win: winSmart, url: site.url('d') },
    );
    await runAction(winSmart);
    assert.deepEqual(titles(await collectionsOf(control))[0], ['d']);
    assert.deepEqual((await windowState(control, winSmart)).tabs.filter((x) => !x.page), []);
  });

  test('skipDuplicates skips already-saved and repeated URLs while still closing those browser tabs', async (t) => {
    const { control, site } = await setup(t);
    await save(control, await newWindow(control, [site.url('a')]));
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ skipDuplicates: true })));

    // One already-saved URL, one new URL open twice: only one copy of "b" is saved, all three close.
    const win = await newWindow(control, [site.url('a'), site.url('b'), site.url('b')]);
    await save(control, win);
    assert.deepEqual(titles(await collectionsOf(control)), [['b'], ['a']]);
    assert.deepEqual((await windowState(control, win)).tabs.filter((x) => !x.page), []);

    // All tabs already saved: no new collection is created, and the duplicate tab still closes.
    const winAllDupes = await newWindow(control, [site.url('a')]);
    await save(control, winAllDupes);
    assert.equal((await collectionsOf(control)).length, 2);
    assert.deepEqual((await windowState(control, winAllDupes)).tabs.filter((x) => !x.page), []);
  });

  test('savePinnedTabs allows saving and closing pinned web tabs while keeping TabStore pinned', async (t) => {
    const { control, site } = await setup(t);
    await inExtension(control, ({ store }) => store.updateSettings(() => ({ savePinnedTabs: true })));
    const win = await newWindow(control, [site.url('pinned'), site.url('normal')], [0]);
    await save(control, win);

    const { collections, tabs } = await windowState(control, win);
    assert.equal(collections.length, 1);
    assert.deepEqual(collections[0].tabs.map((x) => x.title), ['pinned', 'normal']);
    assert.deepEqual(
      tabs.map((x) => [x.page ? 'tabstore' : x.url, x.pinned, x.active]),
      [['tabstore', true, true]],
      'pinned web tab closed, TabStore tab stays pinned and active',
    );
  });

  test('search matches collection names and combines them with tab text, on the page and in the address bar', async (t) => {
    const { control, site } = await setup(t);
    await inExtension(
      control,
      async ({ store }, { flights, hotel, invoices }) => {
        const { newCollection } = await import('/lib/collections.js');
        await store.putCollections([
          newCollection(
            [
              { url: flights, title: 'Flights' },
              { url: hotel, title: 'Hotel' },
            ],
            { name: 'Holiday', now: 2 },
          ),
          newCollection([{ url: invoices, title: 'Invoices' }], { name: 'Work', now: 1 }),
        ]);
      },
      { flights: site.url('flights'), hotel: site.url('hotel'), invoices: site.url('invoices') },
    );
    await until(async () => (await tree(control)).length === 2);

    await control.type('#search', 'holiday');
    assert.deepEqual(await shown(control), [['Flights', 'Hotel']], 'matching a collection name shows all of its tabs');

    await control.type('#search', ' flights');
    assert.deepEqual(await shown(control), [['Flights']], 'words can combine collection name and tab title');

    await control.$eval('#search', (el) => (el.value = ''));
    await control.type('#search', 'work 127.0.0.1');
    assert.deepEqual(await shown(control), [['Invoices']], 'words can combine collection name and tab URL');

    assert.deepEqual(
      (await omnibox(control, (o) => o.suggestions('holiday'))).map((s) => s.content),
      [site.url('flights'), site.url('hotel')],
    );
    assert.deepEqual(
      (await omnibox(control, (o) => o.suggestions('holiday hotel'))).map((s) => s.content),
      [site.url('hotel')],
    );
  });

  test('the sidebar shows the total saved tab count and updates live as tabs are added, deleted and restored', async (t) => {
    const { control, site } = await setup(t);
    const total = () => control.$eval('#total-tabs', (el) => el.textContent);
    assert.equal(await total(), '0 tabs');

    await save(control, await newWindow(control, [site.url('a'), site.url('b')]));
    await until(async () => (await total()) === '2 tabs');

    await save(control, await newWindow(control, [site.url('c')]));
    await until(async () => (await total()) === '3 tabs');

    await focus(control);
    await control.click('#tree > li:nth-child(2) > .node');
    await control.click('.collection li:nth-child(1) .remove');
    await until(async () => (await total()) === '2 tabs');

    await control.click('.collection .collection-restore');
    await until(async () => (await total()) === '1 tab');

    await control.click('.collection .collection-restore');
    await until(async () => (await total()) === '0 tabs');
  });

  test('triggering save multiple times at once only saves one collection', async (t) => {
    const { control, site } = await setup(t);
    const urls = Array.from({ length: 12 }, (_, i) => site.url(`page-${i}`));
    const win = await newWindow(control, urls);
    const results = await inExtension(
      control,
      ({ actions }, windowId) => Promise.all([actions.saveWindow(windowId), actions.saveWindow(windowId), actions.saveWindow(windowId)]),
      win,
    );
    assert.equal(results.filter(Boolean).length, 1);
    const state = await windowState(control, win);
    assert.equal(state.collections.length, 1);
    assert.equal(state.collections[0].tabs.length, 12);
    assert.equal(state.tabs.length, 1);
    assert.ok(state.tabs[0].page);
    assert.ok(state.tabs[0].url.includes(`#${state.collections[0].id}`));
  });
});
