// Pure decisions behind the S3 sync settings on the Options and setup pages: reading the form,
// checking a passphrase, and what the sync and encryption status lines say.

import { failure, formatDate, info, plural } from './format.js';

const BUCKET_FIELDS = ['endpoint', 'region', 'bucket', 'folder', 'accessKeyId', 'secretAccessKey'];

// The bucket settings typed into a sync form, trimmed, with a blank region read as the provider's.
export function readSyncForm(form, provider) {
  const config = Object.fromEntries(BUCKET_FIELDS.map((field) => [field, form[field].trim()]));
  return { ...config, region: config.region || provider.region };
}

const syncError = (error) => failure(`Sync error: ${error}`);

export function syncStatusMessage(status, conflicts) {
  const conflictCount = Object.keys(conflicts).length;
  if (status.state === 'syncing') return info('Syncing…');
  if (status.error) return syncError(status.error);
  if (conflictCount) return failure(`${plural(conflictCount, 'sync conflict')}.`);
  return info(status.lastSyncAt ? `Last synced ${formatDate(status.lastSyncAt)}.` : '');
}

// `result` is what syncNow resolved to.
export function firstSyncMessage(result) {
  if (result.error) return syncError(result.error);
  return info(result.ok ? 'Sync enabled and up to date.' : 'Saved.');
}

export const passphraseMismatch = (passphrase, confirm) => (passphrase === confirm ? '' : 'The passphrases don’t match.');

// `askConfirm` is whether the form asks for the passphrase twice (encryptionView).
export function passphraseProblem(passphrase, confirm, askConfirm) {
  if (!passphrase) return 'Enter a passphrase.';
  return askConfirm ? passphraseMismatch(passphrase, confirm) : '';
}

const encryptionLabel = ({ encrypted, unlocked }) => {
  if (unlocked) return 'Encrypted';
  return encrypted ? 'Encrypted, locked' : 'Not encrypted';
};

// What the Encryption form in Options shows. `status` is what getEncryptionStatus resolved to,
// { error } when it failed, or null before it has been checked. Encrypting a folder asks for the
// passphrase twice, unlocking it once; this browser holds the key once it is unlocked.
export function encryptionView(status) {
  const { encrypted = false, unlocked = false, error } = { ...status };
  return {
    message: error ? failure(`Couldn’t check encryption: ${error}`) : info(status ? encryptionLabel(status) : ''),
    askPassphrase: !unlocked && !error,
    askConfirm: !encrypted,
    canChooseSession: !error,
    holdsKey: unlocked,
    submitLabel: encrypted ? 'Unlock' : 'Encrypt',
    progress: encrypted ? 'Unlocking…' : 'Encrypting…',
  };
}
