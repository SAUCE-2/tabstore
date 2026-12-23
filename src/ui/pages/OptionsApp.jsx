import { useEffect, useReducer, useRef, useState } from 'react';
import { Button } from '@cloudflare/kumo/components/button';
import { LayerCard } from '@cloudflare/kumo/components/layer-card';
import { Text } from '@cloudflare/kumo/components/text';
import { ArrowSquareOut, ArrowsClockwise, DownloadSimple, X } from '@phosphor-icons/react';
import { isFirefox, privateWindowNeedsPermission } from '../../lib/actions.js';
import { COPY_FORMATS, exportJson, exportText } from '../../lib/collections.js';
import { failure, info } from '../../lib/format.js';
import { S3_PROVIDERS, SYNC_GUIDE_URL } from '../../lib/onboarding.js';
import { shortcutSettingsHint } from '../../lib/shortcuts.js';
import { api, getCollections, getSettings, getTree, onStorageChanged, updateSettings } from '../../lib/store.js';
import { encryptionView, passphraseProblem, readSyncForm, syncStatusMessage } from '../../lib/sync-form.js';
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
  saveSyncConfig,
  setKeyUntilBrowserCloses,
  syncNow,
} from '../../lib/sync.js';
import { CheckboxField, NativeSelect, StatusText, TextField, fieldLabelClass } from '../components/Controls.jsx';
import { ImportForm } from '../components/ImportForm.jsx';
import { ReadFailure } from '../components/ReadFailure.jsx';
import { SyncFields, endpointReady, testConnection } from '../components/SyncFields.jsx';

// Options has no provider presets, so its sync form uses the default preset's placeholders and region.
const PROVIDER = S3_PROVIDERS[0];

const SETTINGS_KEYS = ['settings'];
const SYNC_CONFIG_KEYS = [SYNC_CONFIG_KEY];
const SYNC_STATUS_KEYS = [SYNC_STATUS_KEY, SYNC_CONFLICTS_KEY];
const NO_KEYS = [];

async function readSyncStatus() {
  const [status, conflicts] = await Promise.all([getSyncStatus(), getSyncConflicts()]);
  return syncStatusMessage(status, conflicts);
}

async function checkEncryption(config) {
  try {
    return await getEncryptionStatus(config);
  } catch (error) {
    return { error: error.message };
  }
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

// What `read` resolves to, read again whenever one of the storage `keys` changes, with a setter for
// changes the page shows before storage has them. Undefined until the first read. When the latest
// read failed, the value stays as it was and the third item reads it again; else that is null.
// OptionsContent then says so, above the options if it has them all or else in their place.
function useStored(read, keys) {
  const [value, setValue] = useState();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    let active = true;
    let reads = 0;
    const load = async () => {
      const id = ++reads;
      const isLatest = () => active && id === reads;
      try {
        const next = await read();
        if (!isLatest()) return;
        setValue(next);
        setFailed(false);
      } catch {
        if (isLatest()) setFailed(true);
      }
    };
    load();
    const unsubscribe = onStorageChanged((changes) => {
      if (keys.some((key) => changes[key])) load();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [read, keys, attempt]);
  return [value, setValue, failed ? retry : null];
}

function Card({ title, action, children }) {
  return (
    <LayerCard render={<section />} className="rounded-xl border border-kumo-hairline p-5 ring-1 ring-kumo-line">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Text variant="heading" as="h2" DANGEROUS_className="text-base">
          {title}
        </Text>
        {action}
      </div>
      {children}
    </LayerCard>
  );
}

export function OptionsContent({ onClose }) {
  const [settings, setSettings, retrySettings] = useStored(getSettings, SETTINGS_KEYS);
  const [needsPrivatePerm, , retryPrivatePerm] = useStored(privateWindowNeedsPermission, NO_KEYS);
  const [syncConfig, setSyncConfig, retrySyncConfig] = useStored(getSyncConfig, SYNC_CONFIG_KEYS);
  const [syncMessage, setSyncMessage, retrySyncMessage] = useStored(readSyncStatus, SYNC_STATUS_KEYS);
  const loaded = [settings, needsPrivatePerm, syncConfig, syncMessage].every((value) => value !== undefined);
  const retries = [retrySettings, retryPrivatePerm, retrySyncConfig, retrySyncMessage].filter(Boolean);
  const failed = retries.length > 0;

  useEffect(() => {
    if (!onClose && (loaded || failed)) document.documentElement.dataset.ready = 'true';
  }, [onClose, loaded, failed]);

  const unread = failed && (
    <ReadFailure id="options-unread" message="Couldn’t read your options." onRetry={() => retries.forEach((retry) => retry())} />
  );
  if (!loaded) return unread || null;
  const syncReady = syncConfig.enabled && isConfigured(syncConfig);

  return (
    <>
      {unread}
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Text variant="heading" size="lg" as={onClose ? 'h2' : 'h1'}>
          {onClose ? 'Options' : 'TabStore options'}
        </Text>
        <div className="flex items-center gap-2">
          <Button
            id="open-onboarding"
            variant="secondary"
            type="button"
            className="text-sm"
            onClick={() => api.tabs.create({ url: api.runtime.getURL('onboarding.html') })}
          >
            Setup guide
          </Button>
          {onClose ? (
            <Button
              id="close-options"
              variant="ghost"
              shape="square"
              type="button"
              title="Close options"
              aria-label="Close options"
              icon={<X size={17} aria-hidden="true" />}
              onClick={onClose}
            />
          ) : null}
        </div>
      </header>

      <div className="flex flex-col gap-4">
        <SettingsCards settings={settings} setSettings={setSettings} needsPrivatePerm={needsPrivatePerm} />

        <Card
          title="S3-compatible sync"
          action={
            <a
              id="sync-guide"
              href={SYNC_GUIDE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sm font-medium text-kumo-link hover:underline"
            >
              Bucket setup guide
              <ArrowSquareOut size={14} aria-hidden="true" />
            </a>
          }
        >
          <SyncForm config={syncConfig} ready={syncReady} onSaved={setSyncConfig} message={syncMessage} setMessage={setSyncMessage} />
          <EncryptionForm config={syncConfig} ready={syncReady} setSyncMessage={setSyncMessage} />
        </Card>

        <Card title="Export">
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              id="export-json"
              variant="secondary"
              type="button"
              className="text-sm"
              onClick={async () => downloadFile(exportJson(await getTree()), 'application/json', 'json')}
              icon={<DownloadSimple size={16} aria-hidden="true" />}
            >
              Download JSON
            </Button>
            <Button
              id="export"
              variant="secondary"
              type="button"
              className="text-sm"
              onClick={async () => downloadFile(exportText(await getCollections()), 'text/plain', 'txt')}
              icon={<DownloadSimple size={16} aria-hidden="true" />}
            >
              Download text
            </Button>
          </div>
        </Card>

        <Card title="Import">
          <ImportForm />
        </Card>
      </div>
    </>
  );
}

export function OptionsApp() {
  return (
    <main className="mx-auto max-w-[48rem] px-4 pt-6 pb-16">
      <OptionsContent />
    </main>
  );
}

function SettingsCards({ settings, setSettings, needsPrivatePerm }) {
  // Shown at once, then stored. `change` gets the current settings and returns the fields to change.
  const update = (change) => {
    setSettings((prev) => ({ ...prev, ...change(prev) }));
    updateSettings(change);
  };
  const patch = (fields) => update(() => fields);
  const removeSite = (site) => update((s) => ({ excludedSites: s.excludedSites.filter((x) => x !== site) }));

  return (
    <>
      <Card title="Saving">
        <div className="flex flex-col gap-3">
          <label className="flex flex-wrap items-center gap-2.5 text-sm text-kumo-default">
            <span>Toolbar button</span>
            <NativeSelect
              id="toolbar-action"
              value={settings.toolbarAction}
              onChange={(e) => patch({ toolbarAction: e.target.value })}
            >
              <option value="window">Save all tabs in this window</option>
              <option value="smart">Save selected tabs, or all tabs in this window</option>
              <option value="current">Save only the current tab</option>
              <option value="popup">Choose tabs and collection in a popup</option>
            </NativeSelect>
          </label>
          <CheckboxField
            id="skip-duplicates"
            label="Skip tabs already saved"
            checked={settings.skipDuplicates}
            onChange={(e) => patch({ skipDuplicates: e.target.checked })}
          />
          <CheckboxField
            id="save-pinned-tabs"
            label="Save pinned tabs"
            checked={settings.savePinnedTabs}
            onChange={(e) => patch({ savePinnedTabs: e.target.checked })}
          />
        </div>
      </Card>

      <Card title="Restoring">
        <div className="flex flex-col gap-3">
          <CheckboxField
            id="keep-after-restore"
            label="Keep collections after restoring"
            checked={settings.keepAfterRestore}
            onChange={(e) => patch({ keepAfterRestore: e.target.checked })}
          />
          <CheckboxField
            id="discard-restored-tabs"
            label="Unload restored tabs to save memory"
            checked={settings.discardRestoredTabs}
            onChange={(e) => patch({ discardRestoredTabs: e.target.checked })}
          />
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 pt-1 sm:grid-cols-2">
            <label className={fieldLabelClass}>
              <span>Default restore target</span>
              <NativeSelect
                id="restore-target"
                className="w-full"
                value={settings.restoreTarget}
                onChange={(e) => patch({ restoreTarget: e.target.value })}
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
                onChange={(e) => patch({ focusClickedTab: e.target.value === 'foreground' })}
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
      </Card>

      <Card title="Keyboard shortcuts">
        <p id="shortcuts-hint" className="m-0 text-sm text-kumo-default">
          {shortcutSettingsHint(isFirefox)}
        </p>
      </Card>

      <Card title="Display">
        <label className="inline-flex items-center gap-2.5 text-sm text-kumo-default">
          <span>Show URLs</span>
          <NativeSelect id="url-display" value={settings.urlDisplay} onChange={(e) => patch({ urlDisplay: e.target.value })}>
            <option value="full">Full</option>
            <option value="domain">Domain only</option>
            <option value="none">Hidden</option>
          </NativeSelect>
        </label>
      </Card>

      <Card title="Copy format">
        <NativeSelect
          id="copy-format"
          aria-label="Copy format"
          value={COPY_FORMATS.includes(settings.copyFormat) ? settings.copyFormat : 'url-title'}
          onChange={(e) => patch({ copyFormat: e.target.value })}
        >
          <option value="url-title">URL | Title</option>
          <option value="title-url">Title | URL</option>
          <option value="url">URL only</option>
          <option value="markdown">Markdown</option>
          <option value="rich">Rich links</option>
        </NativeSelect>
      </Card>

      <Card title="Sites never saved">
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
                onClick={() => removeSite(site)}
                icon={<X size={14} weight="bold" aria-hidden="true" />}
              />
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

// `config` is the saved sync settings; the form starts again from them whenever they change.
function SyncForm({ config, ready, onSaved, message, setMessage }) {
  const [form, setForm] = useState(config);
  useEffect(() => setForm(config), [config]);
  const change = (fields) => setForm((prev) => ({ ...prev, ...fields }));

  const save = async (event) => {
    event.preventDefault();
    const typed = { ...readSyncForm(form, PROVIDER), enabled: form.enabled, intervalMinutes: form.intervalMinutes };
    if (typed.enabled && !(await endpointReady(typed, setMessage))) return;
    const saved = await saveSyncConfig(typed);
    onSaved(saved);
    setMessage(info(saved.enabled ? 'Saved. Syncing…' : 'Saved.'));
    if (saved.enabled) await syncNow();
  };

  const syncNowClick = async () => {
    setMessage(info('Syncing…'));
    await syncNow();
  };

  return (
    <form id="sync-form" onSubmit={save} className="flex flex-col gap-3.5">
      <CheckboxField id="sync-enabled" label="Enable sync" checked={form.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        <SyncFields idPrefix="sync-" form={form} provider={PROVIDER} onChange={change} />
        <TextField
          id="sync-interval"
          label="Sync every (minutes)"
          type="number"
          min="1"
          max="1440"
          step="1"
          value={form.intervalMinutes}
          onChange={(e) => change({ intervalMinutes: e.target.value })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2.5 pt-1">
        <Button id="sync-save" variant="primary" type="submit" className="text-sm">
          Save
        </Button>
        <Button
          id="sync-test"
          variant="secondary"
          type="button"
          className="text-sm"
          onClick={() => testConnection(readSyncForm(form, PROVIDER), setMessage)}
        >
          Test connection
        </Button>
        <Button
          id="sync-now"
          variant="secondary"
          type="button"
          className="text-sm"
          disabled={!ready}
          onClick={syncNowClick}
          icon={<ArrowsClockwise size={16} aria-hidden="true" />}
        >
          Sync now
        </Button>
      </div>
      <StatusText id="sync-status" message={message} />
    </form>
  );
}

function EncryptionForm({ config, ready, setSyncMessage }) {
  const [status, setStatus] = useState(null);
  const [message, setMessage] = useState(info(''));
  const [untilBrowserCloses, setUntilBrowserCloses] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checks, recheck] = useReducer((n) => n + 1, 0);
  const passphraseRef = useRef(null);
  const confirmRef = useRef(null);

  useEffect(() => {
    let current = true;
    const show = (next) => {
      if (!current) return;
      setStatus(next);
      setMessage(encryptionView(next).message);
      setUntilBrowserCloses(Boolean(next?.untilBrowserCloses));
    };
    if (ready) checkEncryption(config).then(show);
    else show(null);
    return () => {
      current = false;
    };
  }, [config, ready, checks]);

  const view = encryptionView(status);

  const submit = async (event) => {
    event.preventDefault();
    const passphrase = passphraseRef.current.value;
    const problem = passphraseProblem(passphrase, confirmRef.current.value, view.askConfirm);
    if (problem) {
      setMessage(failure(problem));
      return;
    }
    setBusy(true);
    setMessage(info(view.progress));
    try {
      await enterPassphrase(passphrase, { untilBrowserCloses });
      passphraseRef.current.value = '';
      confirmRef.current.value = '';
      recheck();
      setSyncMessage(info('Syncing…'));
      await syncNow();
    } catch (error) {
      setMessage(failure(error.message));
    } finally {
      setBusy(false);
    }
  };

  const changeSession = (event) => {
    setUntilBrowserCloses(event.target.checked);
    if (view.holdsKey) setKeyUntilBrowserCloses(event.target.checked);
  };

  const forget = async () => {
    await forgetPassphrase();
    recheck();
  };

  return (
    <form
      id="encryption-form"
      hidden={!ready}
      onSubmit={submit}
      className="mt-5 flex flex-col gap-3 border-t border-kumo-hairline pt-4"
    >
      <Text variant="heading" as="h3" DANGEROUS_className="text-sm">
        Encryption
      </Text>
      <StatusText id="encryption-state" message={message} />
      <div id="encryption-fields" hidden={!view.askPassphrase} className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        <TextField ref={passphraseRef} id="encryption-passphrase" label="Passphrase" type="password" autoComplete="new-password" />
        <div id="encryption-confirm-label" hidden={!view.askConfirm}>
          <TextField ref={confirmRef} id="encryption-confirm" label="Confirm passphrase" type="password" autoComplete="new-password" />
        </div>
      </div>
      <CheckboxField
        id="encryption-session"
        label="Forget the passphrase when the browser closes"
        hidden={!view.canChooseSession}
        checked={untilBrowserCloses}
        onChange={changeSession}
      />
      <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
        <Button
          id="encryption-submit"
          variant="primary"
          type="submit"
          className="text-sm"
          hidden={!view.askPassphrase}
          disabled={busy}
        >
          {view.submitLabel}
        </Button>
        <Button
          id="encryption-forget"
          variant="secondary"
          type="button"
          className="text-sm"
          hidden={!view.holdsKey}
          onClick={forget}
        >
          Forget passphrase
        </Button>
      </div>
    </form>
  );
}
