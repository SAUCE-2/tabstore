// First-install onboarding flow in a real browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inExtension, launch, openTabStore, tabsSeenByExtension, until } from './harness.js';

test('fresh install opens the onboarding page automatically', async (t) => {
  const { browser, optionsUrl, onboardingUrl } = await launch();
  t.after(() => browser.close());

  const options = await openTabStore(browser, optionsUrl);
  let tab;
  await until(async () => {
    tab = (await tabsSeenByExtension(options)).find((t) => t.url === onboardingUrl && t.status === 'complete');
    return Boolean(tab);
  }, 'onboarding tab to open on install');
  assert.equal(tab.title, 'TabStore setup');

  // The first step is the one showing.
  const page = await openTabStore(browser, onboardingUrl);
  assert.equal(await page.$eval('[data-step="preferences"]', (el) => el.hidden), false);
});

test('walking through onboarding saves preferences, imports tabs, switches S3 presets and finishes to TabStore', async (t) => {
  const { browser, pageUrl, onboardingUrl } = await launch();
  t.after(() => browser.close());

  const page = await openTabStore(browser, onboardingUrl);

  assert.equal(await page.$eval('[data-step="preferences"]', (el) => el.hidden), false);

  // Toggle keep-after-restore and import two tabs.
  await page.click('#onb-keep-after-restore');
  await until(async () => (await inExtension(page, ({ store }) => store.getSettings())).keepAfterRestore === true);

  await page.$eval('#onb-import-text', (el) => {
    el.value = 'https://example.com/a | Alpha\nhttps://example.com/b | Beta';
  });
  await page.click('#onb-import');
  await until(() => page.$eval('#onb-import-result', (el) => el.textContent.includes('Imported 2 tabs in 1 collection.')));

  // Step 1 -> Step 2 (S3 sync)
  await page.click('[data-step="preferences"] [data-nav="next"]');
  assert.equal(await page.$eval('[data-step="sync"]', (el) => el.hidden), false);

  // Switching S3 provider presets updates region and the endpoint placeholder.
  await page.click('#onb-providers button[data-provider="aws"]');
  assert.equal(await page.$eval('#onb-sync-region', (el) => el.value), 'us-east-1');
  assert.match(await page.$eval('#onb-sync-endpoint', (el) => el.placeholder), /amazonaws\.com/);

  // Testing with incomplete fields shows a validation message instead of throwing.
  await page.click('#onb-sync-test');
  assert.match(await page.$eval('#onb-sync-status', (el) => el.textContent), /Enter an endpoint/);

  // Step 2 -> Step 3 (Ready)
  await page.click('#onb-sync-next');
  assert.equal(await page.$eval('[data-step="done"]', (el) => el.hidden), false);

  const summary = await page.$$eval('#onb-summary li', (els) => els.map((el) => el.textContent));
  assert.equal(summary.length, 3);
  assert.equal(summary[1], 'Imported 2 tabs in 1 collection.');

  // Finish -> opens TabStore.
  await page.click('#onb-finish');
  await until(() => page.url().startsWith(pageUrl), 'navigation to TabStore');
  await page.waitForSelector('html[data-ready]', { timeout: 10_000 });
  assert.equal((await inExtension(page, ({ store }) => store.getCollections())).length, 1);
});

test('onboarding can be reopened from Options and from the empty TabStore page', async (t) => {
  const { browser, pageUrl, optionsUrl, onboardingUrl } = await launch();
  t.after(() => browser.close());

  const tabstore = await openTabStore(browser, pageUrl);
  for (const other of await browser.pages()) if (other !== tabstore) await other.close();

  // Empty state links directly to onboarding.html.
  const emptyHref = await tabstore.$eval('#empty #open-onboarding', (el) => el.href);
  assert.equal(emptyHref, onboardingUrl);

  // Options has a "Setup guide" button that opens onboarding.html in a new tab.
  const options = await openTabStore(browser, optionsUrl);
  await options.click('#open-onboarding');
  await until(async () => (await tabsSeenByExtension(options)).some((t) => t.url === onboardingUrl), 'Options to open onboarding');
});

test('onboarding imports a JSON backup file with folders and metadata and summarises it', async (t) => {
  const { browser, onboardingUrl } = await launch();
  t.after(() => browser.close());

  const page = await openTabStore(browser, onboardingUrl);
  const backup = JSON.stringify({
    v: 1,
    folders: [{ id: 'f1', name: 'Work', parentId: null, createdAt: 10, updatedAt: 10 }],
    collections: [
      {
        id: 'c1',
        name: 'Reading',
        folderId: 'f1',
        createdAt: 20,
        updatedAt: 20,
        starred: true,
        locked: true,
        tabs: [
          { id: 't1', url: 'https://example.com/a', title: 'Alpha' },
          { id: 't2', url: 'javascript:alert(1)', title: 'Ignored' },
        ],
      },
    ],
  });

  await page.evaluate((content) => {
    const input = document.querySelector('#onb-import-file');
    const dt = new DataTransfer();
    dt.items.add(new File([content], 'backup.json', { type: 'application/json' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, backup);

  await until(
    async () => (await page.$eval('#onb-import-result', (el) => el.textContent)) === 'Imported 1 tab in 1 collection and 1 folder.',
  );

  // Jump straight to Ready and verify summary.
  await page.click('.onb-steps [data-go="done"]');
  const summary = await page.$$eval('#onb-summary li', (els) => els.map((el) => el.textContent));
  assert.equal(summary[1], 'Imported 1 tab in 1 collection and 1 folder.');

  const tree = await inExtension(page, ({ store }) => store.getTree());
  assert.equal(tree.folders.length, 1);
  assert.equal(tree.folders[0].name, 'Work');
  assert.notEqual(tree.folders[0].id, 'f1');
  assert.equal(tree.collections.length, 1);
  assert.equal(tree.collections[0].name, 'Reading');
  assert.equal(tree.collections[0].folderId, tree.folders[0].id);
  assert.equal(tree.collections[0].starred, true);
  assert.equal(tree.collections[0].locked, true);
  assert.deepEqual(tree.collections[0].tabs.map((x) => x.url), ['https://example.com/a']);
});
