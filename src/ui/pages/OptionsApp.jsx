import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, buttonVariants } from '@cloudflare/kumo/components/button';
import { Input, InputArea } from '@cloudflare/kumo/components/input';
import { LayerCard } from '@cloudflare/kumo/components/layer-card';
import { Text } from '@cloudflare/kumo/components/text';
import { ArrowsClockwise, DownloadSimple, FileText, UploadSimple, X } from '@phosphor-icons/react';
import { isFirefox, privateWindowNeedsPermission } from '../../lib/actions.js';
import { COPY_FORMATS, exportJson, exportText, formatImportSummary, parseImport } from '../../lib/collections.js';
import { shortcutSettingsHint } from '../../lib/shortcuts.js';
import {
  DEFAULT_SETTINGS,
  api,
  getCollections,
  getSettings,
  getTree,
  onStorageChanged,
  updateSettings,
  updateTree,
} from '../../lib/store.js';
import {
  SYNC_CONFIG_KEY,
  SYNC_CONFLICTS_KEY,
  SYNC_STATUS_KEY,
  enterPassphrase,
  forgetPassphrase,
  getEncryptionStatus,
  getSyncConfig,
  getSyncConflicts,
  getSyncStatus,
  isConfigured,
  prepareSyncEndpoint,
  saveSyncConfig,
  setKeyUntilBrowserCloses,
  syncNow,
  testSyncConnection,
} from '../../lib/sync.js';
import { NativeCheckbox, NativeSelect } from '../components/Controls.jsx';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const isJsonFile = (file) => file.name.toLowerCase().endsWith('.json') || file.type === 'application/json';

const EMPTY_SYNC_CONFIG = {
  enabled: false,
  endpoint: '',
  region: 'auto',
  bucket: '',
  folder: 'tabstore/',
  accessKeyId: '',
  secretAccessKey: '',
  intervalMinutes: 15,
};

const configToForm = (config) => ({
  enabled: Boolean(config.enabled),
  endpoint: config.endpoint ?? '',
  region: config.region ?? '',
  bucket: config.bucket ?? '',
  folder: config.folder ?? '',
  accessKeyId: config.accessKeyId ?? '',
  secretAccessKey: config.secretAccessKey ?? '',
  intervalMinutes: String(config.intervalMinutes ?? 15),
});

const readSyncForm = (form) => ({
  enabled: form.enabled,
  endpoint: form.endpoint.trim(),
  region: form.region.trim() || 'auto',
  bucket: form.bucket.trim(),
  folder: form.folder.trim(),
  accessKeyId: form.accessKeyId.trim(),
  secretAccessKey: form.secretAccessKey.trim(),
  intervalMinutes: Number(form.intervalMinutes) || 15,
});

function formatSyncStatus(status, conflicts) {
  const conflictCount = Object.keys(conflicts).length;
  if (status.state === 'syncing') {
    return { text: 'Syncing…', isError: false };
  }
  if (status.state === 'error' && status.error) {
    return { text: `Sync error: ${status.error}`, isError: true };
  }
  if (conflictCount) {
    return { text: `${plural(conflictCount, 'sync conflict')}.`, isError: true };
  }
  if (status.lastSyncAt) {
    return { text: `Last synced ${dateFormat.format(status.lastSyncAt)}.`, isError: false };
  }
  return { text: '', isError: false };
}

function downloadFile(content, type, extension) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = Object.assign(document.createElement('a'), {
    href: url,
    download: `tabstore-${new Date().toISOString().slice(0, 10)}.${extension}`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const cardClass = 'rounded-xl border border-kumo-hairline p-5 ring-1 ring-kumo-line';
const fieldLabelClass = 'flex flex-col gap-1.5 text-sm font-medium text-kumo-default';
const checkboxLabelClass = 'inline-flex cursor-pointer items-center gap-2.5 text-sm text-kumo-default';

export function OptionsApp() {
  const [loaded, setLoaded] = useState(false);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [needsPrivatePerm, setNeedsPrivatePerm] = useState(false);

  const [savedSyncConfig, setSavedSyncConfig] = useState(EMPTY_SYNC_CONFIG);
  const [syncForm, setSyncForm] = useState(() => configToForm(EMPTY_SYNC_CONFIG));
  const [syncMessage, setSyncMessage] = useState({ text: '', isError: false });

  const [encryption, setEncryption] = useState(null);
  const [encryptionCheckFailed, setEncryptionCheckFailed] = useState(false);
  const [encryptionMessage, setEncryptionMessage] = useState({ text: '', isError: false });
  const [untilBrowserCloses, setUntilBrowserCloses] = useState(false);
  const [encryptionBusy, setEncryptionBusy] = useState(false);

  const [importMessage, setImportMessage] = useState({ text: '', isError: false });

  const importTextRef = useRef(null);
  const importFileRef = useRef(null);
  const passphraseRef = useRef(null);
  const confirmRef = useRef(null);
  const encryptionReqRef = useRef(0);
  const mountedRef = useRef(true);

  const refreshEncryption = useCallback(async (configOverride) => {
    const reqId = ++encryptionReqRef.current;
    const config = configOverride ?? (await getSyncConfig());
    if (!mountedRef.current || reqId !== encryptionReqRef.current) return;
    if (!config.enabled || !isConfigured(config)) {
      setEncryption(null);
      setEncryptionCheckFailed(false);
      setEncryptionMessage({ text: '', isError: false });
      return;
    }
    try {
      const status = await getEncryptionStatus(config);
      if (!mountedRef.current || reqId !== encryptionReqRef.current) return;
      setEncryption(status);
      setEncryptionCheckFailed(false);
      setUntilBrowserCloses(Boolean(status.untilBrowserCloses));
      setEncryptionMessage({
        text: status.unlocked ? 'Encrypted' : status.encrypted ? 'Encrypted, locked' : 'Not encrypted',
        isError: false,
      });
    } catch (error) {
      if (!mountedRef.current || reqId !== encryptionReqRef.current) return;
      setEncryption(null);
      setEncryptionCheckFailed(true);
      setEncryptionMessage({ text: `Couldn’t check encryption: ${error.message}`, isError: true });
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;

    (async () => {
      const [initialSettings, privatePerm, config, status, conflicts] = await Promise.all([
        getSettings(),
        privateWindowNeedsPermission(),
        getSyncConfig(),
        getSyncStatus(),
        getSyncConflicts(),
      ]);
      if (!active) return;
      setSettings(initialSettings);
      setNeedsPrivatePerm(privatePerm);
      setSavedSyncConfig(config);
      setSyncForm(configToForm(config));
      setSyncMessage(formatSyncStatus(status, conflicts));
      setLoaded(true);
      refreshEncryption(config);
    })();

    const unsubscribe = onStorageChanged(async (changes) => {
      if (!active) return;
      if (changes.settings) {
        const nextSettings = await getSettings();
        if (active) setSettings(nextSettings);
      }
      if (changes[SYNC_CONFIG_KEY]) {
        const nextConfig = await getSyncConfig();
        if (!active) return;
        setSavedSyncConfig(nextConfig);
        setSyncForm(configToForm(nextConfig));
        refreshEncryption(nextConfig);
      }
      if (changes[SYNC_STATUS_KEY] || changes[SYNC_CONFLICTS_KEY]) {
        const [nextStatus, nextConflicts] = await Promise.all([getSyncStatus(), getSyncConflicts()]);
        if (active) setSyncMessage(formatSyncStatus(nextStatus, nextConflicts));
      }
    });

    return () => {
      active = false;
      mountedRef.current = false;
      unsubscribe();
    };
  }, [refreshEncryption]);

  useEffect(() => {
    if (loaded) document.documentElement.dataset.ready = 'true';
  }, [loaded]);

  const importFrom = useCallback(async (text, { format = 'auto' } = {}) => {
    let imported;
    try {
      imported = parseImport(text, { format });
    } catch (error) {
      setImportMessage({ text: error.message, isError: true });
      return false;
    }
    if (!imported.collections.length && !imported.folders.length) {
      setImportMessage({ text: 'No valid links found to import.', isError: true });
      return false;
    }
    await updateTree(() => ({ changed: imported.collections, changedFolders: imported.folders }));
    const tabs = imported.collections.reduce((sum, c) => sum + c.tabs.length, 0);
    setImportMessage({
      text: formatImportSummary({ tabs, collections: imported.collections.length, folders: imported.folders.length }),
      isError: false,
    });
    return true;
  }, []);

  // Native change listener so synthetic non-bubbling `new Event('change')` dispatches are handled.
  useEffect(() => {
    const input = importFileRef.current;
    if (!input) return undefined;
    const onFileChange = async (event) => {
      const [file] = event.target.files ?? [];
      if (file) await importFrom(await file.text(), { format: isJsonFile(file) ? 'json' : 'auto' });
      event.target.value = '';
    };
    input.addEventListener('change', onFileChange);
    return () => input.removeEventListener('change', onFileChange);
  }, [importFrom]);

  const patchSettings = useCallback((patch) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    updateSettings(() => patch);
  }, []);

  const handleRemoveSite = useCallback(async (site) => {
    setSettings((prev) => ({ ...prev, excludedSites: prev.excludedSites.filter((x) => x !== site) }));
    await updateSettings((s) => ({ excludedSites: s.excludedSites.filter((x) => x !== site) }));
  }, []);

  const ensureEndpointReady = useCallback(async (config) => {
    const check = await prepareSyncEndpoint(config);
    if (!check.ok) setSyncMessage({ text: check.error, isError: true });
    return check.ok;
  }, []);

  const handleSyncSubmit = async (event) => {
    event.preventDefault();
    const config = readSyncForm(syncForm);
    if (config.enabled && !(await ensureEndpointReady(config))) return;
    const saved = await saveSyncConfig(config);
    setSavedSyncConfig(saved);
    setSyncForm(configToForm(saved));
    refreshEncryption(saved);
    if (saved.enabled) {
      setSyncMessage({ text: 'Saved. Syncing…', isError: false });
      const result = await syncNow();
      if (!result.ok && result.error) setSyncMessage({ text: `Sync error: ${result.error}`, isError: true });
    } else {
      setSyncMessage({ text: 'Saved.', isError: false });
    }
  };

  const handleSyncTest = async () => {
    const config = readSyncForm(syncForm);
    if (!(await ensureEndpointReady(config))) return;
    setSyncMessage({ text: 'Testing connection…', isError: false });
    try {
      const { count } = await testSyncConnection(config);
      setSyncMessage({ text: `Connection succeeded (${plural(count, 'object')} in folder).`, isError: false });
    } catch (error) {
      setSyncMessage({ text: `Connection failed: ${error.message}`, isError: true });
    }
  };

  const handleSyncNow = async () => {
    setSyncMessage({ text: 'Syncing…', isError: false });
    const result = await syncNow();
    if (!result.ok && result.error) setSyncMessage({ text: `Sync error: ${result.error}`, isError: true });
  };

  const handleEncryptionSubmit = async (event) => {
    event.preventDefault();
    const passphrase = passphraseRef.current?.value ?? '';
    if (!passphrase) {
      setEncryptionMessage({ text: 'Enter a passphrase.', isError: true });
      return;
    }
    const confirm = confirmRef.current?.value ?? '';
    if (!encryption?.encrypted && passphrase !== confirm) {
      setEncryptionMessage({ text: 'The passphrases don’t match.', isError: true });
      return;
    }
    setEncryptionBusy(true);
    setEncryptionMessage({ text: encryption?.encrypted ? 'Unlocking…' : 'Encrypting…', isError: false });
    try {
      await enterPassphrase(passphrase, { untilBrowserCloses });
      if (passphraseRef.current) passphraseRef.current.value = '';
      if (confirmRef.current) confirmRef.current.value = '';
      await refreshEncryption();
      setSyncMessage({ text: 'Syncing…', isError: false });
      const result = await syncNow();
      if (!result.ok && result.error) setSyncMessage({ text: `Sync error: ${result.error}`, isError: true });
    } catch (error) {
      setEncryptionMessage({ text: error.message, isError: true });
    } finally {
      setEncryptionBusy(false);
    }
  };

  const handleEncryptionSessionChange = async (event) => {
    const checked = event.target.checked;
    setUntilBrowserCloses(checked);
    if (encryption?.unlocked) await setKeyUntilBrowserCloses(checked);
  };

  const handleEncryptionForget = async () => {
    await forgetPassphrase();
    await refreshEncryption();
  };

  const handleExportJson = async () => {
    downloadFile(exportJson(await getTree()), 'application/json', 'json');
  };

  const handleExportText = async () => {
    downloadFile(exportText(await getCollections()), 'text/plain', 'txt');
  };

  const handleImportText = async () => {
    const text = importTextRef.current?.value ?? '';
    if (await importFrom(text)) {
      if (importTextRef.current) importTextRef.current.value = '';
    }
  };

  const handleOpenOnboarding = () => {
    api.tabs.create({ url: api.runtime.getURL('onboarding.html') });
  };

  const syncReady = Boolean(savedSyncConfig.enabled && isConfigured(savedSyncConfig));
  const copyFormatValue = COPY_FORMATS.includes(settings.copyFormat) ? settings.copyFormat : 'url-title';
  const hideEncryptionInputs = Boolean(encryption?.unlocked) || encryptionCheckFailed;

  return (
    <main className="mx-auto max-w-[48rem] px-4 pt-6 pb-16">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Text variant="heading" size="lg" as="h1">
          TabStore options
        </Text>
        <Button id="open-onboarding" variant="secondary" type="button" className="text-sm" onClick={handleOpenOnboarding}>
          Setup guide
        </Button>
      </header>

      <div className="flex flex-col gap-4">
        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-3.5 text-base">
            Saving
          </Text>
          <div className="flex flex-col gap-3">
            <label className="flex flex-wrap items-center gap-2.5 text-sm text-kumo-default">
              <span>Toolbar button</span>
              <NativeSelect
                id="toolbar-action"
                value={settings.toolbarAction}
                onChange={(e) => patchSettings({ toolbarAction: e.target.value })}
              >
                <option value="window">Save all tabs in this window</option>
                <option value="smart">Save selected tabs, or all tabs in this window</option>
                <option value="current">Save only the current tab</option>
                <option value="popup">Choose tabs and collection in a popup</option>
              </NativeSelect>
            </label>
            <label className={checkboxLabelClass}>
              <NativeCheckbox
                id="skip-duplicates"
                checked={settings.skipDuplicates}
                onChange={(e) => patchSettings({ skipDuplicates: e.target.checked })}
              />
              <span>Skip tabs already saved</span>
            </label>
            <label className={checkboxLabelClass}>
              <NativeCheckbox
                id="save-pinned-tabs"
                checked={settings.savePinnedTabs}
                onChange={(e) => patchSettings({ savePinnedTabs: e.target.checked })}
              />
              <span>Save pinned tabs</span>
            </label>
          </div>
        </LayerCard>

        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-3.5 text-base">
            Restoring
          </Text>
          <div className="flex flex-col gap-3">
            <label className={checkboxLabelClass}>
              <NativeCheckbox
                id="keep-after-restore"
                checked={settings.keepAfterRestore}
                onChange={(e) => patchSettings({ keepAfterRestore: e.target.checked })}
              />
              <span>Keep collections after restoring</span>
            </label>
            <label className={checkboxLabelClass}>
              <NativeCheckbox
                id="discard-restored-tabs"
                checked={settings.discardRestoredTabs}
                onChange={(e) => patchSettings({ discardRestoredTabs: e.target.checked })}
              />
              <span>Unload restored tabs to save memory</span>
            </label>
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 pt-1 sm:grid-cols-2">
              <label className={fieldLabelClass}>
                <span>Default restore target</span>
                <NativeSelect
                  id="restore-target"
                  className="w-full"
                  value={settings.restoreTarget}
                  onChange={(e) => patchSettings({ restoreTarget: e.target.value })}
                >
                  <option value="current">Current window</option>
                  <option value="new-window">New window</option>
                  <option value="new-window-unless-only">New window unless TabStore is the only tab</option>
                </NativeSelect>
              </label>
              <label className={fieldLabelClass}>
                <span>When clicking a single tab</span>
                <NativeSelect
                  id="focus-clicked-tab"
                  className="w-full"
                  value={settings.focusClickedTab ? 'foreground' : 'background'}
                  onChange={(e) => patchSettings({ focusClickedTab: e.target.value === 'foreground' })}
                >
                  <option value="background">Open in background</option>
                  <option value="foreground">Open and switch to it</option>
                </NativeSelect>
              </label>
            </div>
            <p id="private-window-hint" hidden={!needsPrivatePerm} className="m-0 pt-1 text-sm text-kumo-subtle">
              To restore in a private window, open Add-ons and themes, choose TabStore and set “Run in Private Windows” to Allow.
            </p>
          </div>
        </LayerCard>

        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-2.5 text-base">
            Keyboard shortcuts
          </Text>
          <p id="shortcuts-hint" className="m-0 text-sm text-kumo-default">
            {shortcutSettingsHint(isFirefox)}
          </p>
        </LayerCard>

        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-3 text-base">
            Display
          </Text>
          <label className="inline-flex items-center gap-2.5 text-sm text-kumo-default">
            <span>Show URLs</span>
            <NativeSelect
              id="url-display"
              value={settings.urlDisplay}
              onChange={(e) => patchSettings({ urlDisplay: e.target.value })}
            >
              <option value="full">Full</option>
              <option value="domain">Domain only</option>
              <option value="none">Hidden</option>
            </NativeSelect>
          </label>
        </LayerCard>

        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-3 text-base">
            Copy format
          </Text>
          <NativeSelect
            id="copy-format"
            aria-label="Copy format"
            value={copyFormatValue}
            onChange={(e) => patchSettings({ copyFormat: e.target.value })}
          >
            <option value="url-title">URL | Title</option>
            <option value="title-url">Title | URL</option>
            <option value="url">URL only</option>
            <option value="markdown">Markdown</option>
            <option value="rich">Rich links</option>
          </NativeSelect>
        </LayerCard>

        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-3 text-base">
            Sites never saved
          </Text>
          <p id="no-excluded-sites" hidden={settings.excludedSites.length > 0} className="m-0 text-sm text-kumo-subtle">
            None.
          </p>
          <ul
            id="excluded-sites"
            className="m-0 grid list-none grid-cols-[max-content_max-content] items-center gap-x-3 gap-y-1.5 p-0 empty:hidden"
          >
            {settings.excludedSites.map((site) => (
              <li key={site} className="contents">
                <span className="text-sm text-kumo-default">{site}</span>
                <Button
                  className="remove text-kumo-subtle hover:text-kumo-default"
                  variant="ghost"
                  size="sm"
                  shape="square"
                  type="button"
                  data-site={site}
                  title={`Remove ${site}`}
                  aria-label={`Remove ${site}`}
                  onClick={() => handleRemoveSite(site)}
                  icon={<X size={14} weight="bold" aria-hidden="true" />}
                />
              </li>
            ))}
          </ul>
        </LayerCard>

        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-3.5 text-base">
            S3-compatible sync
          </Text>
          <form id="sync-form" onSubmit={handleSyncSubmit} className="flex flex-col gap-3.5">
            <label className={`${checkboxLabelClass} font-semibold`}>
              <NativeCheckbox
                id="sync-enabled"
                checked={syncForm.enabled}
                onChange={(e) => setSyncForm((prev) => ({ ...prev, enabled: e.target.checked }))}
              />
              <span>Enable sync</span>
            </label>
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              <label className={fieldLabelClass}>
                <span>Endpoint</span>
                <Input
                  id="sync-endpoint"
                  type="url"
                  placeholder="https://account.r2.cloudflarestorage.com"
                  autoComplete="off"
                  aria-label="Endpoint"
                  className="w-full text-sm"
                  value={syncForm.endpoint}
                  onChange={(e) => setSyncForm((prev) => ({ ...prev, endpoint: e.target.value }))}
                />
              </label>
              <label className={fieldLabelClass}>
                <span>Region</span>
                <Input
                  id="sync-region"
                  type="text"
                  placeholder="auto"
                  autoComplete="off"
                  aria-label="Region"
                  className="w-full text-sm"
                  value={syncForm.region}
                  onChange={(e) => setSyncForm((prev) => ({ ...prev, region: e.target.value }))}
                />
              </label>
              <label className={fieldLabelClass}>
                <span>Bucket</span>
                <Input
                  id="sync-bucket"
                  type="text"
                  autoComplete="off"
                  aria-label="Bucket"
                  className="w-full text-sm"
                  value={syncForm.bucket}
                  onChange={(e) => setSyncForm((prev) => ({ ...prev, bucket: e.target.value }))}
                />
              </label>
              <label className={fieldLabelClass}>
                <span>Folder</span>
                <Input
                  id="sync-folder"
                  type="text"
                  autoComplete="off"
                  aria-label="Folder"
                  className="w-full text-sm"
                  value={syncForm.folder}
                  onChange={(e) => setSyncForm((prev) => ({ ...prev, folder: e.target.value }))}
                />
              </label>
              <label className={fieldLabelClass}>
                <span>Access key ID</span>
                <Input
                  id="sync-access-key"
                  type="text"
                  autoComplete="off"
                  aria-label="Access key ID"
                  className="w-full text-sm"
                  value={syncForm.accessKeyId}
                  onChange={(e) => setSyncForm((prev) => ({ ...prev, accessKeyId: e.target.value }))}
                />
              </label>
              <label className={fieldLabelClass}>
                <span>Secret access key</span>
                <Input
                  id="sync-secret-key"
                  type="password"
                  autoComplete="off"
                  aria-label="Secret access key"
                  className="w-full text-sm"
                  value={syncForm.secretAccessKey}
                  onChange={(e) => setSyncForm((prev) => ({ ...prev, secretAccessKey: e.target.value }))}
                />
              </label>
              <label className={fieldLabelClass}>
                <span>Sync every (minutes)</span>
                <Input
                  id="sync-interval"
                  type="number"
                  min="1"
                  max="1440"
                  step="1"
                  aria-label="Sync every (minutes)"
                  className="w-full text-sm"
                  value={syncForm.intervalMinutes}
                  onChange={(e) => setSyncForm((prev) => ({ ...prev, intervalMinutes: e.target.value }))}
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Button id="sync-save" variant="primary" type="submit" className="text-sm">
                Save
              </Button>
              <Button id="sync-test" variant="secondary" type="button" className="text-sm" onClick={handleSyncTest}>
                Test connection
              </Button>
              <Button
                id="sync-now"
                variant="secondary"
                type="button"
                className="text-sm"
                disabled={!syncReady}
                onClick={handleSyncNow}
                icon={<ArrowsClockwise size={16} aria-hidden="true" />}
              >
                Sync now
              </Button>
            </div>
            <p
              id="sync-status"
              role="status"
              className={`m-0 text-sm empty:hidden ${syncMessage.isError ? 'error text-kumo-danger' : 'text-kumo-subtle'}`}
            >
              {syncMessage.text}
            </p>
          </form>

          <form
            id="encryption-form"
            hidden={!syncReady}
            onSubmit={handleEncryptionSubmit}
            className="mt-5 flex flex-col gap-3 border-t border-kumo-hairline pt-4"
          >
            <Text variant="heading" as="h3" DANGEROUS_className="text-sm">
              Encryption
            </Text>
            <p
              id="encryption-state"
              role="status"
              className={`m-0 text-sm empty:hidden ${encryptionMessage.isError ? 'error text-kumo-danger' : 'text-kumo-subtle'}`}
            >
              {encryptionMessage.text}
            </p>
            <div id="encryption-fields" hidden={hideEncryptionInputs} className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              <label className={fieldLabelClass}>
                <span>Passphrase</span>
                <Input
                  ref={passphraseRef}
                  id="encryption-passphrase"
                  type="password"
                  autoComplete="new-password"
                  aria-label="Passphrase"
                  className="w-full text-sm"
                />
              </label>
              <label id="encryption-confirm-label" hidden={Boolean(encryption?.encrypted)} className={fieldLabelClass}>
                <span>Confirm passphrase</span>
                <Input
                  ref={confirmRef}
                  id="encryption-confirm"
                  type="password"
                  autoComplete="new-password"
                  aria-label="Confirm passphrase"
                  className="w-full text-sm"
                />
              </label>
            </div>
            <label hidden={encryptionCheckFailed} className={checkboxLabelClass}>
              <NativeCheckbox
                id="encryption-session"
                checked={untilBrowserCloses}
                onChange={handleEncryptionSessionChange}
              />
              <span>Forget the passphrase when the browser closes</span>
            </label>
            <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
              <Button
                id="encryption-submit"
                variant="primary"
                type="submit"
                className="text-sm"
                hidden={hideEncryptionInputs}
                disabled={encryptionBusy}
              >
                {encryption?.encrypted ? 'Unlock' : 'Encrypt'}
              </Button>
              <Button
                id="encryption-forget"
                variant="secondary"
                type="button"
                className="text-sm"
                hidden={!encryption?.unlocked || encryptionCheckFailed}
                onClick={handleEncryptionForget}
              >
                Forget passphrase
              </Button>
            </div>
          </form>
        </LayerCard>

        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-3.5 text-base">
            Export
          </Text>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              id="export-json"
              variant="secondary"
              type="button"
              className="text-sm"
              onClick={handleExportJson}
              icon={<DownloadSimple size={16} aria-hidden="true" />}
            >
              Download JSON
            </Button>
            <Button
              id="export"
              variant="secondary"
              type="button"
              className="text-sm"
              onClick={handleExportText}
              icon={<DownloadSimple size={16} aria-hidden="true" />}
            >
              Download text
            </Button>
          </div>
        </LayerCard>

        <LayerCard render={<section />} className={cardClass}>
          <Text variant="heading" as="h2" DANGEROUS_className="mb-3.5 text-base">
            Import
          </Text>
          <div className="flex flex-col gap-3">
            <InputArea
              ref={importTextRef}
              id="import-text"
              rows={6}
              aria-label="Text or JSON to import"
              className="w-full font-mono text-xs"
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                id="import"
                variant="secondary"
                type="button"
                className="text-sm"
                onClick={handleImportText}
                icon={<UploadSimple size={16} aria-hidden="true" />}
              >
                Import
              </Button>
              <label
                className={`${buttonVariants({ variant: 'secondary' })} relative cursor-pointer focus-within:ring-2 focus-within:ring-kumo-focus`}
              >
                <FileText size={16} aria-hidden="true" />
                <span>Import file</span>
                <input
                  ref={importFileRef}
                  id="import-file"
                  type="file"
                  accept=".json,.txt,application/json,text/plain"
                  className="sr-only"
                />
              </label>
            </div>
            <p
              id="import-result"
              role="status"
              className={`m-0 text-sm empty:hidden ${importMessage.isError ? 'error text-kumo-danger' : 'text-kumo-subtle'}`}
            >
              {importMessage.text}
            </p>
          </div>
        </LayerCard>
      </div>
    </main>
  );
}
