import { isFirefox, privateWindowNeedsPermission } from './lib/actions.js';
import { exportText, importText } from './lib/collections.js';
import { endpointOrigin } from './lib/s3.js';
import { shortcutSettingsHint } from './lib/shortcuts.js';
import { api, getCollections, getSettings, onStorageChanged, putCollections, updateSettings } from './lib/store.js';
import {
  SYNC_CONFIG_KEY,
  SYNC_CONFLICTS_KEY,
  SYNC_STATUS_KEY,
  forgetPassphrase,
  getEncryptionStatus,
  getSyncConfig,
  getSyncConflicts,
  getSyncStatus,
  isConfigured,
  requestEndpointPermission,
  saveSyncConfig,
  setKeyUntilBrowserCloses,
  enterPassphrase,
  syncNow,
  testSyncConnection,
} from './lib/sync.js';

const $ = (selector) => document.querySelector(selector);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function renderSettings(settings) {
  $('#use-action-popup').checked = settings.useActionPopup;
  $('#keep-after-restore').checked = settings.keepAfterRestore;
  $('#discard-restored-tabs').checked = settings.discardRestoredTabs;
  $('#restore-target').value = settings.restoreTarget;
  $('#focus-clicked-tab').value = settings.focusClickedTab ? 'foreground' : 'background';
  $('#excluded-sites').replaceChildren(
    ...settings.excludedSites.map((site) => {
      const li = document.createElement('li');
      const remove = $('#remove-site').content.firstElementChild.cloneNode(true);
      remove.dataset.site = site;
      remove.title = remove.ariaLabel = `Remove ${site}`;
      li.append(site, remove);
      return li;
    }),
  );
  $('#no-excluded-sites').hidden = settings.excludedSites.length > 0;
}

$('#excluded-sites').addEventListener('click', async (event) => {
  const site = event.target.closest('[data-site]')?.dataset.site;
  if (site) await updateSettings((s) => ({ excludedSites: s.excludedSites.filter((x) => x !== site) }));
});

$('#use-action-popup').addEventListener('change', (event) => {
  const useActionPopup = event.target.checked;
  updateSettings(() => ({ useActionPopup }));
});

$('#keep-after-restore').addEventListener('change', (event) => {
  const keepAfterRestore = event.target.checked;
  updateSettings(() => ({ keepAfterRestore }));
});

$('#discard-restored-tabs').addEventListener('change', (event) => {
  const discardRestoredTabs = event.target.checked;
  updateSettings(() => ({ discardRestoredTabs }));
});

$('#restore-target').addEventListener('change', (event) => {
  const restoreTarget = event.target.value;
  updateSettings(() => ({ restoreTarget }));
});

$('#focus-clicked-tab').addEventListener('change', (event) => {
  const focusClickedTab = event.target.value === 'foreground';
  updateSettings(() => ({ focusClickedTab }));
});

$('#export').addEventListener('click', async () => {
  const url = URL.createObjectURL(new Blob([exportText(await getCollections())], { type: 'text/plain' }));
  const link = Object.assign(document.createElement('a'), {
    href: url,
    download: `tabstore-${new Date().toISOString().slice(0, 10)}.txt`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

async function importFrom(text) {
  const imported = importText(text);
  await putCollections(imported);
  const tabs = imported.reduce((sum, c) => sum + c.tabs.length, 0);
  $('#import-result').textContent = `Imported ${plural(tabs, 'tab')} in ${plural(imported.length, 'collection')}.`;
}

$('#import').addEventListener('click', async () => {
  await importFrom($('#import-text').value);
  $('#import-text').value = '';
});

$('#import-file').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  if (file) await importFrom(await file.text());
  event.target.value = '';
});

function readSyncForm() {
  return {
    enabled: $('#sync-enabled').checked,
    endpoint: $('#sync-endpoint').value.trim(),
    region: $('#sync-region').value.trim() || 'auto',
    bucket: $('#sync-bucket').value.trim(),
    folder: $('#sync-folder').value.trim(),
    accessKeyId: $('#sync-access-key').value.trim(),
    secretAccessKey: $('#sync-secret-key').value.trim(),
    intervalMinutes: Number($('#sync-interval').value) || 15,
  };
}

function renderSyncConfig(config) {
  $('#sync-enabled').checked = config.enabled;
  $('#sync-endpoint').value = config.endpoint;
  $('#sync-region').value = config.region;
  $('#sync-bucket').value = config.bucket;
  $('#sync-folder').value = config.folder;
  $('#sync-access-key').value = config.accessKeyId;
  $('#sync-secret-key').value = config.secretAccessKey;
  $('#sync-interval').value = String(config.intervalMinutes);
  $('#sync-now').disabled = !config.enabled || !isConfigured(config);
}

function setSyncMessage(text, isError = false) {
  const el = $('#sync-status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function renderSyncStatus(status, conflicts) {
  const conflictCount = Object.keys(conflicts).length;
  if (status.state === 'syncing') {
    setSyncMessage('Syncing…');
  } else if (status.state === 'error' && status.error) {
    setSyncMessage(`Sync error: ${status.error}`, true);
  } else if (conflictCount) {
    setSyncMessage(`${plural(conflictCount, 'sync conflict')}.`, true);
  } else if (status.lastSyncAt) {
    setSyncMessage(`Last synced ${dateFormat.format(status.lastSyncAt)}.`);
  } else {
    setSyncMessage('');
  }
}

async function validateAndRequestPermission(config) {
  if (!isConfigured(config)) {
    setSyncMessage('Enter an endpoint, bucket, access key ID and secret access key.', true);
    return false;
  }
  let origin;
  try {
    origin = endpointOrigin(config.endpoint);
  } catch (error) {
    setSyncMessage(error.message, true);
    return false;
  }
  const granted = await requestEndpointPermission(config.endpoint);
  if (!granted) {
    setSyncMessage(`Permission for ${origin} was not granted.`, true);
    return false;
  }
  return true;
}

$('#sync-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const config = readSyncForm();
  if (config.enabled && !(await validateAndRequestPermission(config))) return;
  const saved = await saveSyncConfig(config);
  renderSyncConfig(saved);
  renderEncryption();
  if (saved.enabled) {
    setSyncMessage('Saved. Syncing…');
    const result = await syncNow();
    if (!result.ok && result.error) setSyncMessage(`Sync error: ${result.error}`, true);
  } else {
    setSyncMessage('Saved.');
  }
});

$('#sync-test').addEventListener('click', async () => {
  const config = readSyncForm();
  if (!(await validateAndRequestPermission(config))) return;
  setSyncMessage('Testing connection…');
  try {
    const { count } = await testSyncConnection(config);
    setSyncMessage(`Connection succeeded (${plural(count, 'object')} in folder).`);
  } catch (error) {
    setSyncMessage(`Connection failed: ${error.message}`, true);
  }
});

// Encryption needs the bucket: whether the folder is encrypted decides between turning it on and
// unlocking it.
let encryption = null;

function setEncryptionMessage(text, isError = false) {
  const el = $('#encryption-state');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

async function renderEncryption() {
  const config = await getSyncConfig();
  const form = $('#encryption-form');
  form.hidden = !config.enabled || !isConfigured(config);
  if (form.hidden) return;
  try {
    encryption = await getEncryptionStatus(config);
  } catch (error) {
    encryption = null;
    form.hidden = false;
    for (const id of ['#encryption-fields', '#encryption-submit', '#encryption-forget']) $(id).hidden = true;
    $('#encryption-session').parentElement.hidden = true;
    setEncryptionMessage(`Couldn’t check encryption: ${error.message}`, true);
    return;
  }
  const { encrypted, unlocked, untilBrowserCloses } = encryption;
  setEncryptionMessage(unlocked ? 'Encrypted' : encrypted ? 'Encrypted, locked' : 'Not encrypted');
  $('#encryption-fields').hidden = unlocked;
  $('#encryption-confirm-label').hidden = encrypted;
  $('#encryption-session').parentElement.hidden = false;
  $('#encryption-session').checked = untilBrowserCloses;
  $('#encryption-submit').hidden = unlocked;
  $('#encryption-submit').textContent = encrypted ? 'Unlock' : 'Encrypt';
  $('#encryption-forget').hidden = !unlocked;
}

$('#encryption-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const passphrase = $('#encryption-passphrase').value;
  if (!passphrase) return setEncryptionMessage('Enter a passphrase.', true);
  if (!encryption?.encrypted && passphrase !== $('#encryption-confirm').value) {
    return setEncryptionMessage('The passphrases don’t match.', true);
  }
  $('#encryption-submit').disabled = true;
  setEncryptionMessage(encryption?.encrypted ? 'Unlocking…' : 'Encrypting…');
  try {
    await enterPassphrase(passphrase, { untilBrowserCloses: $('#encryption-session').checked });
    $('#encryption-passphrase').value = $('#encryption-confirm').value = '';
    await renderEncryption();
    setSyncMessage('Syncing…');
    const result = await syncNow();
    if (!result.ok && result.error) setSyncMessage(`Sync error: ${result.error}`, true);
  } catch (error) {
    setEncryptionMessage(error.message, true);
  } finally {
    $('#encryption-submit').disabled = false;
  }
});

$('#encryption-session').addEventListener('change', async (event) => {
  if (encryption?.unlocked) await setKeyUntilBrowserCloses(event.target.checked);
});

$('#encryption-forget').addEventListener('click', async () => {
  await forgetPassphrase();
  await renderEncryption();
});

$('#sync-now').addEventListener('click', async () => {
  setSyncMessage('Syncing…');
  const result = await syncNow();
  if (!result.ok && result.error) setSyncMessage(`Sync error: ${result.error}`, true);
});

onStorageChanged(async (changes) => {
  if (changes.settings) renderSettings(await getSettings());
  if (changes[SYNC_CONFIG_KEY]) {
    renderSyncConfig(await getSyncConfig());
    renderEncryption();
  }
  if (changes[SYNC_STATUS_KEY] || changes[SYNC_CONFLICTS_KEY]) {
    renderSyncStatus(await getSyncStatus(), await getSyncConflicts());
  }
});

$('#open-onboarding').addEventListener('click', () => {
  api.tabs.create({ url: api.runtime.getURL('onboarding.html') });
});

$('#shortcuts-hint').textContent = shortcutSettingsHint(isFirefox);
renderSettings(await getSettings());
$('#private-window-hint').hidden = !(await privateWindowNeedsPermission());
renderSyncConfig(await getSyncConfig());
renderSyncStatus(await getSyncStatus(), await getSyncConflicts());
renderEncryption();
document.documentElement.dataset.ready = 'true';
