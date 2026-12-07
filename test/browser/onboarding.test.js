// First-install onboarding flow in a real browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inExtension, launch, openTabStore, tabsSeenByExtension } from './harness.js';

const until = async (check, what = check.toString()) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
};

test('fresh install opens the onboarding page automatically', async (t) => {
  const { browser, optionsUrl, onboardingUrl } = await launch();
  t.after(() => browser.close());

  const options = await openTabStore(browser, optionsUrl);
  let tab;
  await until(async () => {
    tab = (await tabsSeenByExtension(options)).find((t) => t.url === onboardingUrl && t.status === 'complete');
    return Boolean(tab);
  }, 'onboarding tab to open on install');
  assert.equal(tab.title, 'Welcome to TabStore');

  // The welcome step is the one showing.
  const page = await openTabStore(browser, onboardingUrl);
  assert.equal(await page.$eval('[data-step="welcome"]', (el) => el.hidden), false);
});

test('walking through onboarding saves preferences, imports tabs, switches S3 presets and finishes to TabStore', async (t) => {
  const { browser, pageUrl, onboardingUrl } = await launch();
  t.after(() => browser.close());

  const page = await openTabStore(browser, onboardingUrl);

  // Step 1 -> Step 2
  await page.click('#onb-start');
  assert.equal(await page.$eval('[data-step="welcome"]', (el) => el.hidden), true);
  assert.equal(await page.$eval('[data-step="preferences"]', (el) => el.hidden), false);

  // Toggle keep-after-restore and import two tabs.
  await page.click('#onb-keep-after-restore');
  await until(async () => (await inExtension(page, ({ store }) => store.getSettings())).keepAfterRestore === true);

  await page.$eval('#onb-import-text', (el) => {
    el.value = 'https://example.com/a | Alpha\nhttps://example.com/b | Beta';
  });
  await page.click('#onb-import');
  await until(() => page.$eval('#onb-import-result', (el) => el.textContent.includes('Imported 2 tabs in 1 collection.')));

  // Step 2 -> Step 3 (S3 sync)
  await page.click('[data-step="preferences"] [data-nav="next"]');
  assert.equal(await page.$eval('[data-step="sync"]', (el) => el.hidden), false);

  // Switching S3 provider presets updates region, placeholder and help text.
  await page.click('#onb-providers button[data-provider="aws"]');
  assert.equal(await page.$eval('#onb-sync-region', (el) => el.value), 'us-east-1');
  assert.match(await page.$eval('#onb-sync-endpoint', (el) => el.placeholder), /amazonaws\.com/);

  // Testing with incomplete fields shows a validation message instead of throwing.
  await page.click('#onb-sync-test');
  assert.match(await page.$eval('#onb-sync-status', (el) => el.textContent), /Enter an endpoint/);

  // Step 3 -> Step 4 (Ready)
  await page.click('#onb-sync-next');
  assert.equal(await page.$eval('[data-step="done"]', (el) => el.hidden), false);

  const summary = await page.$$eval('#onb-summary li', (els) => els.map((el) => el.textContent));
  assert.equal(summary.length, 3);
  assert.match(summary[0], /keeps it saved/);
  assert.equal(summary[1], 'Imported 2 tabs in 1 collection.');
  assert.match(summary[2], /sync is off/);

  // Finish -> marks onboarding complete and opens TabStore.
  await page.click('#onb-finish');
  await until(() => page.url().startsWith(pageUrl), 'navigation to TabStore');
  await page.waitForSelector('html[data-ready]', { timeout: 10_000 });
  assert.equal(await inExtension(page, ({ store }) => store.getOnboardingCompleted()), true);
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
