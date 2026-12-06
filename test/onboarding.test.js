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
  assert.equal(stepIndex('welcome'), 0);
  assert.equal(stepIndex('done'), STEPS.length - 1);
  assert.equal(stepIndex('unknown'), 0);

  assert.equal(nextStep('welcome'), 'preferences');
  assert.equal(nextStep('preferences'), 'sync');
  assert.equal(nextStep('sync'), 'done');
  assert.equal(nextStep('done'), 'done');

  assert.equal(prevStep('welcome'), 'welcome');
  assert.equal(prevStep('preferences'), 'welcome');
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
});

test('summariseSetup reflects restore preference, imports and sync state', () => {
  const defaults = summariseSetup();
  assert.equal(defaults.length, 2);
  assert.match(defaults[0], /removes it once opened/);
  assert.match(defaults[1], /sync is off/);

  const configured = summariseSetup({
    keepAfterRestore: true,
    importedTabs: 5,
    importedCollections: 1,
    syncEnabled: true,
    syncBucket: 'my-tabs',
  });
  assert.equal(configured.length, 3);
  assert.match(configured[0], /keeps it saved/);
  assert.equal(configured[1], 'Imported 5 tabs in 1 collection.');
  assert.match(configured[2], /my-tabs/);
});
