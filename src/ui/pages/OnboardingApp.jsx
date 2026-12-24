import { useEffect, useReducer, useRef, useState } from 'react';
import { Banner } from '@cloudflare/kumo/components/banner';
import { Button } from '@cloudflare/kumo/components/button';
import { LayerCard } from '@cloudflare/kumo/components/layer-card';
import { Text } from '@cloudflare/kumo/components/text';
import { ArrowRight, ArrowSquareOut, Warning } from '@phosphor-icons/react';
import { failure, info } from '../../lib/format.js';
import {
  S3_PROVIDERS,
  STEPS,
  SYNC_GUIDE_URL,
  detectProvider,
  nextStep,
  prevStep,
  shouldSubmitSync,
  summariseSetup,
  switchRegion,
} from '../../lib/onboarding.js';
import { api, getSettings, onStorageChanged, updateSettings } from '../../lib/store.js';
import { firstSyncMessage, passphraseMismatch, readSyncForm } from '../../lib/sync-form.js';
import { enterPassphrase, getSyncConfig, isConfigured, saveSyncConfig, syncNow } from '../../lib/sync.js';
import { CheckboxField, StatusText, TextField } from '../components/Controls.jsx';
import { ImportForm } from '../components/ImportForm.jsx';
import { ReadFailure } from '../components/ReadFailure.jsx';
import { SyncFields, endpointReady, testConnection } from '../components/SyncFields.jsx';

const STEP_LABELS = { preferences: 'Preferences', sync: 'S3 sync', done: 'Ready' };
const footerClass = 'flex items-center justify-between gap-3 border-t border-kumo-hairline pt-5';

function finishTo(page) {
  location.href = api.runtime.getURL(page);
}

// What the summary says about sync: null while it is off.
const syncedTo = (config, encrypted) => (config.enabled && isConfigured(config) ? { bucket: config.bucket, encrypted } : null);

// Saves the bucket settings and turns sync on. With a passphrase, sync is turned on only once the
// folder is encrypted, so a failure in between can't leave it uploading unencrypted. Resolves to
// the saved settings, or null when encrypting failed.
async function enableSync(config, passphrase, show) {
  const saved = await saveSyncConfig({ ...config, enabled: !passphrase });
  if (!passphrase) return saved;
  show(info('Saved. Encrypting…'));
  try {
    await enterPassphrase(passphrase, { enableSync: true, expected: saved });
  } catch (error) {
    show(failure(error.message));
    return null;
  }
  return getSyncConfig();
}

export function OnboardingApp() {
  const [savedConfig, setSavedConfig] = useState(null);
  const [step, setStep] = useState(STEPS[0]);
  const [keepAfterRestore, setKeepAfterRestore] = useState(false);
  const [imports, setImports] = useState([]);
  const [sync, setSync] = useState(null);
  const [importing, setImporting] = useState(false);
  const [unread, setUnread] = useState(false);
  const [attempt, retry] = useReducer((n) => n + 1, 0);
  const importRef = useRef(null);

  useEffect(() => {
    let active = true;
    Promise.all([getSettings(), getSyncConfig()])
      .then(([settings, config]) => {
        if (!active) return;
        setKeepAfterRestore(settings.keepAfterRestore);
        setSync(syncedTo(config, false));
        setSavedConfig(config);
      })
      .catch(() => active && setUnread(true));
    const unsubscribe = onStorageChanged((changes) => {
      if (changes.settings) getSettings().then((s) => active && setKeepAfterRestore(s.keepAfterRestore));
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [attempt]);

  useEffect(() => {
    if (savedConfig || unread) document.documentElement.dataset.ready = 'true';
  }, [savedConfig, unread]);

  if (!savedConfig) return unread ? <ReadFailure id="setup-unread" message="Couldn’t read your options." onRetry={retry} /> : null;

  const toggleKeep = (event) => {
    const checked = event.target.checked;
    setKeepAfterRestore(checked);
    updateSettings(() => ({ keepAfterRestore: checked }));
  };

  const advanceFromPreferences = async () => {
    setImporting(true);
    try {
      if (await importRef.current?.submitPending()) setStep(nextStep(step));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="max-w-[44rem] mx-auto px-4 pt-8 pb-16">
      <header className="mb-6 flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <img src="icons/icon-48.png" width="36" height="36" alt="" className="rounded-lg" />
          <Text variant="heading" size="lg" as="h1">
            TabStore setup
          </Text>
        </div>
        <StepList current={step} onGo={setStep} />
      </header>

      <main>
        <Step name="preferences" current={step}>
          <CheckboxField
            id="onb-keep-after-restore"
            label="Keep collections after restoring"
            checked={keepAfterRestore}
            onChange={toggleKeep}
          />
          <div className="flex flex-col gap-3 border-t border-kumo-hairline pt-6">
            <Text variant="heading" as="h3">
              Import
            </Text>
            <ImportForm
              ref={importRef}
              idPrefix="onb-"
              showImportButton={false}
              onImported={(counts) => setImports((list) => [...list, counts])}
            />
          </div>
          <div className={footerClass}>
            <Button id="onb-skip" type="button" variant="ghost" onClick={() => finishTo('tabstore.html')}>
              Skip setup
            </Button>
            <Button type="button" variant="primary" data-nav="next" disabled={importing} onClick={advanceFromPreferences}>
              Next
              <ArrowRight size={16} aria-hidden="true" />
            </Button>
          </div>
        </Step>

        <Step name="sync" current={step}>
          <SyncStep
            config={savedConfig}
            onSynced={setSync}
            onBack={() => setStep(prevStep(step))}
            onNext={() => setStep(nextStep(step))}
          />
        </Step>

        <Step name="done" current={step}>
          <ul id="onb-summary" className="flex flex-col gap-2 list-none m-0 p-0">
            {summariseSetup({ keepAfterRestore, imports, sync }).map((item) => (
              <li key={item} className="rounded-lg bg-kumo-tint px-3.5 py-2.5 text-sm text-kumo-default ring-1 ring-kumo-hairline">
                {item}
              </li>
            ))}
          </ul>
          <div className={footerClass}>
            <Button type="button" variant="secondary" data-nav="prev" onClick={() => setStep(prevStep(step))}>
              Back
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <Button id="onb-open-options" type="button" variant="secondary" onClick={() => finishTo('options.html')}>
                Open Options
              </Button>
              <Button id="onb-finish" type="button" variant="primary" onClick={() => finishTo('tabstore.html')}>
                Open TabStore
                <ArrowRight size={16} aria-hidden="true" />
              </Button>
            </div>
          </div>
        </Step>
      </main>
    </div>
  );
}

const stepClass = (index, active) => {
  if (index === active) return 'bg-kumo-info-tint text-kumo-link ring-kumo-brand/40';
  if (index < active) return 'bg-kumo-base text-kumo-default ring-kumo-line hover:bg-kumo-tint';
  return 'bg-kumo-base text-kumo-subtle ring-kumo-hairline hover:bg-kumo-tint hover:text-kumo-default';
};

function StepList({ current, onGo }) {
  const active = STEPS.indexOf(current);
  return (
    <ol className="onb-steps grid grid-cols-3 gap-2 list-none m-0 p-0" aria-label="Setup steps">
      {STEPS.map((step, index) => (
        <li key={step} className="min-w-0">
          <button
            type="button"
            data-go={step}
            aria-current={index === active ? 'step' : undefined}
            onClick={() => onGo(step)}
            className={[
              'w-full cursor-pointer rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors',
              'ring-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-focus',
              stepClass(index, active),
            ].join(' ')}
          >
            {`${index + 1}. ${STEP_LABELS[step]}`}
          </button>
        </li>
      ))}
    </ol>
  );
}

function Step({ name, current, children }) {
  return (
    <section data-step={name} aria-label={STEP_LABELS[name]} hidden={current !== name}>
      <LayerCard className="rounded-xl p-6 flex flex-col gap-6">{children}</LayerCard>
    </section>
  );
}

// `onSynced` receives a state updater for the summary line after saving sync settings.
function SyncStep({ config, onSynced, onBack, onNext }) {
  const [provider, setProvider] = useState(() => detectProvider(config.endpoint));
  const [baseline, setBaseline] = useState(config);
  const [form, setForm] = useState(config);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [message, setMessage] = useState(info(''));
  const [busy, setBusy] = useState(false);
  const change = (fields) => setForm((prev) => ({ ...prev, ...fields }));

  const pick = (next) => {
    change({ region: switchRegion(form.region, provider, next) });
    setProvider(next);
  };

  const test = async () => {
    setBusy(true);
    await testConnection(readSyncForm(form, provider), setMessage);
    setBusy(false);
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!shouldSubmitSync({ saved: baseline, form, provider, passphrase, confirm })) {
      onNext();
      return;
    }
    const typed = readSyncForm(form, provider);
    const mismatch = passphraseMismatch(passphrase, confirm);
    if (mismatch) {
      setMessage(failure(mismatch));
      return;
    }
    if (!(await endpointReady(typed, setMessage))) return;
    setBusy(true);
    try {
      const saved = await enableSync(typed, passphrase, setMessage);
      if (!saved) return;
      const encrypted = Boolean(passphrase);
      setPassphrase('');
      setConfirm('');
      onSynced((prev) => syncedTo(saved, encrypted || Boolean(prev?.encrypted)));
      setMessage(info('Saved. Syncing…'));
      const result = await syncNow();
      setMessage(firstSyncMessage(result));
      if (result.error) return;
      setBaseline(saved);
      onNext();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Banner
        variant="alert"
        size="sm"
        icon={<Warning size={16} aria-hidden="true" />}
        description="Without a passphrase, collections, folders and settings are uploaded unencrypted."
      />

      <div id="onb-providers" className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="group" aria-label="S3-compatible provider">
        {S3_PROVIDERS.map((preset) => (
          <Button
            key={preset.id}
            type="button"
            variant={preset === provider ? 'primary' : 'secondary'}
            className="w-full justify-center"
            data-provider={preset.id}
            aria-pressed={String(preset === provider)}
            onClick={() => pick(preset)}
          >
            {preset.name}
          </Button>
        ))}
      </div>

      <form id="onb-sync-form" onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <SyncFields idPrefix="onb-sync-" form={form} provider={provider} onChange={change} />
          <TextField
            id="onb-sync-passphrase"
            label="Encryption passphrase"
            type="password"
            autoComplete="new-password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
          />
          <TextField
            id="onb-sync-confirm"
            label="Confirm passphrase"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button id="onb-sync-test" type="button" variant="secondary" disabled={busy} onClick={test}>
            Test connection
          </Button>
          <a
            id="onb-sync-guide"
            href={`${SYNC_GUIDE_URL}${provider.guideHash}`}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-kumo-link hover:underline"
          >
            Bucket setup guide
            <ArrowSquareOut size={14} aria-hidden="true" />
          </a>
        </div>
        <StatusText id="onb-sync-status" message={message} />
      </form>

      <div className={footerClass}>
        <Button type="button" variant="secondary" data-nav="prev" disabled={busy} onClick={onBack}>
          Back
        </Button>
        <Button id="onb-sync-next" type="submit" form="onb-sync-form" variant="primary" data-nav="next" disabled={busy}>
          Next
          <ArrowRight size={16} aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}
