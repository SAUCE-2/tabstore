import { openTab, restoreCollection, restoreCollectionInNewWindow } from './lib/actions.js';
import { dedupeAll, dedupeCollection, exportText, removeTab, renameCollection } from './lib/collections.js';
import { api, getCollections, onStorageChanged, updateCollection, withAllCollections } from './lib/store.js';

const $ = (selector) => document.querySelector(selector);
const collectionTemplate = $('#collection-template').content;
const tabTemplate = $('#tab-template').content;
const nodeTemplate = $('#node-template').content;
const menu = $('#more-menu');
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const windowId = async () => (await api.windows.getCurrent()).id;
const label = (collection) => collection.name || dateFormat.format(collection.createdAt);

let collections = [];
// The collection shown in the main pane, and the one Restore and More act on. Kept in the URL
// hash, so a reload shows the same collection.
let selectedId = location.hash.slice(1);

const selected = () => collections.find((c) => c.id === selectedId);

function select(id) {
  setSelected(id);
  render();
}

function setSelected(id) {
  selectedId = id;
  history.replaceState(null, '', id ? `#${id}` : location.pathname);
}

function matches(tab, query) {
  return !query || tab.title.toLowerCase().includes(query) || tab.url.toLowerCase().includes(query);
}

function collectionSection(collection, tabs) {
  const section = collectionTemplate.cloneNode(true).firstElementChild;
  section.dataset.id = collection.id;
  const name = section.querySelector('.name');
  name.value = collection.name;
  name.placeholder = dateFormat.format(collection.createdAt);
  section.querySelector('.count').textContent = plural(collection.tabs.length, 'tab');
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
  return section;
}

function render() {
  const query = $('#search').value.trim().toLowerCase();
  // Keep whatever is being typed into a collection name, since a re-render would reset it.
  const focused = document.activeElement?.matches('.collection .name') && document.activeElement;
  const editing = focused && { id: focused.closest('.collection').dataset.id, value: focused.value };
  const focusedNode = document.activeElement?.matches('.node') && document.activeElement.dataset.id;

  if (!selected()) setSelected(collections[0]?.id ?? '');

  // While searching, every collection with a match is shown; otherwise only the selected one.
  const shown = collections
    .map((collection) => ({ collection, tabs: collection.tabs.filter((t) => matches(t, query)) }))
    .filter(({ collection, tabs }) => (query ? tabs.length : collection.id === selectedId));

  $('#tree').replaceChildren(...collections.map(node));
  $('#collections').replaceChildren(...shown.map(({ collection, tabs }) => collectionSection(collection, tabs)));

  const total = collections.reduce((sum, c) => sum + c.tabs.length, 0);
  $('#total').textContent = collections.length ? `${plural(total, 'tab')} in ${plural(collections.length, 'collection')}` : '';
  $('#empty').hidden = collections.length > 0;
  // While a search hides the selected collection, there is nothing on screen to act on.
  const actionable = shown.some(({ collection }) => collection.id === selectedId);
  $('#restore').disabled = $('#more').disabled = !actionable;
  if (!actionable || menu.dataset.target !== selectedId) menu.hidePopover();
  if (focusedNode) $(`.node[data-id="${focusedNode}"]`)?.focus();

  if (editing) {
    const input = $(`.collection[data-id="${editing.id}"] .name`);
    if (input) {
      input.value = editing.value;
      input.focus();
    }
  }
}

function node(collection) {
  const li = nodeTemplate.cloneNode(true).firstElementChild;
  const button = li.querySelector('.node');
  button.dataset.id = collection.id;
  if (collection.id === selectedId) button.setAttribute('aria-current', 'true');
  button.querySelector('.label').textContent = label(collection);
  button.querySelector('.count').textContent = collection.tabs.length;
  return li;
}

async function refresh() {
  collections = await getCollections();
  render();
}

function showStatus(text) {
  $('#status').textContent = text;
  clearTimeout(showStatus.timer);
  showStatus.timer = setTimeout(() => ($('#status').textContent = ''), 4000);
}

const collectionId = (el) => el.closest('.collection').dataset.id;

// Picking a collection in the sidebar opens it, which ends a search.
$('#tree').addEventListener('click', (event) => {
  const button = event.target.closest('.node');
  if (!button) return;
  $('#search').value = '';
  select(button.dataset.id);
});

$('#collections').addEventListener('click', async (event) => {
  // closest(), because a click on a button's icon lands on the <svg> inside it.
  const target = event.target.closest('a, button');
  if (!target) return;
  if (target.matches('.open')) {
    event.preventDefault();
    await openTab(collectionId(target), target.closest('li').dataset.id, await windowId());
  } else if (target.matches('.remove')) {
    await updateCollection(collectionId(target), (c) => removeTab(c, target.closest('li').dataset.id));
  }
});

const rename = (input) => updateCollection(collectionId(input), (c) => renameCollection(c, input.value));

$('#collections').addEventListener('change', (event) => {
  if (event.target.matches('.name')) rename(event.target);
});

$('#collections').addEventListener('keydown', (event) => {
  if (!event.target.matches('.name') || event.key !== 'Enter') return;
  rename(event.target);
  event.target.blur();
});

$('#search').addEventListener('input', render);

$('#restore').addEventListener('click', async () => restoreCollection(selectedId, await windowId()));

$('#dedupe-all').addEventListener('click', () => withAllCollections((all) => dedupeAll(all)));

$('#options').addEventListener('click', () => api.runtime.openOptionsPage());

// The menu is a popover in the top layer, so it is placed under the More button by hand. It
// remembers the collection it opened for and closes if the selection changes under it.
const deleteItem = menu.querySelector('[data-action="delete"]');
// Placed before it shows, so it never flashes in the wrong spot.
menu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  menu.dataset.target = selectedId;
  const button = $('#more').getBoundingClientRect();
  menu.style.top = `${button.bottom + 4}px`;
  menu.style.maxHeight = `${innerHeight - button.bottom - 12}px`;
  menu.style.right = `${Math.max(8, innerWidth - button.right)}px`;
});
menu.addEventListener('toggle', (event) => {
  if (event.newState === 'closed') {
    delete deleteItem.dataset.armedFor;
    deleteItem.querySelector('.label').textContent = 'Delete';
  }
});

const menuActions = {
  'restore-here': async (id) => restoreCollection(id, await windowId()),
  'restore-new-window': (id) => restoreCollectionInNewWindow(id),
  copy: async () => {
    const collection = selected();
    try {
      await navigator.clipboard.writeText(exportText([collection]));
      showStatus(`Copied ${plural(collection.tabs.length, 'link')}.`);
    } catch {
      showStatus('Couldn’t copy to the clipboard.');
    }
  },
  rename: () => {
    const input = $(`.collection[data-id="${selectedId}"] .name`);
    input.focus();
    input.select();
  },
  dedupe: (id) => updateCollection(id, (c) => dedupeCollection(c)),
  delete: (id) => updateCollection(id, () => null),
};

menu.addEventListener('click', (event) => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (!action || menu.dataset.target !== selectedId || $('#more').disabled) return;
  // Two clicks instead of confirm(): the first arms the item, and the menu stays open.
  // Armed for one collection, so a selection that changes in between never deletes another.
  if (action === 'delete' && deleteItem.dataset.armedFor !== selectedId) {
    deleteItem.dataset.armedFor = selectedId;
    deleteItem.querySelector('.label').textContent = 'Confirm delete';
    return;
  }
  const id = selectedId;
  menu.hidePopover();
  menuActions[action](id);
});

// Its position is fixed at opening, so a resize would leave it in the wrong place.
addEventListener('resize', () => menu.hidePopover());

addEventListener('hashchange', () => select(location.hash.slice(1)));

onStorageChanged(async (changes) => {
  if (Object.keys(changes).some((k) => k.startsWith('list:'))) await refresh();
});

await refresh();
document.documentElement.dataset.ready = 'true';
