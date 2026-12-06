import { exportText, importText } from './lib/collections.js';
import { getCollections, getSettings, onStorageChanged, putCollections, updateSettings } from './lib/store.js';

const $ = (selector) => document.querySelector(selector);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function renderSettings(settings) {
  $('#keep-after-restore').checked = settings.keepAfterRestore;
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

$('#keep-after-restore').addEventListener('change', (event) => {
  const keepAfterRestore = event.target.checked;
  updateSettings(() => ({ keepAfterRestore }));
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

onStorageChanged(async (changes) => {
  if (changes.settings) renderSettings(await getSettings());
});

renderSettings(await getSettings());
document.documentElement.dataset.ready = 'true';
