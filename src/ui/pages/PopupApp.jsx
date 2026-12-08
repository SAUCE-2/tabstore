import { useEffect, useMemo, useState } from 'react';
import { Button } from '@cloudflare/kumo/components/button';
import { Empty } from '@cloudflare/kumo/components/empty';
import { Input } from '@cloudflare/kumo/components/input';
import { Text } from '@cloudflare/kumo/components/text';
import { ArrowSquareOut, Tray } from '@phosphor-icons/react';
import { currentWindowId, isFirefox, openPage } from '../../lib/actions.js';
import { defaultPopupSelection, siteOf, tabsInScope, tabsToSave, unlockedCollections } from '../../lib/collections.js';
import { faviconSrc } from '../../lib/favicons.js';
import { api, getCollections, getSettings } from '../../lib/store.js';
import { NativeCheckbox, NativeSelect } from '../components/Controls.jsx';
import { Favicon } from '../components/Favicon.jsx';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const label = (collection) => collection.name || dateFormat.format(collection.createdAt);

async function resolveWindowId() {
  const param = Number(new URLSearchParams(location.search).get('windowId'));
  return Number.isInteger(param) && param > 0 ? param : currentWindowId();
}

export function PopupApp() {
  const extensionUrl = useMemo(() => api.runtime.getURL(''), []);
  const [loaded, setLoaded] = useState(false);
  const [windowId, setWindowId] = useState(undefined);
  const [saveable, setSaveable] = useState([]);
  const [selected, setSelected] = useState(() => new Set());
  const [targets, setTargets] = useState([]);
  const [destination, setDestination] = useState('');
  const [collectionName, setCollectionName] = useState('');
  const [closeTabs, setCloseTabs] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const resolvedWindowId = await resolveWindowId();
        const [windowTabs, settings, collections] = await Promise.all([
          api.tabs.query(resolvedWindowId == null ? {} : { windowId: resolvedWindowId }),
          getSettings(),
          getCollections(),
        ]);
        if (cancelled) return;
        const nextSaveable = tabsToSave(tabsInScope('window', windowTabs), extensionUrl, settings.excludedSites, {
          savePinnedTabs: settings.savePinnedTabs,
          isFirefox,
        });
        setWindowId(resolvedWindowId);
        setSaveable(nextSaveable);
        setSelected(defaultPopupSelection(nextSaveable));
        setTargets(unlockedCollections(collections));
        setLoaded(true);
      } catch (err) {
        if (cancelled) return;
        setError(err?.message || 'Could not load tabs.');
        setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [extensionUrl]);

  useEffect(() => {
    if (loaded) {
      document.documentElement.dataset.ready = 'true';
    }
  }, [loaded]);

  const total = saveable.length;
  const count = selected.size;

  const toggleTab = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setError('');
  };

  const handleSelectAll = () => {
    setSelected(new Set(saveable.map((t) => t.id)));
    setError('');
  };

  const handleSelectNone = () => {
    setSelected(new Set());
    setError('');
  };

  const handleDestinationChange = (event) => {
    setDestination(event.target.value);
    setError('');
  };

  const handleOpenTabStore = async () => {
    await openPage(windowId);
    window.close();
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!selected.size || saving) return;
    setError('');
    setSaving(true);
    const collectionId = destination || null;
    const name = collectionId ? '' : collectionName;
    try {
      const result = await api.runtime.sendMessage({
        type: 'save-chosen',
        windowId,
        tabIds: [...selected],
        collectionId,
        name,
        closeTabs,
      });
      if (result?.ok) {
        window.close();
        return;
      }
      setError(result?.error || 'Could not save tabs.');
    } catch (err) {
      setError(err?.message || 'Could not save tabs.');
    }
    setSaving(false);
  };

  return (
    <div className="flex max-h-[36rem] w-96 max-w-full flex-col bg-kumo-canvas text-kumo-default">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-kumo-hairline bg-kumo-base px-3.5 py-2.5">
        <Text
          variant="heading"
          as="h1"
          DANGEROUS_className="m-0 text-sm font-semibold tracking-tight text-kumo-default"
        >
          TabStore
        </Text>
        <Button
          id="open-tabstore"
          variant="ghost"
          size="sm"
          icon={<ArrowSquareOut size={14} aria-hidden="true" />}
          onClick={handleOpenTabStore}
        >
          Open TabStore
        </Button>
      </header>

      <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div
          id="tabs-bar"
          hidden={!loaded || total === 0}
          className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-kumo-hairline bg-kumo-canvas/95 px-3.5 py-2 backdrop-blur-xs"
        >
          <Text
            id="tab-count"
            as="span"
            variant="secondary"
            size="xs"
            DANGEROUS_className="font-medium tabular-nums"
          >
            {`${count} of ${plural(total, 'tab')}`}
          </Text>
          <div className="flex items-center gap-1">
            <Button
              id="select-all"
              variant="ghost"
              size="xs"
              disabled={count === total}
              onClick={handleSelectAll}
            >
              Select all
            </Button>
            <Button
              id="select-none"
              variant="ghost"
              size="xs"
              disabled={count === 0}
              onClick={handleSelectNone}
            >
              Select none
            </Button>
          </div>
        </div>

        <ul id="tab-list" hidden={total === 0} className="m-0 list-none space-y-0.5 p-1.5">
          {saveable.map((tab) => {
            const checked = selected.has(tab.id);
            const src = faviconSrc(tab.url, { isFirefox, extensionUrl, liveFavIconUrl: tab.favIconUrl });
            return (
              <li key={tab.id}>
                <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-kumo-tint">
                  <NativeCheckbox
                    className="pick"
                    data-id={String(tab.id)}
                    checked={checked}
                    onChange={() => toggleTab(tab.id)}
                  />
                  <Favicon src={src} />
                  <span className="min-w-0 flex-1">
                    <span className="popup-tab-title block truncate text-sm font-medium text-kumo-default">
                      {tab.title || tab.url}
                    </span>
                    <span className="popup-tab-url block truncate text-xs text-kumo-subtle">
                      {siteOf(tab.url) || tab.url}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>

        <div id="empty" hidden={!loaded || total > 0} className="p-3">
          <Empty
            size="sm"
            icon={<Tray size={24} className="text-kumo-subtle" aria-hidden="true" />}
            title="No tabs to save."
          />
        </div>
      </main>

      <footer className="shrink-0 border-t border-kumo-hairline bg-kumo-base p-3.5">
        <form id="save-form" className="flex flex-col gap-2.5" onSubmit={handleSubmit}>
          <NativeSelect
            id="destination"
            aria-label="Collection"
            className="w-full"
            value={destination}
            onChange={handleDestinationChange}
          >
            <option value="">New collection</option>
            {targets.map((collection) => (
              <option key={collection.id} value={collection.id}>
                {`${label(collection)} (${plural(collection.tabs.length, 'tab')})`}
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
            value={collectionName}
            onChange={(event) => setCollectionName(event.target.value)}
            hidden={destination !== ''}
            className="w-full text-sm"
          />

          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-kumo-default select-none">
            <NativeCheckbox
              id="close-tabs"
              className="pick"
              checked={closeTabs}
              onChange={(event) => setCloseTabs(event.target.checked)}
            />
            <span>Close saved tabs</span>
          </label>

          <p id="error" role="alert" hidden={!error} className="m-0 text-xs font-medium text-kumo-danger">
            {error}
          </p>

          <Button
            id="save"
            variant="primary"
            type="submit"
            disabled={count === 0 || saving}
            className="w-full justify-center"
          >
            Save
          </Button>
        </form>
      </footer>
    </div>
  );
}
