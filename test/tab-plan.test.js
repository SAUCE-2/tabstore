import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discardStep, pageAddress } from '../src/lib/tab-plan.js';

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
