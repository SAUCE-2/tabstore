import { openTabs, restoreCollection, restoreCollectionInNewWindow } from './lib/actions.js';
import {
  clickSelection,
  dedupeAll,
  dedupeCollection,
  deleteCollection,
  deleteTabs,
  exportText,
  limitSelection,
  moveTabs,
  pickTabs,
  removeTab,
  renameCollection,
  setLocked,
  setStarred,
  starredFirst,
} from './lib/collections.js';
import { api, getCollections, onStorageChanged, updateCollection, withAllCollections } from './lib/store.js';

const $ = (selector) => document.querySelector(selector);
const collectionTemplate = $('#collection-template').content;
const tabTemplate = $('#tab-template').content;
const nodeTemplate = $('#node-template').content;
const moveItemTemplate = $('#move-item-template').content;
const menu = $('#more-menu');
const moveMenu = $('#move-menu');
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const windowId = async () => (await api.windows.getCurrent()).id;
const label = (collection) => collection.name || dateFormat.format(collection.createdAt);

let collections = [];
// The collection shown in the main pane, and the one Restore and More act on. Kept in the URL
// hash, so a reload shows the same collection.
let selectedId = location.hash.slice(1);

const selected = () => collections.find((c) => c.id === selectedId);

// The tabs picked with the checkboxes or Ctrl/Cmd/Shift+click, which the selection bar acts on.
// Not to be confused with the selected collection above. Only tabs on screen stay picked, so while
// searching it can span several collections, and changing the search drops the tabs it hides.
let picked = { selected: new Set(), anchor: null };
// The selection bar's Delete takes two clicks, like the More menu's.
let deleteArmed = false;
const shownTabIds = () => [...document.querySelectorAll('.tabs li')].map((li) => li.dataset.id);
const pickedCollections = () => pickTabs(collections, picked.selected);

function pick(next) {
  const same = next.selected.size === picked.selected.size && [...next.selected].every((id) => picked.selected.has(id));
  if (!same) deleteArmed = false;
  picked = next;
  paintPicked();
}

const clearPicked = () => pick({ selected: new Set(), anchor: null });

function paintPicked() {
  for (const li of document.querySelectorAll('.tabs li')) {
    const on = picked.selected.has(li.dataset.id);
    li.classList.toggle('picked', on);
    li.querySelector('.pick').checked = on;
  }
  const count = picked.selected.size;
  $('#selection-bar').hidden = !count;
  for (const button of ['#restore', '#more', '#dedupe-all']) $(button).hidden = count > 0;
  $('#selection-count').textContent = `${count} selected`;
  const editable = pickedCollections()
    .filter((c) => !c.locked)
    .reduce((n, c) => n + c.tabs.length, 0);
  if (!editable) deleteArmed = false;
  for (const id of ['#move-selected', '#delete-selected']) {
    $(id).disabled = !editable;
    $(id).title = !editable && count ? 'Unlock the collection first' : '';
  }
  $('#delete-selected .label').textContent = deleteArmed ? 'Confirm delete' : 'Delete';
  $('#delete-selected').toggleAttribute('data-armed', deleteArmed);
  if (count) menu.hidePopover();
  else moveMenu.hidePopover();
}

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
  // Locked: the name is read-only, there are no delete buttons, and the badge says why.
  name.readOnly = Boolean(collection.locked);
  section.classList.toggle('locked', Boolean(collection.locked));
  section.querySelector('.locked-badge').hidden = !collection.locked;
  section.querySelector('.count').textContent = plural(collection.tabs.length, 'tab');
  section.querySelector('.tabs').append(
    ...tabs.map((tab) => {
      const li = tabTemplate.cloneNode(true).firstElementChild;
      li.dataset.id = tab.id;
      const link = li.querySelector('.open');
      link.href = tab.url;
      link.textContent = tab.title || tab.url;
      li.querySelector('.pick').setAttribute('aria-label', `Select ${link.textContent}`);
      li.querySelector('.url').textContent = tab.url;
      if (collection.locked) li.querySelector('.remove').remove();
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
  updateMenu();
  if (focusedNode) $(`.node[data-id="${focusedNode}"]`)?.focus();
  // Its list of collections would be out of date.
  moveMenu.hidePopover();
  pick(limitSelection(picked, shownTabIds()));

  if (editing) {
    const input = $(`.collection[data-id="${editing.id}"] .name`);
    if (input && !input.readOnly) {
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
  // toggleAttribute, because SVG elements have no `hidden` property.
  button.querySelector('.star').toggleAttribute('hidden', !collection.starred);
  button.querySelector('.lock').toggleAttribute('hidden', !collection.locked);
  if (collection.starred || collection.locked) {
    button.title = [collection.starred && 'Starred', collection.locked && 'Locked'].filter(Boolean).join(', ');
  }
  button.querySelector('.count').textContent = collection.tabs.length;
  return li;
}

async function refresh() {
  collections = starredFirst(await getCollections());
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

// A click on a tab's title opens it. Its checkbox toggles it; anywhere else on the row picks it, with
// Ctrl/Cmd to toggle and Shift for a range, the same on the title.
$('#collections').addEventListener('click', async (event) => {
  // closest(), because a click on a button's icon lands on the <svg> inside it.
  const target = event.target.closest('a, button, input');
  const row = event.target.closest('.tabs li');
  if (!row) return;
  if (target?.matches('.remove')) {
    await updateCollection(collectionId(target), (c) => removeTab(c, row.dataset.id));
    return;
  }
  const toggle = event.ctrlKey || event.metaKey;
  const range = event.shiftKey;
  const checkbox = Boolean(target?.matches('.pick'));
  // The checkbox ticks itself; preventing that would undo the tick paintPicked() makes.
  if (!checkbox) event.preventDefault();
  if (target?.matches('.open') && !toggle && !range) {
    await openTabs(collectionId(target), new Set([row.dataset.id]), await windowId());
    return;
  }
  pick(clickSelection(picked, shownTabIds(), row.dataset.id, { range, toggle: toggle || checkbox }));
});

// Shift+click would otherwise select the text between the two clicks.
$('#collections').addEventListener('mousedown', (event) => {
  if (event.shiftKey && event.target.closest('.tabs li')) event.preventDefault();
});

// Esc clears the picked tabs and Ctrl/Cmd+A picks every tab on screen, except while typing.
addEventListener('keydown', (event) => {
  if (event.target.matches?.('input:not(.pick), textarea')) return;
  if (event.key === 'Escape' && picked.selected.size && !document.querySelector(':popover-open')) {
    clearPicked();
  } else if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
    const order = shownTabIds();
    if (!order.length) return;
    event.preventDefault();
    pick({ selected: new Set(order), anchor: picked.anchor });
  }
});

$('#clear-selection').addEventListener('click', clearPicked);

// Opened tabs leave their collections unless "Keep collections after restoring" is on.
$('#open-selected').addEventListener('click', async () => {
  const groups = pickedCollections();
  const win = await windowId();
  clearPicked();
  for (const c of groups) await openTabs(c.id, new Set(c.tabs.map((t) => t.id)), win);
});

$('#copy-selected').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(exportText(pickedCollections()));
    showStatus(`Copied ${plural(picked.selected.size, 'link')}.`);
  } catch {
    showStatus('Couldn’t copy to the clipboard.');
  }
});

$('#delete-selected').addEventListener('click', async () => {
  if (!deleteArmed) {
    deleteArmed = true;
    paintPicked();
    return;
  }
  const ids = picked.selected;
  const deletedCount = pickedCollections()
    .filter((c) => !c.locked)
    .reduce((n, c) => n + c.tabs.length, 0);
  clearPicked();
  await withAllCollections((all) => deleteTabs(all, ids));
  showStatus(`Deleted ${plural(deletedCount, 'tab')}.`);
});

// Lists "New collection" and every collection. One that already holds every picked tab is disabled.
moveMenu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  placeUnder(moveMenu, $('#move-selected'));
  const item = (text, icon) => {
    const button = moveItemTemplate.cloneNode(true).firstElementChild;
    button.querySelector('use').setAttribute('href', `#${icon}`);
    button.querySelector('.label').textContent = text;
    return button;
  };
  const fresh = item('New collection', 'i-plus');
  fresh.dataset.target = '';
  const targets = collections.map((c) => {
    const button = item(label(c), 'i-move');
    button.dataset.target = c.id;
    button.disabled = Boolean(c.locked) || [...picked.selected].every((id) => c.tabs.some((t) => t.id === id));
    if (c.locked) button.title = 'Unlock the collection first';
    return button;
  });
  moveMenu.replaceChildren(fresh, document.createElement('hr'), ...targets);
});

moveMenu.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-target]');
  if (!button || button.disabled) return;
  const targetId = button.dataset.target || null;
  const target = targetId && collections.find((c) => c.id === targetId);
  if (targetId && !target) return;
  const name = target ? label(target) : 'a new collection';
  const ids = picked.selected;
  const moved = pickTabs(
    collections.filter((c) => c.id !== targetId && !c.locked),
    ids,
  ).reduce((n, c) => n + c.tabs.length, 0);
  moveMenu.hidePopover();
  clearPicked();
  await withAllCollections((all) => moveTabs(all, ids, targetId));
  showStatus(`Moved ${plural(moved, 'tab')} to ${name}.`);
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

// Menus are popovers in the top layer, so each is placed under its button by hand.
function placeUnder(popover, button) {
  const box = button.getBoundingClientRect();
  popover.style.top = `${box.bottom + 4}px`;
  popover.style.maxHeight = `${innerHeight - box.bottom - 12}px`;
  // Align right edges unless that would push a narrow-screen menu off the left edge.
  if (box.right >= Math.min(innerWidth - 8, 240)) {
    popover.style.left = '';
    popover.style.right = `${Math.max(8, innerWidth - box.right)}px`;
  } else {
    popover.style.right = '';
    popover.style.left = `${Math.max(8, box.left)}px`;
  }
}

// The More menu remembers the collection it opened for and closes if the selection changes under it.
const deleteItem = menu.querySelector('[data-action="delete"]');
// Placed before it shows, so it never flashes in the wrong spot.
menu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  menu.dataset.target = selectedId;
  placeUnder(menu, $('#more'));
});
menu.addEventListener('toggle', (event) => {
  if (event.newState === 'closed') {
    delete deleteItem.dataset.armedFor;
    deleteItem.querySelector('.label').textContent = 'Delete';
  }
});

// The Star and Lock items say what they'll do, and a locked collection's Rename, Remove duplicates
// and Delete are disabled.
function updateMenu() {
  const collection = selected();
  const item = (action) => menu.querySelector(`[data-action="${action}"]`);
  item('star').querySelector('.label').textContent = collection?.starred ? 'Unstar' : 'Star';
  const lock = item('lock');
  lock.querySelector('.label').textContent = collection?.locked ? 'Unlock' : 'Lock';
  lock.querySelector('use').setAttribute('href', collection?.locked ? '#i-unlock' : '#i-lock');
  for (const action of ['rename', 'dedupe', 'delete']) {
    item(action).disabled = Boolean(collection?.locked);
    item(action).title = collection?.locked ? 'Unlock the collection first' : '';
  }
}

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
  star: (id) => {
    const starred = !selected()?.starred;
    return updateCollection(id, (c) => setStarred(c, starred));
  },
  lock: (id) => {
    const locked = !selected()?.locked;
    return updateCollection(id, (c) => setLocked(c, locked));
  },
  dedupe: (id) => updateCollection(id, (c) => dedupeCollection(c)),
  delete: (id) => updateCollection(id, (c) => deleteCollection(c)),
};

menu.addEventListener('click', (event) => {
  const item = event.target.closest('[data-action]');
  const action = item?.dataset.action;
  // A click on the icon inside a disabled item can still reach here in some browsers.
  if (!action || item.disabled || menu.dataset.target !== selectedId || $('#more').disabled) return;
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
addEventListener('resize', () => {
  menu.hidePopover();
  moveMenu.hidePopover();
});

addEventListener('hashchange', () => select(location.hash.slice(1)));

onStorageChanged(async (changes) => {
  if (Object.keys(changes).some((k) => k.startsWith('list:'))) await refresh();
});

await refresh();
document.documentElement.dataset.ready = 'true';
