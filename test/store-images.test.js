// The Chrome Web Store rejects screenshots and promo tiles that have an alpha channel or the
// wrong size. Regenerate them with `npm run store-images`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const IMAGES = {
  'screenshot-1-collections.png': [1280, 800],
  'screenshot-2-search.png': [1280, 800],
  'screenshot-3-settings.png': [1280, 800],
  'screenshot-4-dark.png': [1280, 800],
  'promo-440x280.png': [440, 280],
  'marquee-1400x560.png': [1400, 560],
};
const store = (name) => readFile(new URL(`../store/${name}`, import.meta.url));

// A PNG's header: width and height, then bit depth and colour type (2 = 8-bit RGB, no alpha).
// A tRNS chunk would add transparency back, so look for that too.
function pngInfo(png) {
  const chunks = [];
  for (let i = 8; i < png.length; i += 12 + png.readUInt32BE(i)) chunks.push(png.toString('latin1', i + 4, i + 8));
  return { size: [png.readUInt32BE(16), png.readUInt32BE(20)], depth: png[24], colourType: png[25], transparency: chunks.includes('tRNS') };
}

for (const [name, size] of Object.entries(IMAGES)) {
  test(`${name} is ${size.join('×')}, 24-bit and has no alpha`, async () => {
    assert.deepEqual(pngInfo(await store(name)), { size, depth: 8, colourType: 2, transparency: false });
  });
}

test('store icon is the extension icon', async () => {
  const [icon, source] = await Promise.all([store('icon-128.png'), readFile(new URL('../src/icons/icon-128.png', import.meta.url))]);
  assert.ok(icon.equals(source), 'copy src/icons/icon-128.png, or run npm run store-images');
});
