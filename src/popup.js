import { currentWindowId, isFirefox, openPage } from './lib/actions.js';
import { defaultPopupSelection, siteOf, tabsInScope, tabsToSave, unlockedCollections } from './lib/collections.js';
import { faviconSrc } from './lib/favicons.js';
import { api, getCollections, getSettings } from './lib/store.js';

const $ = (selector) => document.querySelector(selector);
const tabTemplate = $('#popup-tab-template').content;
const extensionUrl = api.runtime.getURL('');
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const label = (collection) => collection.name || dateFormat.format(collection.createdAt);

async function resolveWindowId() {
  const param = Number(new URLSearchParams(location.search).get('windowId'));
  return Number.isInteger(param) && param > 0 ? param : currentWindowId();
}

const windowId = await resolveWindowId();
const [windowTabs, settings, collections] = await Promise.all([
  api.tabs.query(windowId == null ? {} : { windowId }),
  getSettings(),
  getCollections(),
]);

const saveable = tabsToSave(tabsInScope('window', windowTabs), api.runtime.getURL(''), settings.excludedSites, {
  savePinnedTabs: settings.savePinnedTabs,
  isFirefox,
});
let selected = defaultPopupSelection(saveable);
const targets = unlockedCollections(collections);

function showError(message = '') {
  const el = $('#error');
  el.textContent = message;
  el.hidden = !message;
}

function updateControls() {
  const total = saveable.length;
  const count = selected.size;
  $('#tabs-bar').hidden = total === 0;
  $('#empty').hidden = total > 0;
  $('#tab-count').textContent = `${count} of ${plural(total, 'tab')}`;
  $('#select-all').disabled = count === total;
  $('#select-none').disabled = count === 0;
  $('#save').disabled = count === 0;
  $('#collection-name').hidden = $('#destination').value !== '';
}

function applyFavicon(container, src) {
  const img = container.querySelector('.favicon-img');
  const fallback = container.querySelector('.favicon-fallback');
  if (!src) {
    img.hidden = true;
    img.removeAttribute('src');
    fallback.removeAttribute('hidden');
    return;
  }
  img.addEventListener(
    'error',
    () => {
      img.hidden = true;
      img.removeAttribute('src');
      fallback.removeAttribute('hidden');
    },
    { once: true },
  );
  img.src = src;
  img.hidden = false;
  fallback.setAttribute('hidden', '');
}

function renderTabs() {
  $('#tab-list').replaceChildren(
    ...saveable.map((tab) => {
      const li = tabTemplate.cloneNode(true).firstElementChild;
      const checkbox = li.querySelector('.pick');
      checkbox.dataset.id = String(tab.id);
      checkbox.checked = selected.has(tab.id);
      applyFavicon(li, faviconSrc(tab.url, { isFirefox, extensionUrl, liveFavIconUrl: tab.favIconUrl }));
      li.querySelector('.popup-tab-title').textContent = tab.title || tab.url;
      li.querySelector('.popup-tab-url').textContent = siteOf(tab.url) || tab.url;
      return li;
    }),
  );
}

function renderDestinations() {
  const select = $('#destination');
  select.append(
    ...targets.map((collection) =>
      Object.assign(document.createElement('option'), {
        value: collection.id,
        textContent: `${label(collection)} (${plural(collection.tabs.length, 'tab')})`,
      }),
    ),
  );
}

$('#tab-list').addEventListener('change', (event) => {
  const checkbox = event.target.closest('.pick');
  if (!checkbox) return;
  const id = Number(checkbox.dataset.id);
  if (checkbox.checked) selected.add(id);
  else selected.delete(id);
  showError();
  updateControls();
});

$('#select-all').addEventListener('click', () => {
  selected = new Set(saveable.map((t) => t.id));
  for (const checkbox of $('#tab-list').querySelectorAll('.pick')) checkbox.checked = true;
  showError();
  updateControls();
});

$('#select-none').addEventListener('click', () => {
  selected = new Set();
  for (const checkbox of $('#tab-list').querySelectorAll('.pick')) checkbox.checked = false;
  showError();
  updateControls();
});

$('#destination').addEventListener('change', () => {
  showError();
  updateControls();
});

$('#open-tabstore').addEventListener('click', async () => {
  await openPage(windowId);
  window.close();
});

$('#save-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!selected.size) return;
  showError();
  $('#save').disabled = true;
  const collectionId = $('#destination').value || null;
  const name = collectionId ? '' : $('#collection-name').value;
  const closeTabs = $('#close-tabs').checked;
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
    showError(result?.error || 'Could not save tabs.');
  } catch (error) {
    showError(error.message || 'Could not save tabs.');
  }
  updateControls();
});

renderDestinations();
renderTabs();
updateControls();
document.documentElement.dataset.ready = 'true';
