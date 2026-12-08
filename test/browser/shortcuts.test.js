// Browser tests for keyboard commands, "/" search focus on the TabStore page,
// and the keyboard shortcuts hint on the options page.
import { availableParallelism } from 'node:os';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS } from '../../src/lib/shortcuts.js';
import { inExtension, kind, launch, openTabStore, startSite, until } from './harness.js';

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

function newWindow(control, urls) {
  return inExtension(
    control,
    async ({ api }, urls) => {
      const { id } = await api.windows.create({ url: urls });
      for (;;) {
        const tabs = await api.tabs.query({ windowId: id });
        const loaded = tabs.length === urls.length && tabs.every((t, i) => t.url === urls[i] && t.status === 'complete' && t.title && !t.title.startsWith('http'));
        if (loaded) return id;
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    urls,
  );
}

const seed = (page, text) =>
  inExtension(page, async ({ store }, text) => store.putCollections((await import('/lib/collections.js')).importText(text)), text);

const focus = (page) => inExtension(page, async ({ api }) => api.tabs.update((await api.tabs.getCurrent()).id, { active: true }));

describe('Keyboard shortcuts', { concurrency: Math.min(4, availableParallelism()) }, () => {
  test('browser registers every command declared in the manifest', async (t) => {
    const { control } = await setup(t);
    const registered = await inExtension(control, ({ api }) => api.commands.getAll());
    // Chromium also adds an implicit _execute_action entry for extensions with an action.
    const names = registered.map((c) => c.name).filter((name) => name !== '_execute_action').sort();
    assert.deepEqual(names, Object.keys(COMMANDS).sort());
  });

  test('runCommand dispatches open, save-window, scoped saves and save-all', async (t) => {
    const { control, site } = await setup(t);

    // open: opens a pinned TabStore tab without saving tabs.
    const openWin = await newWindow(control, [site.url('open-a')]);
    const openTab = await inExtension(control, async ({ api }, win) => (await api.tabs.query({ windowId: win }))[0], openWin);
    await inExtension(control, ({ actions }, tab) => actions.runCommand('open', tab), openTab);
    await until(
      () =>
        inExtension(
          control,
          async ({ api, actions }, win) =>
            (await api.tabs.query({ windowId: win })).some((x) => x.url.startsWith(actions.pageUrl()) && x.pinned),
          openWin,
        ),
      'pinned TabStore tab to open',
    );
    assert.equal((await inExtension(control, ({ store }) => store.getCollections())).length, 0);

    // save-right: saves only tabs to the right of the active tab.
    const scopeWin = await newWindow(control, [site.url('left'), site.url('mid'), site.url('right')]);
    const midTab = await inExtension(control, async ({ api }, win) => (await api.tabs.query({ windowId: win }))[1], scopeWin);
    await inExtension(control, ({ actions }, tab) => actions.runCommand('save-right', tab), midTab);
    const afterRight = await inExtension(control, ({ store }) => store.getCollections());
    assert.deepEqual(
      afterRight[0].tabs.map((x) => x.title),
      ['right'],
    );

    // save-this: saves only the active tab.
    const currentMid = await inExtension(
      control,
      async ({ api }, { win, url }) => (await api.tabs.query({ windowId: win })).find((x) => x.url === url),
      { win: scopeWin, url: site.url('mid') },
    );
    await inExtension(control, ({ actions }, tab) => actions.runCommand('save-this', tab), currentMid);
    const afterThis = await inExtension(control, ({ store }) => store.getCollections());
    assert.deepEqual(
      afterThis.map((c) => c.tabs.map((x) => x.title)),
      [['mid'], ['right']],
    );

    // save-window: saves remaining unpinned tabs in the window.
    const leftTab = await inExtension(
      control,
      async ({ api }, { win, url }) => (await api.tabs.query({ windowId: win })).find((x) => x.url === url),
      { win: scopeWin, url: site.url('left') },
    );
    await inExtension(control, ({ actions }, tab) => actions.runCommand('save-window', tab), leftTab);
    const afterWindow = await inExtension(control, ({ store }) => store.getCollections());
    assert.deepEqual(
      afterWindow.map((c) => c.tabs.map((x) => x.title)),
      [['left'], ['mid'], ['right']],
    );

    // save-all: saves tabs from all normal windows, one collection per window (including openWin's 'open-a').
    const extraWin = await newWindow(control, [site.url('extra')]);
    const extraTab = await inExtension(control, async ({ api }, win) => (await api.tabs.query({ windowId: win }))[0], extraWin);
    await inExtension(control, ({ actions }, tab) => actions.runCommand('save-all', tab), extraTab);
    const afterAll = await inExtension(control, ({ store }) => store.getCollections());
    assert.equal(afterAll.length, 5);
    assert.deepEqual(
      afterAll.slice(0, 2).map((c) => c.tabs.map((x) => x.title)).sort(),
      [['extra'], ['open-a']],
    );
  });

  test('pressing "/" focuses search without typing "/", unless focus is in an editable element', async (t) => {
    const { control, site } = await setup(t);
    await seed(control, `${site.url('alpha')} | Alpha\n${site.url('beta')} | Beta\n`);
    await focus(control);
    await control.waitForSelector('.collection');

    // From the page body, "/" focuses #search and does not insert "/".
    await control.evaluate(() => document.activeElement?.blur());
    await control.keyboard.press('/');
    const fromBody = await control.evaluate(() => ({ id: document.activeElement?.id, value: document.querySelector('#search').value }));
    assert.deepEqual(fromBody, { id: 'search', value: '' });

    // From a sidebar tree item, "/" focuses #search without typing "/".
    await control.focus('#tree [role="treeitem"]');
    await control.keyboard.press('/');
    const fromTree = await control.evaluate(() => ({ id: document.activeElement?.id, value: document.querySelector('#search').value }));
    assert.deepEqual(fromTree, { id: 'search', value: '' });

    // Inside an <input> (collection name), "/" types into the input and keeps focus there.
    await control.focus('.collection .name');
    await control.keyboard.press('/');
    const fromInput = await control.evaluate(() => ({
      isName: document.activeElement?.classList.contains('name'),
      value: document.querySelector('.collection .name').value,
      searchValue: document.querySelector('#search').value,
    }));
    assert.deepEqual(fromInput, { isName: true, value: '/', searchValue: '' });

    // Inside a <select>, "/" does not steal focus to #search.
    await control.click('#tree [aria-selected="true"] > .node .node-menu');
    await control.waitForSelector('#item-menu:popover-open');
    await control.click('#item-menu [data-action="move"]');
    await control.waitForSelector('#move-dialog[open]');
    await control.focus('#move-target');
    await control.keyboard.press('/');
    assert.equal(await control.evaluate(() => document.activeElement?.id), 'move-target');
    await control.keyboard.press('Escape');

    // Inside a contenteditable element, "/" does not steal focus to #search.
    await control.evaluate(() => {
      const div = document.createElement('div');
      div.id = 'editable-test';
      div.contentEditable = 'true';
      document.body.append(div);
      div.focus();
    });
    await control.keyboard.press('/');
    assert.equal(await control.evaluate(() => document.activeElement?.id), 'editable-test');
  });

  test('options page displays the browser-appropriate keyboard shortcuts hint', async (t) => {
    const { browser, optionsUrl } = await setup(t);
    const page = await openTabStore(browser, optionsUrl);
    const hint = await page.$eval('#shortcuts-hint', (el) => el.textContent);
    if (kind === 'firefox') {
      assert.match(hint, /about:addons/);
      assert.match(hint, /Manage Extension Shortcuts/);
    } else {
      assert.match(hint, /chrome:\/\/extensions\/shortcuts/);
    }
  });
});
