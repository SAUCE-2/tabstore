import { isFirefox, privateWindowNeedsPermission } from './lib/actions.js';
import { COPY_FORMATS, exportJson, exportText, formatImportSummary, parseImport } from './lib/collections.js';
import { shortcutSettingsHint } from './lib/shortcuts.js';
import { api, getCollections, getSettings, getTree, onStorageChanged, updateSettings, updateTree } from './lib/store.js';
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
  prepareSyncEndpoint,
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
  $('#toolbar-action').value = settings.toolbarAction;
  $('#skip-duplicates').checked = settings.skipDuplicates;
  $('#save-pinned-tabs').checked = settings.savePinnedTabs;
  $('#keep-after-restore').checked = settings.keepAfterRestore;
  $('#discard-restored-tabs').checked = settings.discardRestoredTabs;
  $('#restore-target').value = settings.restoreTarget;
  $('#focus-clicked-tab').value = settings.focusClickedTab ? 'foreground' : 'background';
  $('#url-display').value = settings.urlDisplay;
  $('#copy-format').value = COPY_FORMATS.includes(settings.copyFormat) ? settings.copyFormat : 'url-title';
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

$('#toolbar-action').addEventListener('change', (event) => {
  const toolbarAction = event.target.value;
  updateSettings(() => ({ toolbarAction }));
});

$('#skip-duplicates').addEventListener('change', (event) => {
  const skipDuplicates = event.target.checked;
  updateSettings(() => ({ skipDuplicates }));
});

$('#save-pinned-tabs').addEventListener('change', (event) => {
  const savePinnedTabs = event.target.checked;
  updateSettings(() => ({ savePinnedTabs }));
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

$('#url-display').addEventListener('change', (event) => {
  const urlDisplay = event.target.value;
  updateSettings(() => ({ urlDisplay }));
});

$('#copy-format').addEventListener('change', (event) => {
  const copyFormat = event.target.value;
  updateSettings(() => ({ copyFormat }));
});

function downloadFile(content, type, extension) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = Object.assign(document.createElement('a'), {
    href: url,
    download: `tabstore-${new Date().toISOString().slice(0, 10)}.${extension}`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

$('#export-json').addEventListener('click', async () => {
  downloadFile(exportJson(await getTree()), 'application/json', 'json');
});

$('#export').addEventListener('click', async () => {
  downloadFile(exportText(await getCollections()), 'text/plain', 'txt');
});

function setImportMessage(text, isError = false) {
  const el = $('#import-result');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

const isJsonFile = (file) => file.name.toLowerCase().endsWith('.json') || file.type === 'application/json';

async function importFrom(text, { format = 'auto' } = {}) {
  let imported;
  try {
    imported = parseImport(text, { format });
  } catch (error) {
    setImportMessage(error.message, true);
    return false;
  }
  if (!imported.collections.length && !imported.folders.length) {
    setImportMessage('No valid links found to import.', true);
    return false;
  }
  await updateTree(() => ({ changed: imported.collections, changedFolders: imported.folders }));
  const tabs = imported.collections.reduce((sum, c) => sum + c.tabs.length, 0);
  setImportMessage(formatImportSummary({ tabs, collections: imported.collections.length, folders: imported.folders.length }));
  return true;
}

$('#import').addEventListener('click', async () => {
  if (await importFrom($('#import-text').value)) $('#import-text').value = '';
});

$('#import-file').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  if (file) await importFrom(await file.text(), { format: isJsonFile(file) ? 'json' : 'auto' });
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

async function ensureEndpointReady(config) {
  const check = await prepareSyncEndpoint(config);
  if (!check.ok) setSyncMessage(check.error, true);
  return check.ok;
}

$('#sync-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const config = readSyncForm();
  if (config.enabled && !(await ensureEndpointReady(config))) return;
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
  if (!(await ensureEndpointReady(config))) return;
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
