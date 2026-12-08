import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FAVICON_SIZE,
  chromiumFaviconUrl,
  emptyFaviconCache,
  faviconSrc,
  isSafeDataFavicon,
  isWebUrl,
  lookupFavicon,
  mergeFavicons,
  pruneFavicons,
} from '../src/lib/favicons.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SVG = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiIvPg==';
const EXT = 'chrome-extension://abcdefghijklmnop/';

test('isWebUrl accepts only http and https URLs', () => {
  assert.equal(isWebUrl('https://example.com/path'), true);
  assert.equal(isWebUrl('http://127.0.0.1:8080/a'), true);
  assert.equal(isWebUrl('about:blank'), false);
  assert.equal(isWebUrl('file:///etc/hosts'), false);
  assert.equal(isWebUrl('chrome://settings'), false);
  assert.equal(isWebUrl('javascript:void(0)'), false);
  assert.equal(isWebUrl('not-a-url'), false);
  assert.equal(isWebUrl(null), false);
});

test('isSafeDataFavicon allows small image data URIs and rejects external, non-image and oversized URIs', () => {
  assert.equal(isSafeDataFavicon(PNG), true);
  assert.equal(isSafeDataFavicon(SVG), true);
  assert.equal(isSafeDataFavicon('data:image/x-icon;base64,AAAB'), true);
  assert.equal(isSafeDataFavicon('data:image/vnd.microsoft.icon;base64,AAAB'), true);
  assert.equal(isSafeDataFavicon('data:image/webp;base64,UklGRg=='), true);
  assert.equal(isSafeDataFavicon('data:image/svg+xml;charset=utf-8,<svg/>'), true);

  assert.equal(isSafeDataFavicon('https://example.com/favicon.ico'), false);
  assert.equal(isSafeDataFavicon('http://example.com/favicon.ico'), false);
  assert.equal(isSafeDataFavicon('chrome://favicon/https://example.com'), false);
  assert.equal(isSafeDataFavicon('moz-extension://abc/icon.png'), false);
  assert.equal(isSafeDataFavicon('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeDataFavicon('data:image/png;base64,'), false, 'empty payload is rejected');
  assert.equal(isSafeDataFavicon(''), false);
  assert.equal(isSafeDataFavicon(null), false);
  assert.equal(isSafeDataFavicon(`data:image/png;base64,${'A'.repeat(100)}`, 64), false, 'oversized icon is rejected');
  assert.equal(isSafeDataFavicon(PNG, PNG.length), true, 'an icon of exactly the limit is accepted');
  assert.equal(isSafeDataFavicon(PNG, PNG.length - 1), false);
});

test('chromiumFaviconUrl builds the local MV3 _favicon endpoint for web URLs only', () => {
  assert.equal(
    chromiumFaviconUrl('https://example.com/docs?a=1', EXT),
    `${EXT}_favicon/?pageUrl=https%3A%2F%2Fexample.com%2Fdocs%3Fa%3D1&size=${FAVICON_SIZE}`,
  );
  assert.equal(chromiumFaviconUrl('about:blank', EXT), null);
  assert.equal(chromiumFaviconUrl('file:///etc/hosts', EXT), null);
});

test('faviconSrc resolves local sources without ever returning an external URL', () => {
  // Chromium uses its local _favicon cache for web URLs and ignores external http(s) liveFavIconUrl.
  assert.equal(
    faviconSrc('https://example.com/', {
      isFirefox: false,
      extensionUrl: EXT,
      liveFavIconUrl: 'https://example.com/favicon.ico',
    }),
    `${EXT}_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F&size=${FAVICON_SIZE}`,
  );
  // Chromium falls back to null for non-web URLs.
  assert.equal(faviconSrc('about:blank', { isFirefox: false, extensionUrl: EXT }), null);
  // A safe live data URI is used directly on either browser.
  assert.equal(
    faviconSrc('https://example.com/', { isFirefox: true, liveFavIconUrl: PNG }),
    PNG,
  );
  // Firefox ignores external http(s) liveFavIconUrl and falls back to the local cache or null.
  const cache = mergeFavicons(emptyFaviconCache(), [{ url: 'https://example.com/', favIconUrl: SVG }]);
  assert.equal(
    faviconSrc('https://example.com/', {
      isFirefox: true,
      extensionUrl: 'moz-extension://abc/',
      liveFavIconUrl: 'https://example.com/favicon.ico',
      cache,
    }),
    SVG,
  );
  assert.equal(
    faviconSrc('https://uncached.test/', {
      isFirefox: true,
      extensionUrl: 'moz-extension://abc/',
      cache,
    }),
    null,
  );
  // The Firefox popup has no cache: only a live icon shows.
  assert.equal(faviconSrc('https://example.com/', { isFirefox: true, extensionUrl: 'moz-extension://abc/' }), null);
});

test('mergeFavicons deduplicates identical icons, ignores unsafe URLs and respects bounds', () => {
  const start = emptyFaviconCache();
  // Unsaveable inputs leave the cache reference unchanged.
  const same = mergeFavicons(start, [
    { url: 'https://a.test/', favIconUrl: 'https://a.test/favicon.ico' },
    { url: 'about:blank', favIconUrl: PNG },
    { url: 'https://b.test/', favIconUrl: '' },
  ]);
  assert.equal(same, start);

  // Two URLs sharing one icon store the data URI only once.
  const merged = mergeFavicons(start, [
    { url: 'https://a.test/1', favIconUrl: PNG },
    { url: 'https://a.test/2', favIconUrl: PNG },
    { url: 'https://b.test/', favIconUrl: SVG },
  ]);
  assert.equal(Object.keys(merged.byUrl).length, 3);
  assert.equal(Object.keys(merged.icons).length, 2);
  assert.equal(lookupFavicon(merged, 'https://a.test/1'), PNG);
  assert.equal(lookupFavicon(merged, 'https://a.test/2'), PNG);
  assert.equal(lookupFavicon(merged, 'https://b.test/'), SVG);

  // Updating a URL's icon replaces it and drops the orphaned icon.
  const replaced = mergeFavicons(merged, [{ url: 'https://b.test/', favIconUrl: PNG }]);
  assert.equal(Object.keys(replaced.icons).length, 1);
  assert.equal(lookupFavicon(replaced, 'https://b.test/'), PNG);

  // Bounds stop new unique icons while still allowing reuse of an already-cached icon.
  const bounded = mergeFavicons(
    emptyFaviconCache(),
    [
      { url: 'https://one.test/', favIconUrl: PNG },
      { url: 'https://two.test/', favIconUrl: SVG },
      { url: 'https://three.test/', favIconUrl: PNG },
    ],
    { maxIcons: 1 },
  );
  assert.equal(lookupFavicon(bounded, 'https://one.test/'), PNG);
  assert.equal(lookupFavicon(bounded, 'https://two.test/'), null, 'second unique icon skipped at maxIcons');
  assert.equal(lookupFavicon(bounded, 'https://three.test/'), PNG, 'reusing cached icon is free');

  const byteBounded = mergeFavicons(
    emptyFaviconCache(),
    [
      { url: 'https://one.test/', favIconUrl: PNG },
      { url: 'https://two.test/', favIconUrl: SVG },
    ],
    { maxTotalBytes: PNG.length + 10 },
  );
  assert.equal(lookupFavicon(byteBounded, 'https://one.test/'), PNG);
  assert.equal(lookupFavicon(byteBounded, 'https://two.test/'), null);
  const exactlyFull = mergeFavicons(emptyFaviconCache(), [{ url: 'https://one.test/', favIconUrl: PNG }], { maxTotalBytes: PNG.length });
  assert.equal(lookupFavicon(exactlyFull, 'https://one.test/'), PNG, 'an icon that exactly fills the cache fits');
  const full = mergeFavicons(exactlyFull, [{ url: 'https://two.test/', favIconUrl: SVG }], { maxTotalBytes: PNG.length + SVG.length - 1 });
  assert.equal(full, exactlyFull, 'icons already cached count towards the limit');
});

test('mergeFavicons changes nothing when the icons are already cached, and starts a cache when there is none', () => {
  const tabs = [{ url: 'https://a.test/', favIconUrl: PNG }];
  const cache = mergeFavicons(emptyFaviconCache(), tabs);
  assert.equal(mergeFavicons(cache, tabs), cache);
  assert.deepEqual(mergeFavicons(undefined, [{ url: 'about:blank', favIconUrl: PNG }]), emptyFaviconCache());
  assert.equal(lookupFavicon(mergeFavicons(undefined, tabs), 'https://a.test/'), PNG);
});

test('pruneFavicons drops deleted URLs and unreferenced icon data', () => {
  const cache = mergeFavicons(emptyFaviconCache(), [
    { url: 'https://a.test/1', favIconUrl: PNG },
    { url: 'https://a.test/2', favIconUrl: PNG },
    { url: 'https://b.test/', favIconUrl: SVG },
  ]);

  // Keeping every URL returns the exact same reference.
  const unchanged = pruneFavicons(cache, ['https://a.test/1', 'https://a.test/2', 'https://b.test/']);
  assert.equal(unchanged, cache);

  // Dropping one of two URLs that share PNG keeps PNG; dropping b.test drops SVG.
  const partial = pruneFavicons(cache, ['https://a.test/1']);
  assert.equal(lookupFavicon(partial, 'https://a.test/1'), PNG);
  assert.equal(lookupFavicon(partial, 'https://a.test/2'), null);
  assert.equal(lookupFavicon(partial, 'https://b.test/'), null);
  assert.equal(Object.keys(partial.icons).length, 1);

  // Dropping a URL whose icon another URL still uses keeps every icon but not the URL.
  const shared = pruneFavicons(cache, ['https://a.test/1', 'https://b.test/']);
  assert.notEqual(shared, cache);
  assert.equal(lookupFavicon(shared, 'https://a.test/2'), null);
  assert.equal(lookupFavicon(shared, 'https://b.test/'), SVG);

  // Dropping all URLs empties both maps.
  const empty = pruneFavicons(partial, []);
  assert.deepEqual(empty, emptyFaviconCache());
});

test('pruneFavicons also drops unsafe and unreferenced icons of kept URLs', () => {
  const cache = {
    byUrl: { 'https://a.test/': 'ok', 'https://b.test/': 'bad' },
    icons: { ok: PNG, bad: 'https://evil.test/track.png', orphan: SVG },
  };
  const pruned = pruneFavicons(cache, ['https://a.test/', 'https://b.test/']);
  assert.deepEqual(Object.keys(pruned.byUrl), ['https://a.test/']);
  assert.deepEqual(Object.values(pruned.icons), [PNG]);
  const orphaned = { byUrl: { 'https://a.test/': 'ok' }, icons: { ok: PNG, orphan: SVG } };
  assert.deepEqual(Object.values(pruneFavicons(orphaned, ['https://a.test/']).icons), [PNG]);
});

test('lookupFavicon guards against prototype keys and corrupt cache entries', () => {
  const corrupt = {
    byUrl: { 'https://a.test/': 'toString', 'https://b.test/': 'bad' },
    icons: { bad: 'https://evil.test/track.png' },
  };
  assert.equal(lookupFavicon(corrupt, 'https://a.test/'), null);
  assert.equal(lookupFavicon(corrupt, 'https://b.test/'), null);
  assert.equal(lookupFavicon(corrupt, 'https://c.test/'), null);
});
