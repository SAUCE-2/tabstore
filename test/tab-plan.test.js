import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discardStep, findPageTab, pageAddress, tabsMatchingPrivacy } from '../src/lib/tab-plan.js';

test('pageAddress puts the search in the query and the collection in the hash', () => {
  const base = 'chrome-extension://x/tabstore.html';
  assert.equal(pageAddress(base), base);
  assert.equal(pageAddress(base, {}), base);
  assert.equal(pageAddress(base, { collectionId: 'c1' }), `${base}#c1`);
  assert.equal(pageAddress(base, { search: 'a b&c' }), `${base}?search=a+b%26c`);
  assert.equal(pageAddress(base, { search: '' }), `${base}?search=`);
  assert.equal(pageAddress(base, { search: 'x', collectionId: 'c1' }), `${base}?search=x#c1`);
});

test('discardStep waits for the first navigation to commit, then discards a tab still in the background', () => {
  assert.equal(discardStep({ url: '', active: false }), 'wait');
  assert.equal(discardStep({ url: 'about:blank', active: false }), 'wait');
  assert.equal(discardStep({ url: 'https://a.test/', active: false }), 'discard');
  assert.equal(discardStep({ url: 'https://a.test/', active: true }), 'skip');
  assert.equal(discardStep({ url: '', active: true }), 'skip');
  assert.equal(discardStep({ url: 'https://a.test/', active: false, discarded: true }), 'skip');
});

test('findPageTab matches committed, pendingUrl, and tracked about:blank TabStore tabs', () => {
  const base = 'moz-extension://x/tabstore.html';
  assert.equal(findPageTab([{ id: 1, url: 'https://a.test/' }, { id: 2, url: `${base}#c1` }], base)?.id, 2);
  assert.equal(findPageTab([{ id: 1, url: '', pendingUrl: `${base}#c1` }], base)?.id, 1);
  assert.equal(findPageTab([{ id: 1, url: 'about:blank' }], base), undefined);
  assert.equal(findPageTab([{ id: 1, url: 'about:blank' }], base, new Set([1]))?.id, 1);
  assert.equal(findPageTab([{ id: 1, url: '' }], base, new Set([1]))?.id, 1);
  assert.equal(findPageTab([{ id: 1, url: 'https://a.test/' }], base, new Set([1])), undefined);
});

test('tabsMatchingPrivacy keeps only tabs matching the windowId tab, or the active tab when none is given', () => {
  const normal = { id: 1, windowId: 101, incognito: false, active: false };
  const normalActive = { id: 2, windowId: 102, incognito: false, active: true };
  const priv = { id: 3, windowId: 103, incognito: true, active: false };
  const privActive = { id: 4, windowId: 104, incognito: true, active: true };
  const unspecified = { id: 5, windowId: 105, active: false };

  assert.deepEqual(
    tabsMatchingPrivacy([normal, normalActive, priv]).map((t) => t.id),
    [1, 2],
  );
  assert.deepEqual(
    tabsMatchingPrivacy([normal, priv, privActive]).map((t) => t.id),
    [3, 4],
  );
  assert.deepEqual(
    tabsMatchingPrivacy([normal, normalActive, priv], 103).map((t) => t.id),
    [3],
    'uses the windowId tab’s privacy state even when another tab is active',
  );
  assert.deepEqual(
    tabsMatchingPrivacy([normal, priv, unspecified]).map((t) => t.id),
    [1, 5],
    'defaults to normal tabs when no tab is active',
  );
  assert.deepEqual(tabsMatchingPrivacy([]), []);
});
