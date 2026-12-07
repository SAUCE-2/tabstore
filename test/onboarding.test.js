import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  S3_PROVIDERS,
  STEPS,
  detectProvider,
  nextStep,
  prevStep,
  providerById,
  stepIndex,
  summariseSetup,
} from '../src/lib/onboarding.js';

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

test('providerById returns matching preset or defaults to Cloudflare R2', () => {
  assert.equal(providerById('aws').name, 'AWS S3');
  assert.equal(providerById('b2').region, 'us-west-004');
  assert.equal(providerById('custom').id, 'custom');
  assert.equal(providerById('nonexistent'), S3_PROVIDERS[0]);
});

test('detectProvider recognises common S3 endpoints and defaults cleanly', () => {
  assert.equal(detectProvider(''), 'r2');
  assert.equal(detectProvider('https://abc123.r2.cloudflarestorage.com'), 'r2');
  assert.equal(detectProvider('https://s3.eu-west-1.amazonaws.com'), 'aws');
  assert.equal(detectProvider('https://s3.us-west-004.backblazeb2.com'), 'b2');
  assert.equal(detectProvider('https://minio.local:9000'), 'custom');
  assert.equal(detectProvider('S3.EU-WEST-1.AMAZONAWS.COM'), 'aws');
  assert.equal(detectProvider('https://s3.cn-north-1.amazonaws.com.cn'), 'aws');
});

test('detectProvider matches on the hostname, not anywhere in the URL', () => {
  assert.equal(detectProvider('https://evil.example/?r2.cloudflarestorage.com'), 'custom');
  assert.equal(detectProvider('https://amazonaws.com.evil.example'), 'custom');
  assert.equal(detectProvider('https://notbackblazeb2.com'), 'custom');
  assert.equal(detectProvider('not a url'), 'custom');
});

test('summariseSetup reflects restore preference, imports and sync state', () => {
  const defaults = summariseSetup();
  assert.equal(defaults.length, 2);
  assert.equal(defaults[0], 'Keep collections after restoring: off');
  assert.equal(defaults[1], 'Sync: off');

  const configured = summariseSetup({
    keepAfterRestore: true,
    importedTabs: 5,
    importedCollections: 1,
    syncEnabled: true,
    syncBucket: 'my-tabs',
  });
  assert.equal(configured.length, 3);
  assert.equal(configured[0], 'Keep collections after restoring: on');
  assert.equal(configured[1], 'Imported 5 tabs in 1 collection.');
  assert.equal(configured[2], 'Sync: on (my-tabs)');
  assert.equal(summariseSetup({ syncEnabled: true, syncBucket: 'my-tabs', syncEncrypted: true })[1], 'Sync: on (my-tabs, encrypted)');
  assert.equal(
    summariseSetup({ importedTabs: 3, importedCollections: 2, importedFolders: 1 })[1],
    'Imported 3 tabs in 2 collections and 1 folder.',
  );
  assert.equal(summariseSetup({ importedFolders: 2 })[1], 'Imported 2 folders.');
});
