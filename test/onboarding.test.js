import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  S3_PROVIDERS,
  STEPS,
  SYNC_GUIDE_URL,
  detectProvider,
  nextStep,
  prevStep,
  shouldSubmitSync,
  stepIndex,
  summariseSetup,
  switchRegion,
} from '../src/lib/onboarding.js';

const provider = (id) => S3_PROVIDERS.find((p) => p.id === id);

test('step navigation stays within bounds and falls back to the first step', () => {
  assert.equal(stepIndex('preferences'), 0);
  assert.equal(stepIndex('done'), STEPS.length - 1);
  assert.equal(stepIndex('unknown'), 0);

  assert.equal(nextStep('preferences'), 'sync');
  assert.equal(nextStep('sync'), 'done');
  assert.equal(nextStep('done'), 'done');

  assert.equal(prevStep('preferences'), 'preferences');
  assert.equal(prevStep('sync'), 'preferences');
  assert.equal(prevStep('done'), 'sync');
});

test('detectProvider recognises common S3 endpoints and defaults cleanly', () => {
  assert.equal(detectProvider(''), provider('r2'));
  assert.equal(detectProvider('  '), provider('r2'));
  assert.equal(detectProvider('https://abc123.r2.cloudflarestorage.com'), provider('r2'));
  assert.equal(detectProvider('https://s3.eu-west-1.amazonaws.com'), provider('aws'));
  assert.equal(detectProvider('https://s3.us-west-004.backblazeb2.com'), provider('custom'));
  assert.equal(detectProvider('https://minio.local:9000'), provider('custom'));
  assert.equal(detectProvider('S3.EU-WEST-1.AMAZONAWS.COM'), provider('aws'));
  assert.equal(detectProvider('https://s3.cn-north-1.amazonaws.com.cn'), provider('aws'));
  assert.equal(detectProvider('https://amazonaws.com'), provider('aws'));
});

test('detectProvider matches on the hostname, not anywhere in the URL', () => {
  assert.equal(detectProvider('https://evil.example/?r2.cloudflarestorage.com'), provider('custom'));
  assert.equal(detectProvider('https://amazonaws.com.evil.example'), provider('custom'));
  assert.equal(detectProvider('https://notamazonaws.com'), provider('custom'));
  assert.equal(detectProvider('not a url'), provider('custom'));
});

test('switching provider moves the region to the new preset’s, unless one was typed', () => {
  const [r2, aws, custom] = ['r2', 'aws', 'custom'].map(provider);
  assert.equal(switchRegion('auto', r2, aws), 'us-east-1');
  assert.equal(switchRegion(' auto ', r2, aws), 'us-east-1');
  assert.equal(switchRegion('', aws, r2), 'auto');
  assert.equal(switchRegion('  ', aws, r2), 'auto');
  assert.equal(switchRegion('eu-central-1', r2, aws), 'eu-central-1');
  assert.equal(switchRegion('us-east-1', r2, custom), 'us-east-1');
});

test('summariseSetup reflects restore preference, imports and sync state', () => {
  assert.deepEqual(summariseSetup({ keepAfterRestore: false, imports: [], sync: null }), [
    'Keep collections after restoring: off',
    'Sync: off',
  ]);
  assert.deepEqual(
    summariseSetup({
      keepAfterRestore: true,
      imports: [{ tabs: 5, collections: 1, folders: 0 }],
      sync: { bucket: 'my-tabs', encrypted: false },
    }),
    ['Keep collections after restoring: on', 'Imported 5 tabs in 1 collection.', 'Sync: on (my-tabs)'],
  );
  assert.deepEqual(summariseSetup({ keepAfterRestore: false, imports: [], sync: { bucket: 'my-tabs', encrypted: true } }), [
    'Keep collections after restoring: off',
    'Sync: on (my-tabs, encrypted)',
  ]);
});

test('summariseSetup adds up every import', () => {
  const imports = [
    { tabs: 2, collections: 1, folders: 0 },
    { tabs: 1, collections: 1, folders: 1 },
  ];
  assert.equal(summariseSetup({ keepAfterRestore: false, imports, sync: null })[1], 'Imported 3 tabs in 2 collections and 1 folder.');
  assert.equal(
    summariseSetup({ keepAfterRestore: false, imports: [{ tabs: 0, collections: 0, folders: 2 }], sync: null })[1],
    'Imported 2 folders.',
  );
});

const blankSync = {
  endpoint: '',
  region: 'auto',
  bucket: '',
  folder: 'tabstore/',
  accessKeyId: '',
  secretAccessKey: '',
};

test('shouldSubmitSync skips an empty form, even after switching provider presets', () => {
  const [r2, aws] = ['r2', 'aws'].map(provider);
  assert.equal(shouldSubmitSync({ saved: blankSync, form: blankSync, provider: r2, passphrase: '', confirm: '' }), false);
  assert.equal(
    shouldSubmitSync({
      saved: blankSync,
      form: { ...blankSync, region: 'us-east-1', folder: 'other/' },
      provider: aws,
      passphrase: '',
      confirm: '',
    }),
    false,
  );
  assert.equal(
    shouldSubmitSync({
      saved: blankSync,
      form: { ...blankSync, endpoint: '   ', bucket: '  ' },
      provider: r2,
      passphrase: '',
      confirm: '',
    }),
    false,
  );
});

test('shouldSubmitSync submits when any credential or passphrase is entered', () => {
  const r2 = provider('r2');
  for (const field of ['endpoint', 'bucket', 'accessKeyId', 'secretAccessKey']) {
    assert.equal(
      shouldSubmitSync({ saved: blankSync, form: { ...blankSync, [field]: 'value' }, provider: r2, passphrase: '', confirm: '' }),
      true,
      `entering ${field} should submit`,
    );
  }
  assert.equal(shouldSubmitSync({ saved: blankSync, form: blankSync, provider: r2, passphrase: 'secret', confirm: '' }), true);
  assert.equal(shouldSubmitSync({ saved: blankSync, form: blankSync, provider: r2, passphrase: '', confirm: 'secret' }), true);
});

test('shouldSubmitSync skips unchanged saved settings and submits when edited', () => {
  const r2 = provider('r2');
  const saved = {
    endpoint: 'https://abc.r2.cloudflarestorage.com',
    region: 'auto',
    bucket: 'my-tabs',
    folder: 'tabstore/',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
  };
  assert.equal(shouldSubmitSync({ saved, form: { ...saved }, provider: r2, passphrase: '', confirm: '' }), false);
  assert.equal(
    shouldSubmitSync({ saved, form: { ...saved, folder: 'work/' }, provider: r2, passphrase: '', confirm: '' }),
    true,
  );
  assert.equal(shouldSubmitSync({ saved, form: { ...saved }, provider: r2, passphrase: 'pw', confirm: 'pw' }), true);
  assert.equal(shouldSubmitSync({ saved, form: blankSync, provider: r2, passphrase: '', confirm: '' }), false);
});

test('every provider preset links to a heading in docs/sync-setup.md', () => {
  const doc = readFileSync(new URL('../docs/sync-setup.md', import.meta.url), 'utf8');
  const slugs = new Set(
    [...doc.matchAll(/^##\s+(.+)$/gm)].map(([, heading]) =>
      `#${heading.trim().toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-')}`,
    ),
  );
  assert.match(SYNC_GUIDE_URL, /^https:\/\/.+\/docs\/sync-setup\.md$/);
  for (const preset of S3_PROVIDERS) {
    assert.ok(slugs.has(preset.guideHash), `missing heading for ${preset.id}: ${preset.guideHash}`);
  }
});
