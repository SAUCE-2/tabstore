import { useEffect, useState } from 'react';
import { Button } from '@cloudflare/kumo/components/button';
import { Empty } from '@cloudflare/kumo/components/empty';
import { Input } from '@cloudflare/kumo/components/input';
import { Text } from '@cloudflare/kumo/components/text';
import { ArrowSquareOut, Tray } from '@phosphor-icons/react';
import { currentWindowId, isFirefox, openPage } from '../../lib/actions.js';
import { clickSelection, defaultPopupSelection, siteOf, tabsInScope, tabsToSave, unlockedCollections } from '../../lib/collections.js';
import { faviconSrc } from '../../lib/favicons.js';
import { plural } from '../../lib/format.js';
import { destinationLabel, saveChosenMessage, saveError, windowIdFrom } from '../../lib/popup.js';
import { api, getCollections, getSettings } from '../../lib/store.js';
import { CheckboxField, NativeCheckbox, NativeSelect } from '../components/Controls.jsx';
import { Favicon } from '../components/Favicon.jsx';

const extensionUrl = api.runtime.getURL('');

async function loadTabs() {
  const windowId = windowIdFrom(location.search) ?? (await currentWindowId());
  const [windowTabs, settings, collections] = await Promise.all([
    api.tabs.query(windowId == null ? {} : { windowId }),
    getSettings(),
    getCollections(),
  ]);
  const saveable = tabsToSave(tabsInScope('window', windowTabs), extensionUrl, settings.excludedSites, {
    savePinnedTabs: settings.savePinnedTabs,
    isFirefox,
  });
  return { windowId, saveable, checked: defaultPopupSelection(windowTabs, saveable), targets: unlockedCollections(collections), error: '' };
}

async function sendSave(message) {
  try {
    return saveError(await api.runtime.sendMessage(message));
  } catch (error) {
    return saveError({ error: error.message });
  }
}

export function PopupApp() {
  // The window's saveable tabs and the collections they can go into.
  const [choices, setChoices] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [error, setError] = useState('');

  useEffect(() => {
    loadTabs()
      .catch((err) => ({ windowId: undefined, saveable: [], checked: new Set(), targets: [], error: err.message || 'Could not load tabs.' }))
      .then((next) => {
        setChoices(next);
        setSelected(next.checked);
        setError(next.error);
      });
  }, []);

  useEffect(() => {
    if (choices) document.documentElement.dataset.ready = 'true';
  }, [choices]);

  if (!choices) return null;

  const choose = (next) => {
    setSelected(next);
    setError('');
  };

  const save = async (choice) => {
    setError('');
    const problem = await sendSave(saveChosenMessage({ windowId: choices.windowId, selected, ...choice }));
    if (problem) setError(problem);
    else window.close();
    return problem;
  };

  return (
    <div className="flex max-h-[36rem] w-96 max-w-full flex-col bg-kumo-canvas text-kumo-default">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-kumo-hairline bg-kumo-base px-3.5 py-2.5">
        <Text variant="heading" as="h1" DANGEROUS_className="m-0 text-sm font-semibold tracking-tight text-kumo-default">
          TabStore
        </Text>
        <Button
          id="open-tabstore"
          variant="ghost"
          size="sm"
          icon={<ArrowSquareOut size={14} aria-hidden="true" />}
          onClick={async () => {
            await openPage(choices.windowId);
            window.close();
          }}
        >
          Open TabStore
        </Button>
      </header>

      <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <TabPicker tabs={choices.saveable} selected={selected} onChange={choose} />
      </main>

      <footer className="shrink-0 border-t border-kumo-hairline bg-kumo-base p-3.5">
        <SaveForm targets={choices.targets} count={selected.size} error={error} onChange={() => setError('')} onSave={save} />
      </footer>
    </div>
  );
}

function TabPicker({ tabs, selected, onChange }) {
  const toggle = (id) => onChange(clickSelection({ selected }, [], id, { toggle: true }).selected);
  const count = selected.size;
  return (
    <>
      <div
        id="tabs-bar"
        hidden={tabs.length === 0}
        className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-kumo-hairline bg-kumo-canvas/95 px-3.5 py-2 backdrop-blur-xs"
      >
        <Text id="tab-count" as="span" variant="secondary" size="xs" DANGEROUS_className="font-medium tabular-nums">
          {`${count} of ${plural(tabs.length, 'tab')}`}
        </Text>
        <div className="flex items-center gap-1">
          <Button
            id="select-all"
            variant="ghost"
            size="xs"
            disabled={count === tabs.length}
            onClick={() => onChange(new Set(tabs.map((t) => t.id)))}
          >
            Select all
          </Button>
          <Button id="select-none" variant="ghost" size="xs" disabled={count === 0} onClick={() => onChange(new Set())}>
            Select none
          </Button>
        </div>
      </div>

      <ul id="tab-list" hidden={tabs.length === 0} className="m-0 list-none space-y-0.5 p-1.5">
        {tabs.map((tab) => (
          <li key={tab.id}>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-kumo-tint">
              <NativeCheckbox className="pick" data-id={String(tab.id)} checked={selected.has(tab.id)} onChange={() => toggle(tab.id)} />
              <Favicon src={faviconSrc(tab.url, { isFirefox, extensionUrl, liveFavIconUrl: tab.favIconUrl })} />
              <span className="min-w-0 flex-1">
                <span className="popup-tab-title block truncate text-sm font-medium text-kumo-default">{tab.title || tab.url}</span>
                <span className="popup-tab-url block truncate text-xs text-kumo-subtle">{siteOf(tab.url) || tab.url}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>

      <div id="empty" hidden={tabs.length > 0} className="p-3">
        <Empty size="sm" icon={<Tray size={24} className="text-kumo-subtle" aria-hidden="true" />} title="No tabs to save." />
      </div>
    </>
  );
}

// `onSave` gets { destination, name, closeTabs } and resolves to why saving failed, or ''.
function SaveForm({ targets, count, error, onChange, onSave }) {
  const [destination, setDestination] = useState('');
  const [name, setName] = useState('');
  const [closeTabs, setCloseTabs] = useState(true);
  const [saving, setSaving] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    if (await onSave({ destination, name, closeTabs })) setSaving(false);
  };

  return (
    <form id="save-form" className="flex flex-col gap-2.5" onSubmit={submit}>
      <NativeSelect
        id="destination"
        aria-label="Collection"
        className="w-full"
        value={destination}
        onChange={(event) => {
          setDestination(event.target.value);
          onChange();
        }}
      >
        <option value="">New collection</option>
        {targets.map((collection) => (
          <option key={collection.id} value={collection.id}>
            {destinationLabel(collection)}
          </option>
        ))}
      </NativeSelect>

      <Input
        id="collection-name"
        type="text"
        placeholder="Collection name"
        aria-label="Collection name"
        maxLength={200}
        autoComplete="off"
        value={name}
        onChange={(event) => setName(event.target.value)}
        hidden={destination !== ''}
        className="w-full text-sm"
      />

      <CheckboxField
        id="close-tabs"
        label="Close saved tabs"
        checked={closeTabs}
        onChange={(event) => setCloseTabs(event.target.checked)}
      />

      <p id="error" role="alert" hidden={!error} className="m-0 text-xs font-medium text-kumo-danger">
        {error}
      </p>

      <Button id="save" variant="primary" type="submit" disabled={count === 0 || saving} className="w-full justify-center">
        Save
      </Button>
    </form>
  );
}
