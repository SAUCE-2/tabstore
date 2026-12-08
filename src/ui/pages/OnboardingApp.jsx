import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner } from '@cloudflare/kumo/components/banner';
import { Button, buttonVariants } from '@cloudflare/kumo/components/button';
import { Input, InputArea } from '@cloudflare/kumo/components/input';
import { LayerCard } from '@cloudflare/kumo/components/layer-card';
import { Text } from '@cloudflare/kumo/components/text';
import {
  ArrowRight,
  ArrowsClockwise,
  FileText,
  UploadSimple,
  Warning,
} from '@phosphor-icons/react';
import { formatImportSummary, parseImport } from '../../lib/collections.js';
import {
  S3_PROVIDERS,
  STEPS,
  detectProvider,
  nextStep,
  prevStep,
  providerById,
  stepIndex,
  summariseSetup,
} from '../../lib/onboarding.js';
import { api, getSettings, updateSettings, updateTree } from '../../lib/store.js';
import {
  enterPassphrase,
  getSyncConfig,
  isConfigured,
  prepareSyncEndpoint,
  saveSyncConfig,
  syncNow,
  testSyncConnection,
} from '../../lib/sync.js';
import { NativeCheckbox } from '../components/Controls.jsx';

const STEP_LABELS = {
  preferences: '1. Preferences',
  sync: '2. S3 sync',
  done: '3. Ready',
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isJsonFile = (file) => file.name.toLowerCase().endsWith('.json') || file.type === 'application/json';

function finishTo(page) {
  location.href = api.runtime.getURL(page);
}

export function OnboardingApp() {
  const [loaded, setLoaded] = useState(false);
  const [currentStep, setCurrentStep] = useState(STEPS[0]);
  const [selectedProvider, setSelectedProvider] = useState('r2');

  const [keepAfterRestore, setKeepAfterRestore] = useState(false);
  const [importedTabs, setImportedTabs] = useState(0);
  const [importedCollections, setImportedCollections] = useState(0);
  const [importedFolders, setImportedFolders] = useState(0);
  const [importStatus, setImportStatus] = useState({ text: '', isError: false });

  const [endpoint, setEndpoint] = useState('');
  const [region, setRegion] = useState(providerById('r2').region);
  const [bucket, setBucket] = useState('');
  const [folder, setFolder] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [syncState, setSyncState] = useState({ enabled: false, bucket: '', encrypted: false });
  const [syncStatus, setSyncStatus] = useState({ text: '', isError: false });
  const [syncBusy, setSyncBusy] = useState(false);

  const importTextRef = useRef(null);
  const importFileRef = useRef(null);

  const showStep = useCallback((step) => {
    setCurrentStep(STEPS.includes(step) ? step : STEPS[0]);
  }, []);

  const setImportMessage = useCallback((text, isError = false) => {
    setImportStatus({ text, isError });
  }, []);

  const setSyncMessage = useCallback((text, isError = false) => {
    setSyncStatus({ text, isError });
  }, []);

  const importFrom = useCallback(async (text, { format = 'auto' } = {}) => {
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
    setImportedTabs((n) => n + tabs);
    setImportedCollections((n) => n + imported.collections.length);
    setImportedFolders((n) => n + imported.folders.length);
    setImportMessage(
      formatImportSummary({
        tabs,
        collections: imported.collections.length,
        folders: imported.folders.length,
      }),
    );
    return true;
  }, [setImportMessage]);

  useEffect(() => {
    let active = true;
    Promise.all([getSettings(), getSyncConfig()])
      .then(([settings, syncConfig]) => {
        if (!active) return;
        const detected = providerById(detectProvider(syncConfig.endpoint));
        setKeepAfterRestore(Boolean(settings.keepAfterRestore));
        setSelectedProvider(detected.id);
        setEndpoint(syncConfig.endpoint ?? '');
        setRegion(syncConfig.region ? syncConfig.region : detected.region);
        setBucket(syncConfig.bucket ?? '');
        setFolder(syncConfig.folder ?? '');
        setAccessKeyId(syncConfig.accessKeyId ?? '');
        setSecretAccessKey(syncConfig.secretAccessKey ?? '');
        setSyncState({
          enabled: Boolean(syncConfig.enabled && isConfigured(syncConfig)),
          bucket: syncConfig.bucket ?? '',
          encrypted: false,
        });
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (loaded) {
      document.documentElement.dataset.ready = 'true';
    }
  }, [loaded]);

  // Attach a native change listener directly on the file input so synthetic non-bubbling
  // `new Event('change')` dispatches (used in browser tests) work alongside real file picks.
  useEffect(() => {
    const input = importFileRef.current;
    if (!input) return;
    const handleFileChange = async () => {
      const [file] = input.files ?? [];
      if (file) {
        await importFrom(await file.text(), { format: isJsonFile(file) ? 'json' : 'auto' });
      }
      input.value = '';
    };
    input.addEventListener('change', handleFileChange);
    return () => input.removeEventListener('change', handleFileChange);
  }, [importFrom]);

  function selectProvider(id, { updateRegion = true } = {}) {
    const previous = providerById(selectedProvider);
    const provider = providerById(id);
    setSelectedProvider(provider.id);
    if (updateRegion) {
      setRegion((prevRegion) => {
        const current = prevRegion.trim();
        if (!current || current === previous.region) {
          return provider.region;
        }
        return prevRegion;
      });
    }
  }

  function readSyncForm() {
    return {
      enabled: true,
      endpoint: endpoint.trim(),
      region: region.trim() || providerById(selectedProvider).region,
      bucket: bucket.trim(),
      folder: folder.trim(),
      accessKeyId: accessKeyId.trim(),
      secretAccessKey: secretAccessKey.trim(),
    };
  }

  async function ensureEndpointReady(config) {
    const check = await prepareSyncEndpoint(config);
    if (!check.ok) setSyncMessage(check.error, true);
    return check.ok;
  }

  async function handleImportText() {
    const textarea = importTextRef.current;
    const text = textarea ? textarea.value : '';
    if (await importFrom(text)) {
      if (textarea) textarea.value = '';
    }
  }

  async function handleSyncTest() {
    if (syncBusy) return;
    const config = readSyncForm();
    if (!(await ensureEndpointReady(config))) return;
    setSyncBusy(true);
    setSyncMessage('Testing connection…');
    try {
      const { count } = await testSyncConnection(config);
      setSyncMessage(`Connection succeeded (${plural(count, 'object')} in folder).`);
    } catch (error) {
      setSyncMessage(`Connection failed: ${error.message}`, true);
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleSyncSubmit(event) {
    event.preventDefault();
    if (syncBusy) return;
    const config = readSyncForm();
    if (passphrase !== confirmPassphrase) {
      setSyncMessage('The passphrases don’t match.', true);
      return;
    }
    if (!(await ensureEndpointReady(config))) return;
    setSyncBusy(true);
    try {
      // With a passphrase, sync is turned on only once the folder is encrypted, so a failure in
      // between can't leave it uploading unencrypted.
      let saved = await saveSyncConfig({ ...config, enabled: !passphrase });
      if (passphrase) {
        setSyncMessage('Saved. Encrypting…');
        try {
          await enterPassphrase(passphrase, { enableSync: true, expected: saved });
        } catch (error) {
          setSyncMessage(error.message, true);
          return;
        }
        saved = await getSyncConfig();
        setPassphrase('');
        setConfirmPassphrase('');
      }
      setSyncState({ enabled: saved.enabled, bucket: saved.bucket, encrypted: Boolean(passphrase) });
      setSyncMessage('Saved. Syncing…');
      const result = await syncNow();
      if (result.ok) {
        setSyncMessage('Sync enabled and up to date.');
      } else if (result.error) {
        setSyncMessage(`Sync error: ${result.error}`, true);
      }
    } finally {
      setSyncBusy(false);
    }
  }

  const activeIdx = stepIndex(currentStep);
  const activeProvider = providerById(selectedProvider);
  const summaryItems = summariseSetup({
    keepAfterRestore,
    importedTabs,
    importedCollections,
    importedFolders,
    syncEnabled: syncState.enabled,
    syncBucket: syncState.bucket,
    syncEncrypted: syncState.encrypted,
  });

  return (
    <div className="max-w-[44rem] mx-auto px-4 pt-8 pb-16">
      <header className="mb-6 flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <img src="icons/icon-48.png" width="36" height="36" alt="" className="rounded-lg" />
          <Text variant="heading" size="lg" as="h1">
            TabStore setup
          </Text>
        </div>

        <ol className="onb-steps grid grid-cols-3 gap-2 list-none m-0 p-0" aria-label="Setup steps">
          {STEPS.map((step) => {
            const idx = stepIndex(step);
            const isActive = idx === activeIdx;
            const isDone = idx < activeIdx;
            return (
              <li key={step} className="min-w-0">
                <button
                  type="button"
                  data-go={step}
                  aria-current={isActive ? 'step' : undefined}
                  onClick={() => showStep(step)}
                  className={[
                    'w-full cursor-pointer rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors',
                    'ring-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-focus',
                    isActive
                      ? 'is-active bg-kumo-info-tint text-kumo-link ring-kumo-brand/40'
                      : isDone
                        ? 'is-done bg-kumo-base text-kumo-default ring-kumo-line hover:bg-kumo-tint'
                        : 'bg-kumo-base text-kumo-subtle ring-kumo-hairline hover:bg-kumo-tint hover:text-kumo-default',
                  ].join(' ')}
                >
                  {STEP_LABELS[step]}
                </button>
              </li>
            );
          })}
        </ol>
      </header>

      <main>
        <section
          className="onb-step"
          data-step="preferences"
          aria-label="Preferences"
          hidden={currentStep !== 'preferences'}
        >
          <LayerCard className="rounded-xl p-6 flex flex-col gap-6">
            <div className="flex flex-col gap-3">
              <label className="flex items-center gap-2.5 cursor-pointer select-none text-sm font-medium text-kumo-default">
                <NativeCheckbox
                  id="onb-keep-after-restore"
                  checked={keepAfterRestore}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setKeepAfterRestore(checked);
                    updateSettings(() => ({ keepAfterRestore: checked }));
                  }}
                />
                <span>Keep collections after restoring</span>
              </label>
            </div>

            <div className="flex flex-col gap-3 border-t border-kumo-hairline pt-6">
              <Text variant="heading" as="h3">
                Import
              </Text>
              <InputArea
                id="onb-import-text"
                ref={importTextRef}
                rows={5}
                aria-label="Text or JSON to import"
                className="w-full font-mono text-sm"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  id="onb-import"
                  type="button"
                  variant="secondary"
                  icon={<UploadSimple size={16} aria-hidden="true" />}
                  onClick={handleImportText}
                >
                  Import
                </Button>
                <label
                  className={[
                    buttonVariants({ variant: 'secondary' }),
                    'pl-2.5 focus-within:ring-2 focus-within:ring-kumo-brand',
                  ].join(' ')}
                >
                  <FileText size={16} aria-hidden="true" />
                  <span>Import file</span>
                  <input
                    id="onb-import-file"
                    ref={importFileRef}
                    type="file"
                    accept=".json,.txt,application/json,text/plain"
                    className="sr-only"
                  />
                </label>
              </div>
              <p
                id="onb-import-result"
                role="status"
                className={[
                  'm-0 min-h-5 text-sm',
                  importStatus.isError ? 'error text-kumo-danger' : 'text-kumo-subtle',
                ].join(' ')}
              >
                {importStatus.text}
              </p>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-kumo-hairline pt-5">
              <Button
                id="onb-skip"
                type="button"
                variant="ghost"
                onClick={() => finishTo('tabstore.html')}
              >
                Skip setup
              </Button>
              <Button
                type="button"
                variant="primary"
                data-nav="next"
                onClick={() => showStep(nextStep(currentStep))}
              >
                Next
                <ArrowRight size={16} aria-hidden="true" />
              </Button>
            </div>
          </LayerCard>
        </section>

        <section
          className="onb-step"
          data-step="sync"
          aria-label="S3 sync"
          hidden={currentStep !== 'sync'}
        >
          <LayerCard className="rounded-xl p-6 flex flex-col gap-6">
            <Banner
              variant="alert"
              size="sm"
              icon={<Warning size={16} aria-hidden="true" />}
              description="Without a passphrase, collections and folders are uploaded unencrypted."
            />

            <div
              id="onb-providers"
              className="grid grid-cols-2 gap-2 sm:grid-cols-4"
              role="group"
              aria-label="S3-compatible provider"
            >
              {S3_PROVIDERS.map((provider) => {
                const pressed = selectedProvider === provider.id;
                return (
                  <Button
                    key={provider.id}
                    type="button"
                    variant={pressed ? 'primary' : 'secondary'}
                    className="w-full justify-center"
                    data-provider={provider.id}
                    aria-pressed={String(pressed)}
                    onClick={() => selectProvider(provider.id)}
                  >
                    {provider.name}
                  </Button>
                );
              })}
            </div>

            <form id="onb-sync-form" onSubmit={handleSyncSubmit} className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input
                  id="onb-sync-endpoint"
                  label="Endpoint"
                  type="url"
                  autoComplete="off"
                  placeholder={activeProvider.endpointPlaceholder}
                  value={endpoint}
                  onChange={(event) => setEndpoint(event.target.value)}
                  className="w-full"
                />
                <Input
                  id="onb-sync-region"
                  label="Region"
                  type="text"
                  autoComplete="off"
                  placeholder={activeProvider.region}
                  value={region}
                  onChange={(event) => setRegion(event.target.value)}
                  className="w-full"
                />
                <Input
                  id="onb-sync-bucket"
                  label="Bucket"
                  type="text"
                  autoComplete="off"
                  value={bucket}
                  onChange={(event) => setBucket(event.target.value)}
                  className="w-full"
                />
                <Input
                  id="onb-sync-folder"
                  label="Folder"
                  type="text"
                  autoComplete="off"
                  value={folder}
                  onChange={(event) => setFolder(event.target.value)}
                  className="w-full"
                />
                <Input
                  id="onb-sync-access-key"
                  label="Access key ID"
                  type="text"
                  autoComplete="off"
                  value={accessKeyId}
                  onChange={(event) => setAccessKeyId(event.target.value)}
                  className="w-full"
                />
                <Input
                  id="onb-sync-secret-key"
                  label="Secret access key"
                  type="password"
                  autoComplete="off"
                  value={secretAccessKey}
                  onChange={(event) => setSecretAccessKey(event.target.value)}
                  className="w-full"
                />
                <Input
                  id="onb-sync-passphrase"
                  label="Encryption passphrase"
                  type="password"
                  autoComplete="new-password"
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                  className="w-full"
                />
                <Input
                  id="onb-sync-confirm"
                  label="Confirm passphrase"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassphrase}
                  onChange={(event) => setConfirmPassphrase(event.target.value)}
                  className="w-full"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  id="onb-sync-test"
                  type="button"
                  variant="secondary"
                  disabled={syncBusy}
                  onClick={handleSyncTest}
                >
                  Test connection
                </Button>
                <Button
                  id="onb-sync-save"
                  type="submit"
                  variant="primary"
                  disabled={syncBusy}
                  icon={<ArrowsClockwise size={16} aria-hidden="true" />}
                >
                  Save and enable sync
                </Button>
              </div>

              <p
                id="onb-sync-status"
                role="status"
                className={[
                  'm-0 min-h-5 text-sm',
                  syncStatus.isError ? 'error text-kumo-danger' : 'text-kumo-subtle',
                ].join(' ')}
              >
                {syncStatus.text}
              </p>
            </form>

            <div className="flex items-center justify-between gap-3 border-t border-kumo-hairline pt-5">
              <Button
                type="button"
                variant="secondary"
                data-nav="prev"
                onClick={() => showStep(prevStep(currentStep))}
              >
                Back
              </Button>
              <Button
                id="onb-sync-next"
                type="button"
                variant={syncState.enabled ? 'primary' : 'secondary'}
                data-nav="next"
                onClick={() => showStep(nextStep(currentStep))}
              >
                {syncState.enabled ? 'Continue' : 'Skip for now'}
              </Button>
            </div>
          </LayerCard>
        </section>

        <section
          className="onb-step"
          data-step="done"
          aria-label="Ready"
          hidden={currentStep !== 'done'}
        >
          <LayerCard className="rounded-xl p-6 flex flex-col gap-6">
            <ul id="onb-summary" className="flex flex-col gap-2 list-none m-0 p-0">
              {summaryItems.map((item) => (
                <li
                  key={item}
                  className="rounded-lg bg-kumo-tint px-3.5 py-2.5 text-sm text-kumo-default ring-1 ring-kumo-hairline"
                >
                  {item}
                </li>
              ))}
            </ul>

            <div className="flex items-center justify-between gap-3 border-t border-kumo-hairline pt-5">
              <Button
                type="button"
                variant="secondary"
                data-nav="prev"
                onClick={() => showStep(prevStep(currentStep))}
              >
                Back
              </Button>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  id="onb-open-options"
                  type="button"
                  variant="secondary"
                  onClick={() => finishTo('options.html')}
                >
                  Open Options
                </Button>
                <Button
                  id="onb-finish"
                  type="button"
                  variant="primary"
                  onClick={() => finishTo('tabstore.html')}
                >
                  Open TabStore
                  <ArrowRight size={16} aria-hidden="true" />
                </Button>
              </div>
            </div>
          </LayerCard>
        </section>
      </main>
    </div>
  );
}
