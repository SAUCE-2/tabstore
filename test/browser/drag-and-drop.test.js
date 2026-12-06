// Drag and drop, keyboard reordering, the Move-to menu and the Open tabs panel in a real browser.
// Each test starts its own browser, so no state leaks between tests.
import { test } from 'node:test';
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

const seed = (page, text) =>
  inExtension(page, async ({ store }, text) => store.putCollections((await import('/lib/collections.js')).importText(text)), text);

const collectionsOf = (page) => inExtension(page, ({ store }) => store.getCollections());
const titles = (collections) => collections.map((c) => c.tabs.map((x) => x.title));
const treeLabels = (page) => page.$$eval('#tree .node .label', (els) => els.map((el) => el.textContent));
const shownTabs = (page) => page.$$eval('.collection .tabs .open', (els) => els.map((el) => el.textContent));
const openTabLabels = (page) => page.$$eval('#open-tabs .open', (els) => els.map((el) => el.textContent));

const until = async (check, what = check.toString()) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
};

// Opens a tab in the same window as `page` and waits until its title has loaded.
function openPageTab(page, url, { pinned = false } = {}) {
  return inExtension(
    page,
    async ({ api }, { url, pinned }) => {
      const { id: windowId } = await api.windows.getCurrent();
      const tab = await api.tabs.create({ windowId, url, active: false, pinned });
      for (;;) {
        const current = await api.tabs.get(tab.id);
        if (current.url === url && current.status === 'complete' && current.title && !current.title.startsWith('http')) {
          return current.id;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    { url, pinned },
  );
}

// Dispatches a native HTML drag-and-drop sequence from `fromSelector` to `toSelector`.
// `where` chooses the vertical spot inside `toSelector`: 'top', 'middle', or 'bottom'.
async function dragAndDrop(page, fromSelector, toSelector, where = 'middle') {
  return page.evaluate(
    (fromSelector, toSelector, where) => {
      const from = document.querySelector(fromSelector);
      const to = document.querySelector(toSelector);
      if (!from) throw new Error(`drag source not found: ${fromSelector}`);
      if (!to) throw new Error(`drop target not found: ${toSelector}`);
      const box = to.getBoundingClientRect();
      const clientX = box.left + box.width / 2;
      const clientY = where === 'top' ? box.top + 2 : where === 'bottom' ? box.bottom - 2 : box.top + box.height / 2;
      const dataTransfer = new DataTransfer();
      const fire = (el, type) =>
        el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX, clientY }));
      fire(from, 'dragstart');
      const dragging = document.body.dataset.dragging ?? null;
      fire(to, 'dragover');
      const dropPlace = to.dataset.dropPlace ?? to.closest('[data-drop]')?.dataset.dropPlace ?? null;
      fire(to, 'drop');
      fire(from, 'dragend');
      return { dragging, dropPlace, text: dataTransfer.getData('text/plain') };
    },
    fromSelector,
    toSelector,
    where,
  );
}

test('dragging tabs reorders them within a collection and moves them between collections', async (t) => {
  const { control } = await setup(t);
  await seed(
    control,
    'https://a.test/ | A\nhttps://b.test/ | B\nhttps://c.test/ | C\n\nhttps://d.test/ | D\n',
  );
  await control.waitForSelector('#tree .node:nth-child(1)');
  // Select the older collection (A, B, C), which is second in the sidebar.
  await control.click('#tree li:nth-child(2) .node');
  await until(async () => (await shownTabs(control)).join(',') === 'A,B,C', 'A,B,C shown');

  // Drag C onto the top half of A -> C, A, B.
  const firstDrag = await dragAndDrop(control, '.tabs li:nth-child(3)', '.tabs li:nth-child(1)', 'top');
  assert.equal(firstDrag.dragging, 'tab');
  assert.equal(firstDrag.dropPlace, 'before');
  await until(async () => (await shownTabs(control)).join(',') === 'C,A,B', 'C,A,B after reorder');

  // Drag C onto the bottom half of B -> A, B, C.
  const secondDrag = await dragAndDrop(control, '.tabs li:nth-child(1)', '.tabs li:nth-child(3)', 'bottom');
  assert.equal(secondDrag.dropPlace, 'after');
  await until(async () => (await shownTabs(control)).join(',') === 'A,B,C', 'A,B,C after second reorder');

  // Drag A onto the other collection in the sidebar (D).
  const moveDrag = await dragAndDrop(control, '.tabs li:nth-child(1)', '#tree li:nth-child(1) .node');
  assert.equal(moveDrag.dropPlace, 'into');
  await until(async () => (await shownTabs(control)).join(',') === 'B,C', 'A moved out');
  assert.deepEqual(titles(await collectionsOf(control)), [['D', 'A'], ['B', 'C']]);

  // Drag B onto empty space in #collections-zone -> creates a new collection.
  await dragAndDrop(control, '.tabs li:nth-child(1)', '#collections-zone', 'bottom');
  await until(async () => (await collectionsOf(control)).length === 3, 'new collection created');
  assert.deepEqual(titles(await collectionsOf(control)), [['B'], ['D', 'A'], ['C']]);

  // Drag the last remaining tab C onto collection B -> emptied collection is deleted.
  await dragAndDrop(control, '.tabs li:nth-child(1)', '#tree li:nth-child(1) .node');
  await until(async () => (await collectionsOf(control)).length === 2, 'emptied collection deleted');
  assert.deepEqual(titles(await collectionsOf(control)), [['B', 'C'], ['D', 'A']]);
});

test('dragging collections in the sidebar reorders them and the order survives reload', async (t) => {
  const { control, browser, pageUrl } = await setup(t);
  await seed(
    control,
    'https://a.test/ | A\n\nhttps://b.test/ | B\n\nhttps://c.test/ | C\n',
  );
  // Give each collection a distinct name so the sidebar labels are unambiguous.
  await inExtension(control, async ({ store }) => {
    const all = await store.getCollections();
    const names = ['Third', 'Second', 'First'];
    await store.putCollections(all.map((c, i) => ({ ...c, name: names[i] })));
  });
  await until(async () => (await treeLabels(control)).join(',') === 'Third,Second,First', 'initial sidebar order');

  // Drag First onto the top half of Third -> First, Third, Second.
  const drag = await dragAndDrop(control, '#tree li:nth-child(3) .node', '#tree li:nth-child(1) .node', 'top');
  assert.equal(drag.dragging, 'collection');
  assert.equal(drag.dropPlace, 'before');
  await until(async () => (await treeLabels(control)).join(',') === 'First,Third,Second', 'reordered sidebar');

  // Reopen the page to confirm the stored order persists.
  const reopened = await openTabStore(browser, pageUrl);
  assert.deepEqual(await treeLabels(reopened), ['First', 'Third', 'Second']);
  await reopened.close();
});

test('open tabs panel lists saveable open tabs and dragging them saves into a collection or a new one', async (t) => {
  const { control, site } = await setup(t);
  // With no other open tabs, the panel hides once the starting blank tab's removal is processed.
  await until(() => control.$eval('#open-tabs-panel', (el) => el.hidden), 'open tabs panel hidden');

  // Open two normal tabs and one pinned tab in this window.
  await openPageTab(control, site.url('pinned'), { pinned: true });
  await openPageTab(control, site.url('alpha'));
  await openPageTab(control, site.url('beta'));

  await until(async () => (await openTabLabels(control)).join(',') === 'alpha,beta', 'open tabs listed without pinned');
  assert.equal(await control.$eval('#open-tabs-panel', (el) => el.hidden), false);

  // Drag alpha onto #empty (empty space when there are no collections) -> makes a new collection and closes the tab.
  const toEmpty = await dragAndDrop(control, '#open-tabs li:nth-child(1)', '#empty');
  assert.equal(toEmpty.dragging, 'open-tab');
  assert.equal(toEmpty.dropPlace, 'into');
  await until(async () => (await collectionsOf(control)).length === 1, 'collection created from open tab');
  await until(async () => (await openTabLabels(control)).join(',') === 'beta', 'alpha closed and removed from open tabs');
  assert.deepEqual(titles(await collectionsOf(control)), [['alpha']]);

  // Drag beta onto the top half of alpha in the main pane -> inserts before alpha and closes beta.
  await dragAndDrop(control, '#open-tabs li:nth-child(1)', '.tabs li:nth-child(1)', 'top');
  await until(async () => (await shownTabs(control)).join(',') === 'beta,alpha', 'beta inserted before alpha');
  await until(async () => (await openTabLabels(control)).length === 0, 'open tabs now empty');
  assert.equal(await control.$eval('#open-tabs-panel', (el) => el.hidden), true);
});

test('keyboard shortcuts reorder tabs and collections and Move to moves saved and open tabs', async (t) => {
  const { control, site } = await setup(t);
  await seed(
    control,
    'https://a.test/ | A\nhttps://b.test/ | B\n\nhttps://c.test/ | C\n',
  );
  await inExtension(control, async ({ store }) => {
    const all = await store.getCollections();
    await store.putCollections([
      { ...all[0], name: 'Top' },
      { ...all[1], name: 'Bottom' },
    ]);
  });
  await until(async () => (await treeLabels(control)).join(',') === 'Top,Bottom', 'initial collections');

  // Reorder collections with Alt+ArrowDown on the first treeitem, preserving focus.
  await control.focus('#tree > li:nth-child(1)');
  await control.keyboard.down('Alt');
  await control.keyboard.press('ArrowDown');
  await control.keyboard.up('Alt');
  await until(async () => (await treeLabels(control)).join(',') === 'Bottom,Top', 'collection moved down');
  assert.equal(await control.evaluate(() => document.activeElement?.querySelector('.label')?.textContent), 'Top');

  // Select Bottom (A, B) and reorder tabs with Alt+ArrowUp on B.
  await control.click('#tree li:nth-child(1) .node');
  await until(async () => (await shownTabs(control)).join(',') === 'A,B', 'A,B shown');
  await control.focus('.tabs li:nth-child(2) .open');
  await control.keyboard.down('Alt');
  await control.keyboard.press('ArrowUp');
  await control.keyboard.up('Alt');
  await until(async () => (await shownTabs(control)).join(',') === 'B,A', 'tab moved up');
  assert.equal(await control.evaluate(() => document.activeElement?.textContent), 'B');

  // Use the Move-to menu to move B into Top.
  await control.click('.tabs li:nth-child(1) .move');
  await control.waitForSelector('#move-item-menu:popover-open');
  await control.click('#move-item-menu button:nth-child(1)');
  await until(async () => (await shownTabs(control)).join(',') === 'A', 'B moved to Top');
  assert.deepEqual(titles(await collectionsOf(control)), [['A'], ['C', 'B']]);

  // Use the Move-to menu on an open tab to save it into a new collection.
  await openPageTab(control, site.url('gamma'));
  await until(async () => (await openTabLabels(control)).join(',') === 'gamma', 'gamma listed');
  await control.click('#open-tabs li:nth-child(1) .move');
  await control.waitForSelector('#move-item-menu:popover-open');
  await control.click('#move-item-menu button[data-to=""]');
  await until(async () => (await collectionsOf(control)).length === 3, 'gamma saved to new collection');
  await until(async () => (await openTabLabels(control)).length === 0, 'gamma closed');
  assert.deepEqual(titles(await collectionsOf(control)), [['gamma'], ['A'], ['C', 'B']]);
});
