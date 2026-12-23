// Drag and drop, drops from outside the page, keyboard reordering and the Move-to menu in a real browser.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserPool, inExtension, kind, openTabStore, startSite, until } from './harness.js';

const pool = createBrowserPool(1);
after(() => pool.close());

async function setup(t) {
  const env = await pool.acquire(t);
  const site = await startSite();
  t.after(() => site.close());
  return { ...env, site };
}

const seed = (page, text) =>
  inExtension(page, async ({ store }, text) => store.putCollections((await import('/lib/collections.js')).importText(text)), text);

const collectionsOf = (page) => inExtension(page, ({ store }) => store.getCollections());
const titles = (collections) => collections.map((c) => c.tabs.map((x) => x.title));
const treeLabels = (page) => page.$$eval('#tree .node .label', (els) => els.map((el) => el.textContent));
const shownTabs = (page) => page.$$eval('.collection .tabs .open', (els) => els.map((el) => el.textContent));
const openUrls = (page) => inExtension(page, async ({ api }) => (await api.tabs.query({ currentWindow: true })).map((t) => t.url));

// Opens a tab in the same window as `page` and waits until its title has loaded.
function openPageTab(page, url) {
  return inExtension(
    page,
    async ({ api }, url) => {
      const { id: windowId } = await api.windows.getCurrent();
      const tab = await api.tabs.create({ windowId, url, active: false });
      for (;;) {
        const current = await api.tabs.get(tab.id);
        if (current.url === url && current.status === 'complete' && current.title && !current.title.startsWith('http')) {
          return current.id;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    url,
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

// Dispatches dragover and drop on `toSelector` as a drag from outside the page would, carrying
// `data` ({ type: value }). Returns the drop place shown and the drop effect accepted.
async function dropFromOutside(page, toSelector, data, where = 'middle') {
  return page.evaluate(
    (toSelector, data, where) => {
      const to = document.querySelector(toSelector);
      if (!to) throw new Error(`drop target not found: ${toSelector}`);
      const box = to.getBoundingClientRect();
      const clientX = box.left + box.width / 2;
      const clientY = where === 'top' ? box.top + 2 : box.top + box.height / 2;
      const dataTransfer = new DataTransfer();
      for (const [type, value] of Object.entries(data)) dataTransfer.setData(type, value);
      const fire = (type) => to.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX, clientY }));
      fire('dragover');
      const dragging = document.body.dataset.dragging ?? null;
      const dropPlace = to.dataset.dropPlace ?? to.closest('[data-drop]')?.dataset.dropPlace ?? null;
      const accepted = !fire('drop');
      return { dragging, dropPlace, accepted };
    },
    toSelector,
    data,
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

test('dropping a nested folder or collection on the sidebar heading or empty space moves it to the top level', async (t) => {
  const { control } = await setup(t);
  await inExtension(control, async ({ store }) => {
    await store.putFolders([
      { id: 'outer', name: 'Outer', parentId: null, createdAt: 1, updatedAt: 1 },
      { id: 'inner', name: 'Inner', parentId: 'outer', createdAt: 1, updatedAt: 1 },
    ]);
    const [collection] = (await import('/lib/collections.js')).importText('https://a.test/ | A\n');
    await store.putCollections([{ ...collection, name: 'Nested', folderId: 'outer' }]);
  });
  await until(async () => (await treeLabels(control))[0] === 'Outer', 'the folder in the sidebar');
  // Outer may already be open, as when the page selects the collection inside it.
  if ((await control.$eval('#tree [data-id="outer"]', (li) => li.getAttribute('aria-expanded'))) === 'false') await control.click('#tree .chevron');
  await until(async () => (await treeLabels(control)).join(',') === 'Outer,Inner,Nested', 'the open folder');
  const node = (name) => `#tree [data-id="${name}"] > .node`;

  const folderDrag = await dragAndDrop(control, node('inner'), '.sidebar-head');
  assert.deepEqual([folderDrag.dragging, folderDrag.dropPlace], ['folder', 'into']);
  await until(async () => (await inExtension(control, ({ store }) => store.getTree())).folders.find((f) => f.id === 'inner').parentId === null);
  await until(async () => (await treeLabels(control)).join(',') === 'Inner,Outer,Nested', 'Inner at the top level');

  const collectionId = (await collectionsOf(control))[0].id;
  const collectionDrag = await dragAndDrop(control, node(collectionId), '#collections-zone', 'bottom');
  assert.deepEqual([collectionDrag.dragging, collectionDrag.dropPlace], ['collection', 'into']);
  await until(async () => (await collectionsOf(control))[0].folderId === null);
  await until(async () => (await control.$(`#tree > [data-id="${collectionId}"]`)) !== null, 'Nested at the top level of the sidebar');

  const topLevelDrag = await dragAndDrop(control, node('inner'), '.sidebar-head');
  assert.equal(topLevelDrag.dropPlace, null, 'something already at the top level has nowhere to go');
});

test('dropping a blank page from outside saves nothing and says why', async (t) => {
  const { control } = await setup(t);
  await dropFromOutside(control, '#empty', { 'text/uri-list': 'about:blank' });
  await until(async () => /^Nothing saved: .*\bblank pages\b/.test(await control.$eval('#status', (el) => el.textContent)), 'the message to name blank pages');
  assert.deepEqual(await collectionsOf(control), []);
});

test('dropping a link from outside saves it into a new collection or before a saved tab, and closes nothing', async (t) => {
  const { control, site } = await setup(t);
  await openPageTab(control, site.url('alpha'));

  const drop = await dropFromOutside(control, '#empty', { 'text/x-moz-url': `${site.url('alpha')}\nAlpha link` });
  assert.deepEqual(drop, { dragging: 'outside', dropPlace: 'into', accepted: true });
  await until(async () => (await collectionsOf(control)).length === 1, 'collection created from the link');
  assert.deepEqual(titles(await collectionsOf(control)), [['Alpha link']]);
  assert.ok((await openUrls(control)).includes(site.url('alpha')), 'the open tab with that URL stays open');

  await dropFromOutside(control, '.tabs li:nth-child(1)', { 'text/uri-list': site.url('beta') }, 'top');
  await until(async () => (await shownTabs(control)).join(',') === `${site.url('beta')},Alpha link`, 'link inserted before the saved tab');
  assert.equal(await control.evaluate(() => document.body.dataset.dragging ?? null), null);
});

// A real drag, unlike a constructed DataTransfer, carries the effects its source allows.
test('a trusted link drop whose source allows only linking is saved', { skip: kind === 'firefox' && 'trusted drags go through the Chrome DevTools Protocol' }, async (t) => {
  const { control } = await setup(t);
  await control.bringToFront();
  const { x, y } = await control.$eval('#collections', (el) => {
    const box = el.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  const cdp = await control.createCDPSession();
  const data = { items: [{ mimeType: 'text/uri-list', data: 'https://link.test/' }], dragOperationsMask: 2 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x, y, data });
  await until(async () => (await collectionsOf(control)).length === 1, 'link saved');
  assert.deepEqual(titles(await collectionsOf(control)), [['https://link.test/']]);
});

test('keyboard shortcuts reorder tabs and collections and Move to moves saved tabs', async (t) => {
  const { control } = await setup(t);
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

});
