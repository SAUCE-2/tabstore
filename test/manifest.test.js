import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));

test('manifest version matches package.json, so release-please bumped both', async () => {
  const [pkg, manifest] = await Promise.all([read('../package.json'), read('../src/manifest.json')]);
  assert.equal(manifest.version, pkg.version);
});

test('manifest declares a background entry for both browsers', async () => {
  const { background } = await read('../src/manifest.json');
  assert.ok(background.service_worker, 'Chromium needs service_worker');
  assert.deepEqual(background.scripts, [background.service_worker], 'Firefox needs scripts');
});

test('manifest description fits the 132-character store summary', async () => {
  const { description } = await read('../src/manifest.json');
  assert.ok(description.length <= 132, `${description.length} characters`);
});

test('package.json description matches the manifest, so the two never drift', async () => {
  const [pkg, manifest] = await Promise.all([read('../package.json'), read('../src/manifest.json')]);
  assert.equal(pkg.description, manifest.description);
});
