import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDate } from '../src/lib/format.js';
import {
  encryptionView,
  firstSyncMessage,
  passphraseMismatch,
  passphraseProblem,
  readSyncForm,
  syncStatusMessage,
} from '../src/lib/sync-form.js';

test('readSyncForm trims the bucket settings and reads a blank region as the provider’s', () => {
  const form = {
    enabled: true,
    endpoint: ' https://s3.test ',
    region: '  ',
    bucket: ' tabs ',
    folder: ' tabstore/ ',
    accessKeyId: ' key ',
    secretAccessKey: ' secret ',
    intervalMinutes: '30',
  };
  assert.deepEqual(readSyncForm(form, { region: 'auto' }), {
    endpoint: 'https://s3.test',
    region: 'auto',
    bucket: 'tabs',
    folder: 'tabstore/',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
  });
  assert.equal(readSyncForm({ ...form, region: ' eu-west-1 ' }, { region: 'auto' }).region, 'eu-west-1');
});

test('the sync status says it is syncing, then any error, then any conflicts, then when it last synced', () => {
  const lastSyncAt = Date.UTC(2024, 0, 2, 3, 4);
  const idle = { state: 'idle', lastSyncAt: null, error: null };
  assert.deepEqual(syncStatusMessage(idle, {}), { text: '', isError: false });
  assert.deepEqual(syncStatusMessage({ ...idle, lastSyncAt }, {}), { text: `Last synced ${formatDate(lastSyncAt)}.`, isError: false });
  assert.deepEqual(syncStatusMessage({ ...idle, lastSyncAt }, { 'list:a': {} }), { text: '1 sync conflict.', isError: true });
  assert.deepEqual(syncStatusMessage({ ...idle, lastSyncAt }, { 'list:a': {}, 'folder:b': {} }), { text: '2 sync conflicts.', isError: true });
  assert.deepEqual(syncStatusMessage({ state: 'error', lastSyncAt, error: 'Forbidden' }, { 'list:a': {} }), {
    text: 'Sync error: Forbidden',
    isError: true,
  });
  assert.deepEqual(syncStatusMessage({ state: 'syncing', lastSyncAt, error: null }, { 'list:a': {} }), { text: 'Syncing…', isError: false });
});

test('the first sync after setup says whether it worked', () => {
  assert.deepEqual(firstSyncMessage({ ok: true, lastSyncAt: 1 }), { text: 'Sync enabled and up to date.', isError: false });
  assert.deepEqual(firstSyncMessage({ ok: false, error: 'Forbidden' }), { text: 'Sync error: Forbidden', isError: true });
  assert.deepEqual(firstSyncMessage({ skipped: true }), { text: 'Saved.', isError: false });
});

test('a new passphrase must be typed the same twice', () => {
  assert.equal(passphraseMismatch('', ''), '');
  assert.equal(passphraseMismatch('correct horse', 'correct horse'), '');
  assert.equal(passphraseMismatch('correct horse', 'not the same'), 'The passphrases don’t match.');
  assert.equal(passphraseMismatch('', 'stray'), 'The passphrases don’t match.');
});

test('Options needs a passphrase, and the same one twice when it asks for it twice', () => {
  assert.equal(passphraseProblem('', '', true), 'Enter a passphrase.');
  assert.equal(passphraseProblem('', '', false), 'Enter a passphrase.');
  assert.equal(passphraseProblem('correct horse', 'not the same', true), 'The passphrases don’t match.');
  assert.equal(passphraseProblem('correct horse', 'correct horse', true), '');
  assert.equal(passphraseProblem('correct horse', '', false), '');
});

const encrypting = {
  askPassphrase: true,
  askConfirm: true,
  canChooseSession: true,
  holdsKey: false,
  submitLabel: 'Encrypt',
  progress: 'Encrypting…',
};

test('the Encryption form asks for a new passphrase twice, an existing one once, and none once unlocked', () => {
  assert.deepEqual(encryptionView(null), { message: { text: '', isError: false }, ...encrypting });
  assert.deepEqual(encryptionView({ encrypted: false, unlocked: false, untilBrowserCloses: false }), {
    message: { text: 'Not encrypted', isError: false },
    ...encrypting,
  });
  assert.deepEqual(encryptionView({ encrypted: true, unlocked: false, untilBrowserCloses: false }), {
    message: { text: 'Encrypted, locked', isError: false },
    askPassphrase: true,
    askConfirm: false,
    canChooseSession: true,
    holdsKey: false,
    submitLabel: 'Unlock',
    progress: 'Unlocking…',
  });
  assert.deepEqual(encryptionView({ encrypted: true, unlocked: true, untilBrowserCloses: true }), {
    message: { text: 'Encrypted', isError: false },
    askPassphrase: false,
    askConfirm: false,
    canChooseSession: true,
    holdsKey: true,
    submitLabel: 'Unlock',
    progress: 'Unlocking…',
  });
});

test('the Encryption form shows only the error when the check fails', () => {
  assert.deepEqual(encryptionView({ error: 'Forbidden' }), {
    message: { text: 'Couldn’t check encryption: Forbidden', isError: true },
    ...encrypting,
    askPassphrase: false,
    canChooseSession: false,
  });
});
