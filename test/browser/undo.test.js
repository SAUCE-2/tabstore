// Undo toast for destructive actions on the TabStore page: single-tab delete (including the last
// tab in a collection), multi-select delete, collection delete, folder delete, single-collection
// dedupe and dedupe-all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inExtension, kind, launch, openTabStore, until } from './harness.js';

async function setup(t) {
  const env = await launch();
  t.after(() => env.browser.close());
  const page = await openTabStore(env.browser, env.pageUrl);
  for (const other of await env.browser.pages()) if (other !== page) await other.close();
  return { ...env, page };
}

const seed = (page, text, { name = '', folderId = null, updatedAt = 100 } = {}) =>
  inExtension(
    page,
    async ({ store }, { text, name, folderId, updatedAt }) => {
      const imported = (await import('/lib/collections.js')).importText(text, { now: updatedAt });
      const prepared = imported.map((c, i) => ({
        ...c,
        name: Array.isArray(name) ? (name[i] ?? '') : name,
        folderId: Array.isArray(folderId) ? (folderId[i] ?? null) : folderId,
        updatedAt,
      }));
      await store.putCollections(prepared);
      return prepared;
    },
    { text, name, folderId, updatedAt },
  );

const seedFolders = (page, folders) =>
  inExtension(
    page,
    ({ store }, folders) => store.putFolders(folders.map(([id, name, parentId = null]) => ({ id, name, parentId, createdAt: 100, updatedAt: 100 }))),
    folders,
  );

const focus = (page) => inExtension(page, async ({ api }) => api.tabs.update((await api.tabs.getCurrent()).id, { active: true }));
const stored = (page) => inExtension(page, ({ store }) => store.getTree());
const shown = (page) => page.$$eval('.collection', (els) => els.map((el) => [...el.querySelectorAll('.open')].map((a) => a.textContent)));
const statusText = (page) => page.$eval('#status .status-text', (el) => el.textContent).catch(() => '');
const waitForStatus = (page, expected) => until(async () => (await statusText(page)) === expected, `status "${expected}"`);
const hasUndo = (page) => page.$eval('#status .status-undo', (el) => el.textContent === 'Undo').catch(() => false);
const statusEmpty = (page) => page.$eval('#status', (el) => el.childNodes.length === 0);

async function menu(page, action) {
  await page.click('#tree [aria-selected="true"] > .node .node-menu');
  await page.waitForSelector('#item-menu:popover-open');
  await page.click(`#item-menu [data-action="${action}"]`);
}

async function clickTreeItem(page, name) {
  const item = await page.evaluateHandle(
    (name) => [...document.querySelectorAll('#tree [role="treeitem"]')].find((li) => li.querySelector(':scope > .node .label').textContent === name),
    name,
  );
  await (await item.$(':scope > .node .label')).click();
}

test('undo restores a single deleted tab in order, including when it was the last tab in a collection', async (t) => {
  const { page } = await setup(t);
  const [col] = await seed(page, 'https://a.test/ | A\nhttps://b.test/ | B\n', { name: 'Reading', updatedAt: 100 });
  await page.waitForSelector('.collection');

  // Delete the first tab and undo.
  await page.click('.collection li:nth-child(1) .remove');
  await until(async () => (await shown(page)).flat().join() === 'B');
  await waitForStatus(page, 'Deleted 1 tab.');
  assert.equal(await hasUndo(page), true);

  await page.click('#status .status-undo');
  await until(async () => (await shown(page)).flat().join() === 'A,B');
  assert.equal(await statusEmpty(page), true, 'clicking Undo clears the toast');
  const [afterFirstUndo] = (await stored(page)).collections;
  assert.equal(afterFirstUndo.id, col.id);
  assert.ok(afterFirstUndo.updatedAt > 100, 'restored collection advances updatedAt for sync');

  // Delete both tabs one by one so the second delete empties and removes the collection.
  await page.click('.collection li:nth-child(1) .remove');
  await until(async () => (await shown(page)).flat().join() === 'B');
  await page.click('.collection li:nth-child(1) .remove');
  await until(async () => (await stored(page)).collections.length === 0);
  await until(() => page.$eval('#empty', (el) => !el.hidden));
  await waitForStatus(page, 'Deleted 1 tab.');

  // Clicking Undo restores the emptied collection and selects it again (only the latest delete is undone).
  await page.click('#status .status-undo');
  await until(async () => (await stored(page)).collections.length === 1);
  await until(async () => (await shown(page)).flat().join() === 'B');
  const [restored] = (await stored(page)).collections;
  assert.equal(restored.id, col.id);
  assert.equal(restored.name, 'Reading');
  assert.ok(restored.updatedAt > afterFirstUndo.updatedAt, 'restoring an emptied collection advances updatedAt');
  assert.equal(await page.$eval('#empty', (el) => el.hidden), true);
});

test('undo restores multi-selected tabs deleted across collections', async (t) => {
  const { page } = await setup(t);
  await seed(page, 'https://a.test/ | Apple\nhttps://b.test/ | Banana\n\nhttps://c.test/ | Apricot\n', {
    name: ['First', 'Second'],
  });
  await until(async () => (await stored(page)).collections.length === 2);

  await page.type('#search', 'ap');
  await until(async () => (await shown(page)).flat().length === 2);
  const checkboxes = await page.$$('.tabs .pick');
  for (const box of checkboxes) await box.click();

  await page.click('#delete-selected');
  await page.click('#delete-selected');
  await until(async () => (await stored(page)).collections.length === 1);
  await waitForStatus(page, 'Deleted 2 tabs.');
  assert.equal(await hasUndo(page), true);

  await page.click('#status .status-undo');
  await until(async () => (await stored(page)).collections.length === 2);
  const allTitles = (await stored(page)).collections.flatMap((c) => c.tabs.map((tab) => tab.title)).sort();
  assert.deepEqual(allTitles, ['Apple', 'Apricot', 'Banana']);
  assert.equal(await statusEmpty(page), true);
});

test('undo restores a deleted collection and updates every open TabStore tab', async (t) => {
  const { browser, pageUrl, page } = await setup(t);
  const [col] = await seed(page, 'https://a.test/ | A\nhttps://b.test/ | B\n', { name: 'Projects', updatedAt: 100 });
  const other = await openTabStore(browser, pageUrl);
  await focus(page);
  await until(async () => (await shown(page)).flat().length === 2);

  await menu(page, 'delete');
  await page.click('#item-menu [data-action="delete"]');
  await until(async () => (await stored(page)).collections.length === 0);
  await waitForStatus(page, 'Deleted “Projects”.');
  assert.equal(await hasUndo(page), true);

  // Trigger Undo from the keyboard to verify accessible focus and activation.
  await page.focus('#status .status-undo');
  await page.keyboard.press('Enter');
  await until(async () => (await stored(page)).collections.length === 1);
  await until(async () => (await shown(other)).flat().join() === 'A,B');
  const [restored] = (await stored(page)).collections;
  assert.equal(restored.id, col.id);
  assert.equal(restored.name, 'Projects');
  assert.ok(restored.updatedAt > 100);
  assert.equal(await statusEmpty(page), true);
});

test('undo restores a deleted folder and puts its moved subfolders and collections back', async (t) => {
  const { page } = await setup(t);
  await seedFolders(page, [
    ['outer', 'Outer'],
    ['middle', 'Middle', 'outer'],
    ['inner', 'Inner', 'middle'],
    ['empty', 'Empty'],
  ]);
  await seed(page, 'https://x.test/ | X\n', { name: 'Notes', folderId: 'middle', updatedAt: 100 });
  await until(async () => (await stored(page)).folders.length === 4);

  await clickTreeItem(page, 'Outer');
  await clickTreeItem(page, 'Middle');
  await menu(page, 'delete');
  await page.click('#item-menu [data-action="delete"]');
  await until(async () => (await stored(page)).folders.length === 3);
  await waitForStatus(page, 'Deleted “Middle”. What was in it moved to “Outer”.');
  assert.equal(await hasUndo(page), true);

  await page.click('#status .status-undo');
  await until(async () => (await stored(page)).folders.length === 4);
  const { folders, collections } = await stored(page);
  const middle = folders.find((f) => f.id === 'middle');
  const inner = folders.find((f) => f.id === 'inner');
  assert.equal(middle.parentId, 'outer');
  assert.equal(inner.parentId, 'middle');
  assert.equal(collections[0].folderId, 'middle');
  assert.ok(middle.updatedAt > 100);
  assert.ok(inner.updatedAt > 100);
  assert.ok(collections[0].updatedAt > 100);
  await until(async () => (await page.$eval('.folder .name', (el) => el.value)) === 'Middle');

  // An empty folder can be undone too.
  await clickTreeItem(page, 'Empty');
  await menu(page, 'delete');
  await page.click('#item-menu [data-action="delete"]');
  await until(async () => (await stored(page)).folders.length === 3);
  await waitForStatus(page, 'Deleted “Empty”.');
  await page.click('#status .status-undo');
  await until(async () => (await stored(page)).folders.some((f) => f.id === 'empty'));
});

test('undo restores duplicates removed by single-collection dedupe and dedupe-all', async (t) => {
  const { page } = await setup(t);
  await seed(page, 'https://a.test/ | A1\nhttps://b.test/ | B\nhttps://a.test/ | A2\n\nhttps://b.test/ | B2\n', {
    name: ['Older', 'Newer'],
    updatedAt: 100,
  });
  await until(async () => (await stored(page)).collections.length === 2);

  // Single-collection dedupe on Older.
  await clickTreeItem(page, 'Older');
  await until(async () => (await shown(page)).flat().join() === 'A1,B,A2');
  await menu(page, 'dedupe');
  await until(async () => (await shown(page)).flat().join() === 'A1,B');
  await waitForStatus(page, 'Removed 1 duplicate.');
  assert.equal(await hasUndo(page), true);

  await page.click('#status .status-undo');
  await until(async () => (await shown(page)).flat().join() === 'A1,B,A2');
  assert.equal(await statusEmpty(page), true);

  // Dedupe-all removes A2 from Older and empties Newer completely.
  await page.click('#dedupe-all');
  await until(async () => (await stored(page)).collections.length === 1);
  await waitForStatus(page, 'Removed 2 duplicates.');
  assert.equal(await hasUndo(page), true);

  await page.click('#status .status-undo');
  await until(async () => (await stored(page)).collections.length === 2);
  const byName = Object.fromEntries((await stored(page)).collections.map((c) => [c.name, c]));
  assert.deepEqual(
    byName.Older.tabs.map((tab) => tab.title),
    ['A1', 'B', 'A2'],
  );
  assert.deepEqual(
    byName.Newer.tabs.map((tab) => tab.title),
    ['B2'],
  );
  assert.ok(byName.Older.updatedAt > 100);
  assert.ok(byName.Newer.updatedAt > 100);

  // Running dedupe when there are no duplicates shows status without an Undo button.
  await clickTreeItem(page, 'Newer');
  await menu(page, 'dedupe');
  await waitForStatus(page, 'No duplicates found.');
  assert.equal(await hasUndo(page), false);
});

test('the undo toast stays within a narrow viewport without overflowing', async (t) => {
  const { page } = await setup(t);
  // Firefox rejects WebDriver BiDi setViewport on moz-extension:// pages, so resize via the extension API there.
  if (kind === 'firefox') {
    await inExtension(page, async ({ api }) => api.windows.update((await api.windows.getCurrent()).id, { width: 360, height: 640 }));
  } else {
    await page.setViewport({ width: 360, height: 640 });
  }
  await seedFolders(page, [
    ['outer', 'Very Long Parent Folder Name'],
    ['middle', 'Very Long Deleted Folder Name', 'outer'],
  ]);
  await seed(page, 'https://a.test/ | A\n', { folderId: 'middle' });
  await until(async () => (await stored(page)).folders.length === 2);

  await clickTreeItem(page, 'Very Long Parent Folder Name');
  await clickTreeItem(page, 'Very Long Deleted Folder Name');
  await menu(page, 'delete');
  await page.click('#item-menu [data-action="delete"]');
  await until(() => hasUndo(page));

  const bounds = await page.evaluate(() => {
    const toast = document.querySelector('#status').getBoundingClientRect();
    const button = document.querySelector('#status .status-undo').getBoundingClientRect();
    return {
      toast: { left: toast.left, right: toast.right, width: toast.width, height: toast.height },
      button: { left: button.left, right: button.right, width: button.width, height: button.height },
      vw: window.innerWidth,
    };
  });
  assert.ok(bounds.toast.left >= 0 && bounds.toast.right <= bounds.vw, 'toast fits horizontally in a narrow viewport');
  assert.ok(bounds.button.left >= bounds.toast.left && bounds.button.right <= bounds.toast.right, 'Undo button stays inside the toast');
  assert.ok(bounds.button.width > 0 && bounds.button.height > 0, 'Undo button is visible');
});
