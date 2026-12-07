import { formatImportSummary, parseImport } from './lib/collections.js';
import {
  S3_PROVIDERS,
  STEPS,
  detectProvider,
  nextStep,
  prevStep,
  providerById,
  stepIndex,
  summariseSetup,
} from './lib/onboarding.js';
import { api, getSettings, updateSettings, updateTree } from './lib/store.js';
import {
  getSyncConfig,
  isConfigured,
  prepareSyncEndpoint,
  saveSyncConfig,
  enterPassphrase,
  syncNow,
  testSyncConnection,
} from './lib/sync.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

let currentStep = STEPS[0];
let selectedProvider = 'r2';
let importedTabs = 0;
let importedCollections = 0;
let importedFolders = 0;
let syncState = { enabled: false, bucket: '', encrypted: false };

function showStep(step) {
  currentStep = STEPS.includes(step) ? step : STEPS[0];
  const activeIdx = stepIndex(currentStep);
  for (const section of $$('.onb-step')) {
    section.hidden = section.dataset.step !== currentStep;
  }
  for (const button of $$('.onb-steps [data-go]')) {
    const idx = stepIndex(button.dataset.go);
    button.classList.toggle('is-active', idx === activeIdx);
    button.classList.toggle('is-done', idx < activeIdx);
    if (idx === activeIdx) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  }
  if (currentStep === 'done') renderSummary();
}

function selectProvider(id, { updateRegion = true } = {}) {
  const previous = providerById(selectedProvider);
  const provider = providerById(id);
  selectedProvider = provider.id;
  for (const btn of $$('#onb-providers button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.provider === provider.id));
  }
  $('#onb-sync-endpoint').placeholder = provider.endpointPlaceholder;
  $('#onb-sync-region').placeholder = provider.region;
  if (updateRegion) {
    const regionInput = $('#onb-sync-region');
    const current = regionInput.value.trim();
    if (!current || current === previous.region) {
      regionInput.value = provider.region;
    }
  }
}

function renderProviders() {
  $('#onb-providers').replaceChildren(
    ...S3_PROVIDERS.map((provider) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.provider = provider.id;
      btn.textContent = provider.name;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => selectProvider(provider.id));
      return btn;
    }),
  );
}

function readSyncForm() {
  return {
    enabled: true,
    endpoint: $('#onb-sync-endpoint').value.trim(),
    region: $('#onb-sync-region').value.trim() || providerById(selectedProvider).region,
    bucket: $('#onb-sync-bucket').value.trim(),
    folder: $('#onb-sync-folder').value.trim(),
    accessKeyId: $('#onb-sync-access-key').value.trim(),
    secretAccessKey: $('#onb-sync-secret-key').value.trim(),
  };
}

function setSyncMessage(text, isError = false) {
  const el = $('#onb-sync-status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function updateSyncNextLabel() {
  $('#onb-sync-next').textContent = syncState.enabled ? 'Continue' : 'Skip for now';
}

async function ensureEndpointReady(config) {
  const check = await prepareSyncEndpoint(config);
  if (!check.ok) setSyncMessage(check.error, true);
  return check.ok;
}

function renderSummary() {
  const items = summariseSetup({
    keepAfterRestore: $('#onb-keep-after-restore').checked,
    importedTabs,
    importedCollections,
    importedFolders,
    syncEnabled: syncState.enabled,
    syncBucket: syncState.bucket,
    syncEncrypted: syncState.encrypted,
  });
  $('#onb-summary').replaceChildren(
    ...items.map((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }),
  );
}

function finishTo(page) {
  location.href = api.runtime.getURL(page);
}

// Navigation
for (const button of $$('.onb-steps [data-go]')) {
  button.addEventListener('click', () => showStep(button.dataset.go));
}
for (const button of $$('[data-nav="next"]')) {
  button.addEventListener('click', () => showStep(nextStep(currentStep)));
}
for (const button of $$('[data-nav="prev"]')) {
  button.addEventListener('click', () => showStep(prevStep(currentStep)));
}
$('#onb-skip').addEventListener('click', () => finishTo('tabstore.html'));
$('#onb-finish').addEventListener('click', () => finishTo('tabstore.html'));
$('#onb-open-options').addEventListener('click', () => finishTo('options.html'));

// Step 2: preferences & import
$('#onb-keep-after-restore').addEventListener('change', (event) => {
  const keepAfterRestore = event.target.checked;
  updateSettings(() => ({ keepAfterRestore }));
});

const isJsonFile = (file) => file.name.toLowerCase().endsWith('.json') || file.type === 'application/json';

function setImportMessage(text, isError = false) {
  const el = $('#onb-import-result');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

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
  importedTabs += tabs;
  importedCollections += imported.collections.length;
  importedFolders += imported.folders.length;
  setImportMessage(formatImportSummary({ tabs, collections: imported.collections.length, folders: imported.folders.length }));
  return true;
}

$('#onb-import').addEventListener('click', async () => {
  if (await importFrom($('#onb-import-text').value)) $('#onb-import-text').value = '';
});

$('#onb-import-file').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  if (file) await importFrom(await file.text(), { format: isJsonFile(file) ? 'json' : 'auto' });
  event.target.value = '';
});

// Step 3: S3 sync
$('#onb-sync-test').addEventListener('click', async () => {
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

$('#onb-sync-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const config = readSyncForm();
  const passphrase = $('#onb-sync-passphrase').value;
  if (passphrase !== $('#onb-sync-confirm').value) return setSyncMessage('The passphrases don’t match.', true);
  if (!(await ensureEndpointReady(config))) return;
  // With a passphrase, sync is turned on only once the folder is encrypted, so a failure in
  // between can't leave it uploading unencrypted.
  let saved = await saveSyncConfig({ ...config, enabled: !passphrase });
  if (passphrase) {
    setSyncMessage('Saved. Encrypting…');
    try {
      await enterPassphrase(passphrase, { enableSync: true, expected: saved });
    } catch (error) {
      return setSyncMessage(error.message, true);
    }
    saved = await getSyncConfig();
    $('#onb-sync-passphrase').value = $('#onb-sync-confirm').value = '';
  }
  syncState = { enabled: saved.enabled, bucket: saved.bucket, encrypted: Boolean(passphrase) };
  updateSyncNextLabel();
  setSyncMessage('Saved. Syncing…');
  const result = await syncNow();
  if (result.ok) {
    setSyncMessage('Sync enabled and up to date.');
  } else if (result.error) {
    setSyncMessage(`Sync error: ${result.error}`, true);
  }
});

// Initial load
renderProviders();
const [settings, syncConfig] = await Promise.all([getSettings(), getSyncConfig()]);
$('#onb-keep-after-restore').checked = settings.keepAfterRestore;
$('#onb-sync-endpoint').value = syncConfig.endpoint;
$('#onb-sync-region').value = syncConfig.region;
$('#onb-sync-bucket').value = syncConfig.bucket;
$('#onb-sync-folder').value = syncConfig.folder;
$('#onb-sync-access-key').value = syncConfig.accessKeyId;
$('#onb-sync-secret-key').value = syncConfig.secretAccessKey;
syncState = { enabled: syncConfig.enabled && isConfigured(syncConfig), bucket: syncConfig.bucket };
selectProvider(detectProvider(syncConfig.endpoint), { updateRegion: !syncConfig.region });
updateSyncNextLabel();
showStep(STEPS[0]);
document.documentElement.dataset.ready = 'true';
