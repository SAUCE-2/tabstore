// Saving, restoring and managing lists in a real browser with the real extension loaded.
// Each test starts its own browser, so no state leaks between tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inExtension, kind, launch, openTabStore, startSite } from './harness.js';

async function setup(t) {
  const env = await launch();
  const site = await startSite();
  t.after(async () => {
    await env.browser.close();
    site.close();
  });
  // A TabStore page in the first window, used to drive and inspect the extension.
  const control = await openTabStore(env.browser, env.pageUrl);
  // Close the browser's starting blank tab, so a blank tab always means one still loading.
  for (const page of await env.browser.pages()) if (page !== control) await page.close();
  return { ...env, site, control };
}

// Opens a window with these pages, pins the given indexes, and waits for every title to load.
function newWindow(control, urls, pinned = []) {
  return inExtension(
    control,
    async ({ api }, { urls, pinned }) => {
      const { id } = await api.windows.create({ url: urls });
      for (;;) {
        const tabs = await api.tabs.query({ windowId: id });
        // A new tab can report about:blank as "complete" before it starts loading, so wait for
        // each tab to reach its own URL.
        const loaded = tabs.length === urls.length && tabs.every((t, i) => t.url === urls[i] && t.status === 'complete' && t.title && !t.title.startsWith('http'));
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

// Firefox shows a just-created tab as about:blank until it starts loading, so this waits until
// no tab in the window is still blank.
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
        lists: await store.getLists(),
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
const listsOf = (control) => inExtension(control, ({ store }) => store.getLists());
const shown = (page) => page.$$eval('.list', (els) => els.map((el) => [...el.querySelectorAll('.open')].map((a) => a.textContent)));
const until = async (check, what = check.toString()) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
};

test('saving a window stores its unpinned tabs in order, closes them and switches to a pinned TabStore tab', async (t) => {
  const { control, site } = await setup(t);
  const win = await newWindow(control, [site.url('pinned'), site.url('a'), site.url('b')], [0]);
  await save(control, win);

  const { lists, tabs } = await windowState(control, win);
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].tabs.map((x) => [x.url, x.title]), [[site.url('a'), 'a'], [site.url('b'), 'b']]);
  assert.deepEqual(
    tabs.map((x) => [x.page ? 'tabstore' : x.url, x.pinned, x.active]),
    [['tabstore', true, true], [site.url('pinned'), true, false]],
    'the pinned tab stays, the TabStore tab is pinned first and active',
  );
});

test('saving again reuses the window\'s TabStore tab, and saving nothing adds no list', async (t) => {
  const { control, site } = await setup(t);
  const win = await newWindow(control, [site.url('a')]);
  await save(control, win);
  await save(control, win);
  const { lists, tabs } = await windowState(control, win);
  assert.equal(lists.length, 1);
  assert.equal(tabs.filter((x) => x.page).length, 1);
});

test('"Open TabStore" opens a pinned TabStore tab in a window without saving anything', async (t) => {
  const { control, site } = await setup(t);
  const win = await newWindow(control, [site.url('a')]);
  await inExtension(control, ({ actions }, id) => actions.openPage(id), win);
  const { lists, tabs } = await windowState(control, win);
  assert.equal(lists.length, 0);
  assert.deepEqual(tabs.map((x) => [x.page, x.pinned, x.active]), [[true, true, true], [false, false, false]]);
});

test('"Save tabs from all windows" saves every window into one list', async (t) => {
  const { control, site } = await setup(t);
  const one = await newWindow(control, [site.url('a')]);
  const two = await newWindow(control, [site.url('b'), site.url('c')]);
  await inExtension(control, ({ actions }, id) => actions.saveAllWindows(id), two);
  const [list] = await listsOf(control);
  const urls = list.tabs.map((x) => x.url);
  for (const name of ['a', 'b', 'c']) assert.ok(urls.includes(site.url(name)), name);
  assert.equal((await windowState(control, two)).tabs.filter((x) => !x.page).length, 0);
  assert.equal((await inExtension(control, ({ api }) => api.windows.getAll())).some((w) => w.id === one), false, 'an emptied window closes');
});

test('restore all opens the tabs in the TabStore window and removes the list', async (t) => {
  const { control, site } = await setup(t);
  await save(control, await newWindow(control, [site.url('a'), site.url('b')]));
  await focus(control);
  await control.waitForSelector('.list .restore');
  await control.click('.list .restore');
  await until(async () => (await listsOf(control)).length === 0);
  // Firefox reports a new tab as about:blank until it starts loading, so wait for the URLs.
  await until(async () => {
    const urls = (await windowState(control, await controlWindow(control))).tabs.map((x) => x.url);
    return urls.includes(site.url('a')) && urls.includes(site.url('b'));
  });
});

test('a URL the browser refuses to open stays in the list, and the rest still restore', async (t) => {
  const { control, site } = await setup(t);
  await control.click('#settings summary');
  await control.type('#import-text', `${site.url('a')} | a\njavascript:void(0) | Refused\n${site.url('b')} | b\n`);
  await control.click('#import');
  await control.waitForSelector('.list .restore');
  await control.click('.list .restore');
  await until(async () => (await listsOf(control))[0]?.tabs.length === 1);
  assert.deepEqual((await listsOf(control))[0].tabs.map((x) => x.title), ['Refused']);
  await until(async () => {
    const urls = (await windowState(control, await controlWindow(control))).tabs.map((x) => x.url);
    return urls.includes(site.url('a')) && urls.includes(site.url('b'));
  }, 'the tabs around the refused one to open');
});

test('with "Keep lists after restoring" on, restoring keeps the list and its tabs', async (t) => {
  const { control, site } = await setup(t);
  await save(control, await newWindow(control, [site.url('a'), site.url('b')]));
  await control.waitForSelector('.list .restore');
  await control.click('#settings summary');
  await control.click('#keep-after-restore');
  await until(async () => (await inExtension(control, ({ store }) => store.getSettings())).keepAfterRestore);
  const tabCount = async () => (await windowState(control, await controlWindow(control))).tabs.length;
  const before = await tabCount();
  await control.click('.list .restore');
  await control.click('.list .open');
  await until(async () => (await tabCount()) === before + 3);
  assert.equal((await listsOf(control))[0].tabs.length, 2);
});

test('the list page opens, deletes, renames and de-duplicates, and every open TabStore tab updates', async (t) => {
  const { browser, pageUrl, control, site } = await setup(t);
  await save(control, await newWindow(control, [site.url('a'), site.url('b'), site.url('a'), site.url('c')]));
  const other = await openTabStore(browser, pageUrl);
  await focus(control);
  await control.waitForSelector('.list');
  assert.deepEqual(await shown(control), [['a', 'b', 'a', 'c']]);

  await control.click('.list .dedupe');
  await until(async () => (await shown(other)).flat().length === 3);

  await control.click('.list li:nth-child(1) .open');
  await until(async () => (await shown(other)).flat().join() === 'b,c');
  assert.ok((await windowState(control, await controlWindow(control))).tabs.some((x) => x.url === site.url('a')), 'the tab opened');

  await control.click('.list li:nth-child(1) .remove');
  await until(async () => (await shown(other)).flat().join() === 'c');

  await control.click('.list .name');
  await control.keyboard.type('Reading');
  await control.keyboard.press('Enter');
  await until(async () => (await listsOf(control))[0].name === 'Reading');
  assert.equal(await other.$eval('.list .name', (el) => el.value), 'Reading');

  await control.click('.list .delete');
  assert.equal(await control.$eval('.list .delete', (el) => el.textContent), 'Confirm delete');
  assert.equal((await listsOf(control)).length, 1, 'the first click only asks for confirmation');
  await control.click('.list .delete');
  await until(async () => (await listsOf(control)).length === 0);
  await until(() => other.$eval('#empty', (el) => !el.hidden));
});

test('search filters tabs by title or URL and hides lists with no match', async (t) => {
  const { control, site } = await setup(t);
  await save(control, await newWindow(control, [site.url('apple'), site.url('banana')]));
  await save(control, await newWindow(control, [site.url('cherry')]));
  await control.waitForSelector('.list');
  await control.type('#search', 'an');
  assert.deepEqual(await shown(control), [['banana']]);
  await control.$eval('#search', (el) => (el.value = ''));
  await control.type('#search', '127.0.0.1');
  assert.equal((await shown(control)).length, 2);
});

test('"Remove duplicates in all lists" keeps the copy in the oldest list and drops emptied lists', async (t) => {
  const { control, site } = await setup(t);
  await save(control, await newWindow(control, [site.url('a'), site.url('b')]));
  await save(control, await newWindow(control, [site.url('a')]));
  await save(control, await newWindow(control, [site.url('b'), site.url('c')]));
  await control.waitForSelector('.list');
  await control.click('#dedupe-all');
  await until(async () => (await listsOf(control)).length === 2);
  assert.deepEqual(await shown(control), [['c'], ['a', 'b']]);
});

test('import from text adds lists, and export as text downloads the same format', async (t) => {
  const { control } = await setup(t);
  await control.click('#settings summary');
  await control.type('#import-text', 'https://a.test/ | A\nhttps://b.test/ | B\n\nhttps://c.test/ | C\n');
  await control.click('#import');
  // Polled from here: waitForFunction uses Function(), which the extension's CSP blocks in Firefox.
  await until(async () => (await control.$eval('#import-result', (el) => el.textContent)) === 'Imported 3 tabs in 2 lists.');
  assert.deepEqual(await shown(control), [['C'], ['A', 'B']]);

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

test('clicking the toolbar button saves the window', { skip: kind !== 'chrome' && 'only Chromium can press the toolbar button from a test' }, async (t) => {
  const { browser, id, control, site } = await setup(t);
  const page = await browser.newPage();
  await page.goto(site.url('clicked'));
  await page.triggerExtensionAction((await browser.extensions()).get(id));
  await until(async () => (await listsOf(control)).length === 1);
  assert.ok((await listsOf(control))[0].tabs.some((x) => x.url === site.url('clicked')));
});

test('saving part of a window takes the tabs relative to the given tab', async (t) => {
  const { control, site } = await setup(t);
  const win = await newWindow(control, ['a', 'b', 'c', 'd'].map(site.url));
  const tabOf = (name) =>
    inExtension(control, async ({ api }, { win, url }) => (await api.tabs.query({ windowId: win })).find((x) => x.url === url), { win, url: site.url(name) });
  const saveScope = async (scope, name) => inExtension(control, ({ actions }, { scope, tab }) => actions.saveTabs(scope, tab), { scope, tab: await tabOf(name) });

  await saveScope('right', 'b');
  assert.deepEqual((await listsOf(control)).map((l) => l.tabs.map((x) => x.title)), [['c', 'd']]);
  await saveScope('this', 'a');
  assert.deepEqual((await listsOf(control))[0].tabs.map((x) => x.title), ['a']);
  const open = (await windowState(control, win)).tabs.filter((x) => !x.page).map((x) => x.url);
  assert.deepEqual(open, [site.url('b')]);
});

test('tabs from a site that is never saved stay open, and the site can be removed in settings', async (t) => {
  const { control, site } = await setup(t);
  const win = await newWindow(control, [site.url('a')]);
  await inExtension(control, ({ actions }, url) => actions.excludeSiteOf(url), site.url('a'));
  await save(control, win);
  assert.equal((await listsOf(control)).length, 0);
  assert.ok((await windowState(control, win)).tabs.some((x) => x.url === site.url('a')), 'the tab stayed open');

  await focus(control);
  await control.click('#settings summary');
  await control.waitForSelector('#excluded-sites .remove');
  assert.equal(await control.$eval('#excluded-sites li', (el) => el.firstChild.textContent), '127.0.0.1');
  await control.click('#excluded-sites .remove');
  await until(async () => (await inExtension(control, ({ store }) => store.getSettings())).excludedSites.length === 0);
  await until(() => control.$eval('#no-excluded-sites', (el) => !el.hidden));
  await save(control, win);
  assert.equal((await listsOf(control)).length, 1);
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
