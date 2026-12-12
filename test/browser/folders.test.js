// Folders in the TabStore page: creating, renaming, moving and deleting them, and the sidebar tree
// with its keyboard use.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserPool, inExtension, openTabStore, retryDetached, until } from './harness.js';

const pool = createBrowserPool(1);
after(() => pool.close());

async function setup(t) {
  const env = await pool.acquire(t);
  return { ...env, page: env.control };
}

// Collections from import text, put straight into storage, optionally inside a folder.
const seed = (page, text, folderId) =>
  inExtension(
    page,
    async ({ store }, { text, folderId }) => {
      const imported = (await import('/lib/collections.js')).importText(text);
      await store.putCollections(imported.map((c) => ({ ...c, folderId })));
    },
    { text, folderId },
  );
// Folders as [id, name, parentId], put straight into storage.
const seedFolders = (page, folders) =>
  inExtension(
    page,
    ({ store }, folders) => store.putFolders(folders.map(([id, name, parentId = null]) => ({ id, name, parentId, createdAt: 1, updatedAt: 1 }))),
    folders,
  );
const focus = (page) => inExtension(page, async ({ api }) => api.tabs.update((await api.tabs.getCurrent()).id, { active: true }));
const stored = (page) => inExtension(page, ({ store }) => store.getTree());
// The visible tree as indented lines: "  name (count)", with + for a closed folder, - for an
// open one, and * for the selected item.
const outline = (page) =>
  page.$$eval('#tree [role="treeitem"]', (items) =>
    items.map((li) => {
      const depth = Number(li.style.getPropertyValue('--depth'));
      const state = { true: '-', false: '+' }[li.getAttribute('aria-expanded')] ?? ' ';
      const label = li.querySelector(':scope > .node .label').textContent;
      return `${'  '.repeat(depth)}${state}${label}${li.getAttribute('aria-selected') === 'true' ? ' *' : ''}`;
    }),
  );
const focusedLabel = (page) => page.evaluate(() => document.activeElement.closest('[role="treeitem"]')?.querySelector(':scope > .node .label').textContent);
const treeItem = (page, name) =>
  page.evaluateHandle((name) => [...document.querySelectorAll('#tree [role="treeitem"]')].find((li) => li.querySelector(':scope > .node .label').textContent === name), name);
async function clickItem(page, name, part = '.label') {
  await until(
    () =>
      page.evaluate(
        (name) => [...document.querySelectorAll('#tree [role="treeitem"] > .node .label')].some((el) => el.textContent === name),
        name,
      ),
    `tree item "${name}"`,
  );
  await retryDetached(async () => {
    const item = await treeItem(page, name);
    const target = await item.$(`:scope > .node ${part}`);
    if (!target) throw new Error('Node is detached from document');
    await target.click();
  });
}
async function menu(page, action) {
  await page.click('#tree [aria-selected="true"] > .node .node-menu');
  await page.waitForSelector('#item-menu:popover-open');
  await page.click(`#item-menu [data-action="${action}"]`);
}
async function moveTo(page, folderName) {
  await menu(page, 'move');
  await page.waitForSelector('#move-dialog[open]');
  const value = await page.$eval('#move-target', (select, name) => [...select.options].find((o) => o.textContent.trim() === name).value, folderName);
  await page.select('#move-target', value);
  await page.click('#move-dialog button[value="move"]');
}

test('"New folder" makes a folder ready to rename, inside the open folder, and stores one key per folder', async (t) => {
  const { page } = await setup(t);
  await page.click('#new-folder');
  await until(async () => (await page.evaluate(() => document.activeElement.matches('.folder .name'))) === true, 'the name field to take focus');
  await page.keyboard.type('Work');
  await page.keyboard.press('Enter');
  await until(async () => (await stored(page)).folders[0]?.name === 'Work');
  // The sidebar redraws on the storage change, a moment after the write.
  await until(async () => (await outline(page)).join('|') === ' Work *', 'the sidebar to show the renamed folder');
  assert.equal(await page.$eval('#empty', (el) => el.hidden), true, 'a folder is something to show');
  assert.equal(await page.$('.collection .collection-restore'), null, 'a folder has no tabs of its own to restore');

  // With Work open, the next folder goes inside it.
  await page.click('#new-folder');
  await until(
    () => page.evaluate(() => document.activeElement.matches('.folder .name') && document.activeElement.value === 'New folder'),
    'the new folder name to take focus',
  );
  await page.keyboard.type('Reading');
  await page.keyboard.press('Enter');
  await until(async () => (await outline(page)).join('|') === '-Work|   Reading *');

  const keys = await inExtension(page, async ({ api }) => Object.keys(await api.storage.local.get(null)));
  const { folders } = await stored(page);
  const work = folders.find((f) => f.name === 'Work');
  assert.deepEqual(keys.filter((k) => k.startsWith('folder:')).sort(), folders.map((f) => `folder:${f.id}`).sort());
  assert.equal(folders.find((f) => f.name === 'Reading').parentId, work.id);
});

test('"Move to" puts a collection in a folder, and the folder shows its folders and the tabs of its collections', async (t) => {
  const { page } = await setup(t);
  await seed(page, 'https://a.test/ | A\n');
  await page.waitForSelector('.collection');
  await seedFolders(page, [['f1', 'Work'], ['f2', 'Inner', 'f1']]);
  await until(async () => (await outline(page)).length === 2);
  await moveTo(page, 'Inner');
  await until(async () => (await stored(page)).collections[0].folderId === 'f2');
  await until(async () => (await outline(page)).length === 3);
  const [name] = (await outline(page))[2].trim().split(' *');
  assert.deepEqual(await outline(page), ['-Work', '  -Inner', `     ${name} *`], 'the folders open to show the moved collection, still open');

  await clickItem(page, 'Work');
  assert.deepEqual(await page.$$eval('.folder .item .label', (els) => els.map((el) => el.textContent)), ['Inner']);
  assert.equal(await page.$eval('.folder .count', (el) => el.textContent), '1 item, 1 tab');
  assert.equal(await page.$('.collection'), null, 'a folder shows only its own collections');
  await page.click('.folder .item');
  assert.equal((await page.$$('.folder .item')).length, 0, 'Inner has no folders to list');
  assert.deepEqual(await page.$$eval('.collection .open', (els) => els.map((el) => el.textContent)), ['A'], 'its collection shows with its tabs');
  await clickItem(page, name);
  assert.equal(await page.$('.folder'), null);
  assert.deepEqual(await page.$$eval('.collection .open', (els) => els.map((el) => el.textContent)), ['A']);

  // And back out to the top level.
  await moveTo(page, 'Top level');
  await until(async () => (await stored(page)).collections[0].folderId === null);
});

test('the Collections heading shows every collection, in folders too, and stays shown after a reload', async (t) => {
  const { browser, pageUrl, page } = await setup(t);
  await seedFolders(page, [['f1', 'Work'], ['f2', 'Inner', 'f1']]);
  await seed(page, 'https://top.test/ | Top\n');
  await seed(page, 'https://work.test/ | Work tab\n', 'f1');
  await seed(page, 'https://inner.test/ | Inner tab\n', 'f2');
  await until(async () => (await page.$eval('#total-tabs', (el) => el.textContent)) === '3 tabs');
  await page.type('#search', 'top');
  await until(async () => (await page.$$('.collection')).length === 1);

  await page.click('#show-all');
  assert.equal(await page.$eval('#search', (el) => el.value), '', 'it clears the search');
  const shownTabs = (p) => p.$$eval('.collection .open', (els) => els.map((el) => el.textContent));
  assert.deepEqual(await shownTabs(page), ['Inner tab', 'Work tab', 'Top'], 'in sidebar order');
  assert.equal(await page.$eval('#show-all', (el) => el.getAttribute('aria-current')), 'true');
  assert.equal(await page.$('#tree [aria-selected="true"]'), null, 'no tree item is selected');
  assert.equal((await page.$$('.collection .collection-restore')).length, 3, 'every shown collection has its own Restore button');
  const hash = await page.evaluate(() => location.hash);
  assert.equal(hash, '#all');

  // A new tab at the same address, as reloading never finishes in Firefox over WebDriver BiDi.
  const reopened = await openTabStore(browser, pageUrl + hash);
  assert.deepEqual(await shownTabs(reopened), ['Inner tab', 'Work tab', 'Top']);

  await clickItem(reopened, 'Work');
  assert.equal(await reopened.$('#show-all[aria-current]'), null, 'opening a folder leaves the view of everything');
});

test('a folder moves into another folder but never into itself or a folder inside it', async (t) => {
  const { page } = await setup(t);
  await seedFolders(page, [['a', 'A'], ['b', 'B', 'a'], ['c', 'C']]);
  await until(async () => (await outline(page)).length === 2);
  await clickItem(page, 'A');
  await menu(page, 'move');
  await page.waitForSelector('#move-dialog[open]');
  const options = await page.$$eval('#move-target option', (els) => els.map((el) => el.textContent.trim()));
  assert.deepEqual(options, ['Top level', 'C'], 'A itself and B inside it are not offered');
  await page.keyboard.press('Escape');
  await until(async () => !(await page.$eval('#move-dialog', (el) => el.open)));
  assert.equal((await stored(page)).folders.find((f) => f.id === 'a').parentId, null, 'Escape moves nothing');

  await moveTo(page, 'C');
  await until(async () => (await stored(page)).folders.find((f) => f.id === 'a').parentId === 'c');
  // Storage changes before the sidebar re-renders.
  await until(async () => (await outline(page)).join('|') === ['-C', '  -A *', '     B'].join('|'), 'A shown inside C');
});

test('renaming a folder in the main pane renames it in every open TabStore tab', async (t) => {
  const { browser, pageUrl, page } = await setup(t);
  await seedFolders(page, [['a', 'Old']]);
  const other = await openTabStore(browser, pageUrl);
  await focus(page);
  await until(async () => (await outline(page)).length === 1);
  await clickItem(page, 'Old');
  await menu(page, 'rename');
  await page.keyboard.type('New');
  await page.keyboard.press('Enter');
  await until(async () => (await outline(other)).join() === ' New *');
  // An empty name is not a name: the old one stays.
  await menu(page, 'rename');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval('.folder .name', (el) => el.value), 'New');
  assert.equal((await stored(page)).folders[0].name, 'New');
});

test('deleting a folder takes two clicks and moves what was in it up a level', async (t) => {
  const { page } = await setup(t);
  await seedFolders(page, [['a', 'Outer'], ['b', 'Middle', 'a'], ['c', 'Inner', 'b']]);
  await until(async () => (await outline(page)).length === 1);
  await seed(page, 'https://x.test/ | X\n', 'b');
  await until(async () => (await page.$eval('#total-tabs', (el) => el.textContent)) === '1 tab');
  await clickItem(page, 'Outer');
  await clickItem(page, 'Middle');
  await menu(page, 'delete');
  assert.deepEqual(
    await page.$$eval('#item-menu > :not([hidden])', (els) => els.map((el) => el.dataset.action)),
    ['rename', 'move', 'delete'],
    'a folder gets only the actions that apply to folders',
  );
  assert.equal((await stored(page)).folders.length, 3, 'the first click only asks for confirmation');
  await page.click('#item-menu [data-action="delete"]');
  await until(async () => (await stored(page)).folders.length === 2);
  const { collections, folders } = await stored(page);
  assert.equal(collections[0].folderId, 'a');
  assert.equal(folders.find((f) => f.id === 'c').parentId, 'a');
  await until(async () => (await outline(page)).length === 3);
  assert.deepEqual((await outline(page)).slice(0, 2), ['-Outer *', '   Inner'], 'the folder it was in opens');
  await until(async () => (await page.$eval('#status .status-text', (el) => el.textContent).catch(() => '')) === 'Deleted “Middle”. What was in it moved to “Outer”.');
  assert.equal(await page.$eval('#status .status-undo', (el) => el.textContent), 'Undo');
});

test('right-clicking a sidebar item opens it and shows its menu at the pointer', async (t) => {
  const { page } = await setup(t);
  await seedFolders(page, [['a', 'Outer'], ['b', 'Inner', 'a']]);
  await seed(page, 'https://x.test/ | X\n');
  await until(async () => (await outline(page)).length === 2);
  const label = await (await treeItem(page, 'Outer')).$(':scope > .node .label');
  const box = await label.boundingBox();
  await label.click({ button: 'right' });
  await page.waitForSelector('#item-menu:popover-open');
  assert.equal((await outline(page))[0], '+Outer *', 'the item opens, and a folder stays closed');
  const menuBox = await page.$eval('#item-menu', (el) => el.getBoundingClientRect().toJSON());
  assert.ok(Math.abs(menuBox.left - (box.x + box.width / 2)) < 2, 'the menu starts at the pointer');
  assert.deepEqual(
    await page.$$eval('#item-menu > :not([hidden])', (els) => els.map((el) => el.dataset.action)),
    ['rename', 'move', 'delete'],
  );
  // Delete armed in one opening of the menu is not armed in the next.
  await page.click('#item-menu [data-action="delete"]');
  await (await (await treeItem(page, 'Outer')).$(':scope > .node .label')).click({ button: 'right' });
  await until(() => page.$eval('#item-menu [data-action="delete"]', (el) => el.textContent === 'Delete'), 'Delete to be disarmed');
  await page.click('#item-menu [data-action="delete"]');
  await page.click('#item-menu [data-action="delete"]');
  await until(async () => (await stored(page)).folders.length === 1);

  // From the keyboard, the menu opens under the focused item with its first action focused, and
  // Escape gives focus back to the tree.
  await until(async () => (await outline(page)).includes(' Inner'));
  await clickItem(page, 'Inner');
  await page.keyboard.down('Shift');
  await page.keyboard.press('F10');
  await page.keyboard.up('Shift');
  await page.waitForSelector('#item-menu:popover-open');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'rename');
  await page.keyboard.press('Escape');
  await until(async () => (await focusedLabel(page)) === 'Inner', 'focus to return to the tree');

  // The item's button opens the menu, and a second press closes it.
  const button = '#tree [aria-selected="true"] > .node .node-menu';
  await page.click(button);
  await page.waitForSelector('#item-menu:popover-open');
  await page.click(button);
  await until(() => page.$eval('#item-menu', (el) => !el.matches(':popover-open')), 'the menu to close');
});

test('the tree follows the WAI-ARIA tree pattern from the keyboard', async (t) => {
  const { page } = await setup(t);
  await seed(page, 'https://x.test/ | X\n', 'b');
  await page.waitForSelector('.collection');
  await seedFolders(page, [['a', 'Alpha'], ['b', 'Bravo', 'a'], ['c', 'Charlie']]);
  await until(async () => (await outline(page)).length === 2);
  assert.deepEqual(await page.$eval('#tree', (el) => [el.getAttribute('role'), el.getAttribute('aria-label')]), ['tree', 'Collections and folders']);
  assert.equal(await page.$$eval('#tree [tabindex="0"]', (els) => els.length), 1, 'one item is the Tab stop');

  await page.focus('#tree [tabindex="0"]');
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  await press('Home');
  assert.equal(await focusedLabel(page), 'Alpha');
  await press('ArrowRight');
  assert.deepEqual(await outline(page), ['-Alpha', '  +Bravo', ' Charlie'], 'Right opens a closed folder and keeps focus');
  assert.equal(await focusedLabel(page), 'Alpha');
  await press('ArrowRight');
  assert.equal(await focusedLabel(page), 'Bravo', 'Right on an open folder moves to its first child');
  await press('ArrowRight', 'ArrowRight');
  assert.match(await focusedLabel(page), /\d/, 'into the collection, which is named by its date');
  await press('ArrowRight');
  assert.match(await focusedLabel(page), /\d/, 'Right on a collection does nothing');
  await press('ArrowLeft');
  assert.equal(await focusedLabel(page), 'Bravo', 'Left on a collection moves to its folder');
  await press('ArrowLeft');
  assert.deepEqual(await outline(page), ['-Alpha', '  +Bravo', ' Charlie'], 'Left closes an open folder');
  await press('ArrowLeft');
  assert.equal(await focusedLabel(page), 'Alpha', 'Left on a closed folder moves to its parent');
  await press('End');
  assert.equal(await focusedLabel(page), 'Charlie');
  await press('ArrowUp', 'ArrowUp');
  assert.equal(await focusedLabel(page), 'Alpha');
  await press('ArrowDown');
  assert.equal(await focusedLabel(page), 'Bravo');
  await press('c');
  assert.equal(await focusedLabel(page), 'Charlie', 'typing a letter jumps to the next item starting with it');
  await press('Enter');
  assert.deepEqual(await page.$$eval('.folder .name', (els) => els.map((el) => el.value)), ['Charlie'], 'Enter opens the item');
  assert.equal(await focusedLabel(page), 'Charlie', 'focus stays in the tree');
  assert.deepEqual(await page.$$eval('#tree [tabindex="0"]', (els) => els.map((el) => el.querySelector('.label').textContent)), ['Charlie']);
});

test('the chevron opens and closes a folder without opening it, and open folders stay open after a reload', async (t) => {
  const { browser, pageUrl, page } = await setup(t);
  await seed(page, 'https://x.test/ | X\n');
  await page.waitForSelector('.collection');
  await seedFolders(page, [['a', 'Alpha'], ['b', 'Bravo', 'a']]);
  await until(async () => (await outline(page)).length === 2);
  await clickItem(page, 'Alpha', '.chevron');
  assert.deepEqual((await outline(page)).slice(0, 2), ['-Alpha', '   Bravo']);
  assert.equal(await page.$('.folder'), null, 'the collection is still the open item');
  const reopened = await openTabStore(browser, pageUrl);
  assert.deepEqual((await outline(reopened)).slice(0, 2), ['-Alpha', '   Bravo']);
  await clickItem(reopened, 'Alpha', '.chevron');
  assert.deepEqual((await outline(reopened)).slice(0, 1), ['+Alpha']);
});

test('a collection whose folder is gone, as after a sync, shows at the top level', async (t) => {
  const { page } = await setup(t);
  await seed(page, 'https://x.test/ | X\n', 'deleted-elsewhere');
  await seedFolders(page, [['a', 'Alpha', 'b'], ['b', 'Bravo', 'a']]);
  await until(async () => (await outline(page)).length === 3);
  assert.deepEqual((await outline(page)).slice(0, 2), [' Alpha', ' Bravo'], 'folders in a loop show at the top level');
});

test('search matches folder and ancestor folder names, even when collapsed, and combines them with tab text', async (t) => {
  const { page } = await setup(t);
  await seedFolders(page, [
    ['f1', 'Travel'],
    ['f2', 'Summer', 'f1'],
    ['f3', 'Work'],
  ]);
  // Let the page select a top-level folder first so seeding collections inside collapsed folders
  // does not auto-select the newest collection and expand its ancestors.
  await until(async () => (await outline(page)).length === 2);
  await inExtension(page, async ({ store }) => {
    const { newCollection } = await import('/lib/collections.js');
    await store.putCollections([
      {
        ...newCollection(
          [
            { url: 'https://flights.test/', title: 'Flights' },
            { url: 'https://hotel.test/', title: 'Hotel' },
          ],
          { name: 'Lisbon', now: 2 },
        ),
        folderId: 'f2',
      },
      {
        ...newCollection([{ url: 'https://notes.test/', title: 'Notes' }], { name: 'Docs', now: 1 }),
        folderId: 'f3',
      },
    ]);
  });
  await until(async () => (await page.$eval('#total-tabs', (el) => el.textContent)) === '3 tabs');
  assert.deepEqual(
    (await outline(page)).map((line) => line.replace(/ \*$/, '')),
    ['+Travel', '+Work'],
    'folders start collapsed',
  );

  const shown = () => page.$$eval('.collection', (els) => els.map((el) => [...el.querySelectorAll('.open')].map((a) => a.textContent)));

  await page.type('#search', 'travel');
  assert.deepEqual(await shown(), [['Flights', 'Hotel']], 'ancestor folder name matches all tabs below it');

  await page.$eval('#search', (el) => (el.value = ''));
  await page.type('#search', 'summer');
  assert.deepEqual(await shown(), [['Flights', 'Hotel']]);

  await page.$eval('#search', (el) => (el.value = ''));
  await page.type('#search', 'travel hotel');
  assert.deepEqual(await shown(), [['Hotel']], 'combines ancestor folder name and tab title');

  await page.$eval('#search', (el) => (el.value = ''));
  await page.type('#search', 'travel lisbon flights');
  assert.deepEqual(await shown(), [['Flights']], 'combines ancestor folder, collection name and tab title');

  const suggested = await page.evaluate(async () => {
    const omnibox = await import('/lib/omnibox.js');
    return (await omnibox.suggestions('travel flights')).map((s) => s.content);
  });
  assert.deepEqual(suggested, ['https://flights.test/']);
});
