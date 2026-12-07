import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { COMMANDS } from '../src/lib/shortcuts.js';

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

test('manifest commands match shortcuts.js and stay within Chromium suggested_key limits', async () => {
  const { commands } = await read('../src/manifest.json');
  assert.deepEqual(Object.keys(commands).sort(), Object.keys(COMMANDS).sort());
  let suggested = 0;
  for (const [name, entry] of Object.entries(commands)) {
    assert.ok(typeof entry.description === 'string' && entry.description.trim().length > 0, `${name} needs a description`);
    if (entry.suggested_key) suggested += 1;
  }
  assert.ok(suggested <= 4, `Chromium allows at most 4 suggested_key bindings, found ${suggested}`);
});

test('manifest requests local favicon permission without install-time host permissions', async () => {
  const manifest = await read('../src/manifest.json');
  assert.ok(manifest.permissions.includes('favicon'));
  assert.equal(manifest.host_permissions, undefined, 'host access stays optional and endpoint-only');
});

test('manifest declares no required data collection and optional browsingActivity for Firefox sync', async () => {
  const { browser_specific_settings: bss } = await read('../src/manifest.json');
  assert.deepEqual(bss.gecko.data_collection_permissions, {
    required: ['none'],
    optional: ['browsingActivity'],
  });
});
