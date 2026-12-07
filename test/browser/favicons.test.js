// Privacy-first favicons on the TabStore page and action popup: local-only rendering, zero
// network requests, SVG fallback for non-web/missing/broken icons and Firefox cache pruning.
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { inExtension, kind, launch, openTabStore, until } from './harness.js';

// 1x1 red PNG and simple 16x16 SVG icon for local test pages.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#0e7490"/></svg>';

async function startIconSite() {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/icon.png') {
      res.setHeader('content-type', 'image/png');
      res.end(PNG);
      return;
    }
    if (req.url === '/icon.svg') {
      res.setHeader('content-type', 'image/svg+xml');
      res.end(SVG);
      return;
    }
    if (req.url === '/with-icon') {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><link rel="icon" href="/icon.png"><title>With PNG</title><p>png</p>');
      return;
    }
    if (req.url === '/with-svg') {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><link rel="icon" type="image/svg+xml" href="/icon.svg"><title>With SVG</title><p>svg</p>');
      return;
    }
    if (req.url === '/no-icon') {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><title>No Icon</title><p>none</p>');
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { url: (path) => `${base}/${path}`, requests, close: () => server.close() };
}

async function setup(t) {
  const env = await launch();
  const site = await startIconSite();
  t.after(async () => {
    await env.browser.close();
    site.close();
  });
  const control = await openTabStore(env.browser, env.pageUrl);
  for (const page of await env.browser.pages()) if (page !== control) await page.close();
  return { ...env, site, control };
}

function openLoadedWindow(control, urls, expectFaviconUrls = []) {
  return inExtension(
    control,
    async ({ api }, { urls, expectFaviconUrls }) => {
      const { id } = await api.windows.create({ url: urls });
      for (let i = 0; i < 120; i++) {
        const tabs = await api.tabs.query({ windowId: id });
        const pagesReady =
          tabs.length === urls.length &&
          tabs.every((t, idx) => t.url === urls[idx] && t.status === 'complete' && t.title && !t.title.startsWith('http'));
        const iconsReady = expectFaviconUrls.every((u) => Boolean(tabs.find((t) => t.url === u)?.favIconUrl));
        if (pagesReady && iconsReady) {
          // Give the browser a moment to flush the favicon into its local cache.
          await new Promise((r) => setTimeout(r, 150));
          return id;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return id;
    },
    { urls, expectFaviconUrls },
  );
}

async function navigateReady(page, url) {
  for (let attempt = 1; ; attempt++) {
    page.goto(url).catch(() => {});
    try {
      await page.waitForSelector('html[data-ready]', { timeout: 10_000 });
      return page;
    } catch (error) {
      if (attempt === 5) throw error;
      await new Promise((r) => setTimeout(r, 100 * attempt));
    }
  }
}

describe('Favicons', { concurrency: Math.min(3, availableParallelism()) }, () => {
  test('saved tabs render local favicons with zero network requests and never store icons inside collection records', async (t) => {
    const { browser, pageUrl, control, site } = await setup(t);
    const urls = [site.url('with-icon'), site.url('with-svg'), site.url('no-icon')];
    const win = await openLoadedWindow(control, urls, [site.url('with-icon'), site.url('with-svg')]);

    await inExtension(control, ({ actions }, id) => actions.saveWindow(id), win);
    const collections = await inExtension(control, ({ store }) => store.getCollections());
    assert.equal(collections.length, 1);
    for (const tab of collections[0].tabs) {
      assert.deepEqual(Object.keys(tab).sort(), ['id', 'title', 'url'], 'saved collection tabs stay lean and sync-safe');
    }

    // Clear all requests recorded while loading the real web pages; rendering TabStore must make none.
    site.requests.length = 0;

    const page = await openTabStore(browser, pageUrl);
    await page.waitForSelector('.collection .tabs li');

    const rows = () =>
      page.$$eval('.collection .tabs li', (els) =>
        els.map((li) => {
          const img = li.querySelector('.favicon-img');
          const fallback = li.querySelector('.favicon-fallback');
          return {
            title: li.querySelector('.open').textContent,
            imgHidden: img.hidden,
            src: img.getAttribute('src'),
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            fallbackHidden: fallback.hasAttribute('hidden'),
          };
        }),
      );

    await until(async () => (await rows()).every((r) => r.imgHidden || (r.complete && r.naturalWidth > 0)), 'favicon images to load');
    const rendered = await rows();

    // Never request favicons over HTTP(S).
    assert.deepEqual(site.requests, [], 'rendering TabStore makes zero network requests');
    for (const r of rendered) {
      assert.ok(!r.src || !/^https?:/i.test(r.src), `favicon src must never be http(s): ${r.src}`);
    }

    if (kind === 'firefox') {
      assert.equal(rendered[0].imgHidden, false);
      assert.match(rendered[0].src, /^data:image\//);
      assert.equal(rendered[0].fallbackHidden, true);

      assert.equal(rendered[1].imgHidden, false);
      assert.match(rendered[1].src, /^data:image\//);
      assert.equal(rendered[1].fallbackHidden, true);

      assert.equal(rendered[2].imgHidden, true);
      assert.equal(rendered[2].src, null);
      assert.equal(rendered[2].fallbackHidden, false);

      // Deleting the collection prunes the local-only favicon cache.
      await inExtension(control, ({ store }, id) => store.deleteCollections([id]), collections[0].id);
      const after = await inExtension(control, ({ store }) => store.getFavicons());
      assert.deepEqual(after, { byUrl: {}, icons: {} });
    } else {
      for (const r of rendered) {
        assert.equal(r.imgHidden, false);
        assert.match(r.src, /^chrome-extension:\/\/[^/]+\/_favicon\/\?pageUrl=/);
        assert.ok(r.naturalWidth > 0);
        assert.equal(r.fallbackHidden, true);
      }
    }
  });

  test('non-web URLs and broken favicon images fall back to the monochrome SVG globe', async (t) => {
    const { control } = await setup(t);
    await inExtension(
      control,
      async ({ store }) => {
        const { newCollection } = await import('/lib/collections.js');
        await store.putCollections([
          newCollection([
            { url: 'about:blank', title: 'Blank' },
            { url: 'file:///etc/hosts', title: 'Hosts' },
            { url: 'https://example.test/', title: 'Example' },
          ]),
        ]);
      },
    );
    await control.waitForSelector('.collection .tabs li');

    const states = await control.$$eval('.collection .tabs li', (els) =>
      els.map((li) => ({
        title: li.querySelector('.open').textContent,
        imgHidden: li.querySelector('.favicon-img').hidden,
        src: li.querySelector('.favicon-img').getAttribute('src'),
        fallbackHidden: li.querySelector('.favicon-fallback').hasAttribute('hidden'),
      })),
    );

    // Non-web URLs always show the inline SVG globe fallback with no img src.
    for (const row of states.slice(0, 2)) {
      assert.equal(row.imgHidden, true, row.title);
      assert.equal(row.src, null, row.title);
      assert.equal(row.fallbackHidden, false, row.title);
    }

    // Simulating an image load error cleanly switches to the fallback SVG.
    if (kind === 'firefox') {
      await inExtension(control, async ({ api }) => {
        await api.storage.local.set({
          favicons: {
            byUrl: { 'https://example.test/': 'broken' },
            icons: { broken: 'data:image/png;base64,not-valid-png' },
          },
        });
      });
    } else {
      await control.$eval('.collection .tabs li:nth-child(3) .favicon-img', (img) => {
        img.dispatchEvent(new Event('error'));
      });
    }

    await until(async () => {
      const third = await control.$eval('.collection .tabs li:nth-child(3)', (li) => ({
        imgHidden: li.querySelector('.favicon-img').hidden,
        src: li.querySelector('.favicon-img').getAttribute('src'),
        fallbackHidden: li.querySelector('.favicon-fallback').hasAttribute('hidden'),
      }));
      return third.imgHidden && third.src === null && !third.fallbackHidden;
    }, 'broken favicon to fall back to the globe SVG');
  });

  test('the action popup renders local favicons for open tabs with zero network requests', async (t) => {
    const { browser, popupUrl, control, site } = await setup(t);
    const popup = await browser.newPage();
    const urls = [site.url('with-icon'), site.url('no-icon')];
    const win = await openLoadedWindow(control, urls, [site.url('with-icon')]);

    // Clear requests from loading the tabs; opening the popup must make zero network requests.
    site.requests.length = 0;
    await navigateReady(popup, `${popupUrl}?windowId=${win}`);

    const rows = () =>
      popup.$$eval('#tab-list li', (els) =>
        els.map((li) => {
          const img = li.querySelector('.favicon-img');
          const fallback = li.querySelector('.favicon-fallback');
          return {
            title: li.querySelector('.popup-tab-title').textContent,
            imgHidden: img.hidden,
            src: img.getAttribute('src'),
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            fallbackHidden: fallback.hasAttribute('hidden'),
          };
        }),
      );

    await until(async () => (await rows()).every((r) => r.imgHidden || (r.complete && r.naturalWidth > 0)), 'popup favicons to load');
    const rendered = await rows();

    assert.deepEqual(site.requests, [], 'rendering the popup makes zero network requests');
    for (const r of rendered) {
      assert.ok(!r.src || !/^https?:/i.test(r.src), `popup favicon src must never be http(s): ${r.src}`);
    }

    if (kind === 'firefox') {
      assert.equal(rendered[0].imgHidden, false);
      assert.match(rendered[0].src, /^data:image\//);
      assert.equal(rendered[0].fallbackHidden, true);

      assert.equal(rendered[1].imgHidden, true);
      assert.equal(rendered[1].src, null);
      assert.equal(rendered[1].fallbackHidden, false);
    } else {
      for (const r of rendered) {
        assert.equal(r.imgHidden, false);
        assert.match(r.src, /^chrome-extension:\/\/[^/]+\/_favicon\/\?pageUrl=/);
        assert.ok(r.naturalWidth > 0);
        assert.equal(r.fallbackHidden, true);
      }
    }
  });
});
