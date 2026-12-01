import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openTabStore } from './harness.js';

test('the TabStore page opens with the extension loaded', async () => {
  const { browser, pageUrl } = await launch();
  try {
    const page = await openTabStore(browser, pageUrl);
    assert.equal(await page.title(), 'TabStore');
  } finally {
    await browser.close();
  }
});
