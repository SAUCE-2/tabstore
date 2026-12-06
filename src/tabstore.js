import { openTab, restoreList } from './lib/actions.js';
import { dedupeAll, dedupeList, exportText, importText, removeTab, renameList } from './lib/lists.js';
import { api, getLists, getSettings, onStorageChanged, putLists, updateList, updateSettings, withAllLists } from './lib/store.js';

const $ = (selector) => document.querySelector(selector);
const listTemplate = $('#list-template').content;
const tabTemplate = $('#tab-template').content;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const windowId = async () => (await api.windows.getCurrent()).id;

let lists = [];

function matches(tab, query) {
  return !query || tab.title.toLowerCase().includes(query) || tab.url.toLowerCase().includes(query);
}

function render() {
  const query = $('#search').value.trim().toLowerCase();
  // Keep whatever is being typed into a list name, since a re-render would reset it.
  const focused = document.activeElement?.matches('.list .name') && document.activeElement;
  const editing = focused && { listId: focused.closest('.list').dataset.id, value: focused.value, cls: focused.className };

  const sections = [];
  for (const list of lists) {
    const tabs = list.tabs.filter((t) => matches(t, query));
    if (!tabs.length) continue;
    const section = listTemplate.cloneNode(true).firstElementChild;
    section.dataset.id = list.id;
    const name = section.querySelector('.name');
    name.value = list.name;
    name.placeholder = dateFormat.format(list.createdAt);
    section.querySelector('.count').textContent = plural(list.tabs.length, 'tab');
    section.querySelector('.tabs').append(
      ...tabs.map((tab) => {
        const li = tabTemplate.cloneNode(true).firstElementChild;
        li.dataset.id = tab.id;
        const link = li.querySelector('.open');
        link.href = tab.url;
        link.textContent = tab.title || tab.url;
        li.querySelector('.url').textContent = tab.url;
        return li;
      }),
    );
    sections.push(section);
  }
  $('#lists').replaceChildren(...sections);

  const total = lists.reduce((sum, l) => sum + l.tabs.length, 0);
  $('#total').textContent = lists.length ? `${plural(total, 'tab')} in ${plural(lists.length, 'list')}` : '';
  $('#empty').hidden = lists.length > 0;

  if (editing) {
    const input = $(`.list[data-id="${editing.listId}"] .${editing.cls.split(' ')[0]}`);
    if (input) {
      input.value = editing.value;
      input.focus();
    }
  }
}

async function refresh() {
  lists = await getLists();
  render();
}

const listId = (el) => el.closest('.list').dataset.id;

$('#lists').addEventListener('click', async (event) => {
  // closest(), because a click on a button's icon lands on the <svg> inside it.
  const target = event.target.closest('a, button');
  if (!target) return;
  if (target.matches('.open')) {
    event.preventDefault();
    await openTab(listId(target), target.closest('li').dataset.id, await windowId());
  } else if (target.matches('.remove')) {
    await updateList(listId(target), (l) => removeTab(l, target.closest('li').dataset.id));
  } else if (target.matches('.restore')) {
    await restoreList(listId(target), await windowId());
  } else if (target.matches('.dedupe')) {
    await updateList(listId(target), (l) => dedupeList(l));
  } else if (target.matches('.delete')) {
    // Two clicks instead of confirm(): the first arms the button for a few seconds.
    if (target.dataset.armed) return updateList(listId(target), () => null);
    const label = target.querySelector('.confirm');
    target.dataset.armed = 'true';
    label.textContent = 'Confirm delete';
    target.setAttribute('aria-label', 'Confirm delete');
    setTimeout(() => {
      delete target.dataset.armed;
      label.textContent = '';
      target.setAttribute('aria-label', 'Delete list');
    }, 4000);
  }
});

const rename = (input) => updateList(listId(input), (l) => renameList(l, input.value));

$('#lists').addEventListener('change', (event) => {
  if (event.target.matches('.name')) rename(event.target);
});

$('#lists').addEventListener('keydown', (event) => {
  if (!event.target.matches('.name') || event.key !== 'Enter') return;
  rename(event.target);
  event.target.blur();
});

$('#search').addEventListener('input', render);

function renderSettings(settings) {
  $('#keep-after-restore').checked = settings.keepAfterRestore;
  $('#excluded-sites').replaceChildren(
    ...settings.excludedSites.map((site) => {
      const li = document.createElement('li');
      // The same icon button as a tab's delete button.
      const remove = tabTemplate.querySelector('.remove').cloneNode(true);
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

$('#dedupe-all').addEventListener('click', () => withAllLists((all) => dedupeAll(all)));

$('#export').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([exportText(lists)], { type: 'text/plain' }));
  const link = Object.assign(document.createElement('a'), {
    href: url,
    download: `tabstore-${new Date().toISOString().slice(0, 10)}.txt`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

async function importFrom(text) {
  const imported = importText(text);
  await putLists(imported);
  const tabs = imported.reduce((sum, l) => sum + l.tabs.length, 0);
  $('#import-result').textContent = `Imported ${plural(tabs, 'tab')} in ${plural(imported.length, 'list')}.`;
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
  if (Object.keys(changes).some((k) => k.startsWith('list:'))) await refresh();
});

if (location.hash === '#settings') $('#settings').open = true;
renderSettings(await getSettings());
await refresh();
document.documentElement.dataset.ready = 'true';
