// Sync banner and side-by-side conflict resolution dialogue for the TabStore page.
// Built dynamically so tabstore.html and tabstore.js stay minimal.

import { folderPath } from './collections.js';
import { api, getTree, onStorageChanged, touchesTree } from './store.js';
import { recordKind } from './sync-plan.js';
import {
  SYNC_CONFLICTS_KEY,
  SYNC_STATUS_KEY,
  getSyncConflicts,
  getSyncStatus,
  resolveConflict,
  syncNow,
} from './sync.js';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const label = (collection) => collection?.name || (collection?.createdAt ? dateFormat.format(collection.createdAt) : 'Deleted');

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'className') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

function folderLocation(parentId, folders) {
  if (!parentId) return 'Top level';
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parent = byId.get(parentId);
  if (!parent) return 'Top level';
  return [...folderPath(folders, parent.id), parent.id]
    .map((id) => byId.get(id)?.name)
    .filter(Boolean)
    .join(' / ');
}

function conflictBannerText(entries) {
  let collections = 0;
  let folders = 0;
  for (const conflict of entries) {
    if (recordKind(conflict.key) === 'folder') folders += 1;
    else collections += 1;
  }
  const parts = [];
  if (collections) parts.push(plural(collections, 'collection'));
  if (folders) parts.push(plural(folders, 'folder'));
  return `${parts.join(' and ')} paused with a sync conflict.`;
}

function renderFolderSide(heading, folder, folders) {
  return el(
    'div',
    { className: 'conflict-side' },
    el('h4', {}, heading),
    el('p', { className: 'conflict-meta' }, `${folder?.name || 'Deleted'} · Folder`),
    el('p', { className: 'conflict-location' }, folderLocation(folder?.parentId, folders)),
  );
}

function renderCollectionSide(heading, collection, showLocation, folders) {
  const tabs = collection?.tabs ?? [];
  return el(
    'div',
    { className: 'conflict-side' },
    el('h4', {}, heading),
    el('p', { className: 'conflict-meta' }, `${label(collection)} · ${plural(tabs.length, 'tab')}`),
    ...(showLocation ? [el('p', { className: 'conflict-location' }, folderLocation(collection?.folderId, folders))] : []),
    el(
      'ul',
      { className: 'conflict-tabs' },
      ...tabs.map((tab) =>
        el(
          'li',
          {},
          el('span', { className: 'conflict-title' }, tab.title || tab.url),
          el('span', { className: 'conflict-url' }, tab.url),
        ),
      ),
    ),
  );
}

function renderConflictColumns(conflict, folders) {
  if (recordKind(conflict.key) === 'folder') {
    return el(
      'div',
      { className: 'conflict-columns' },
      renderFolderSide('This browser', conflict.local, folders),
      renderFolderSide('Other browser', conflict.remote, folders),
    );
  }
  const showLocation = (conflict.local?.folderId ?? null) !== (conflict.remote?.folderId ?? null);
  return el(
    'div',
    { className: 'conflict-columns' },
    renderCollectionSide('This browser', conflict.local, showLocation, folders),
    renderCollectionSide('Other browser', conflict.remote, showLocation, folders),
  );
}

export async function initSyncUi() {
  const banner = el('div', { id: 'sync-banner', className: 'sync-banner', hidden: true, role: 'alert' });
  const topbar = document.querySelector('.topbar');
  topbar?.after(banner);

  const dialog = el(
    'dialog',
    { id: 'conflict-dialog', className: 'conflict-dialog', 'aria-labelledby': 'conflict-dialog-title' },
    el(
      'div',
      { className: 'conflict-dialog-head' },
      el('h2', { id: 'conflict-dialog-title' }, 'Resolve sync conflicts'),
      el('button', { type: 'button', className: 'conflict-close', 'aria-label': 'Close' }, 'Close'),
    ),
    el('div', { id: 'conflict-list', className: 'conflict-list' }),
  );
  document.body.append(dialog);

  let conflicts = {};
  let status = {};
  let folders = [];

  function renderDialog() {
    const entries = Object.values(conflicts);
    const list = dialog.querySelector('#conflict-list');
    if (!entries.length) {
      list.replaceChildren();
      if (dialog.open) dialog.close();
      return;
    }

    list.replaceChildren(
      ...entries.map((conflict) =>
        el(
          'section',
          { className: 'conflict-item', dataset: { key: conflict.key } },
          renderConflictColumns(conflict, folders),
          el(
            'div',
            { className: 'row conflict-actions' },
            el('button', { type: 'button', dataset: { choice: 'local' } }, 'Keep this browser’s'),
            el('button', { type: 'button', dataset: { choice: 'remote' } }, 'Keep the other'),
            el('button', { type: 'button', className: 'primary', dataset: { choice: 'both' } }, 'Keep both'),
          ),
        ),
      ),
    );
  }

  function renderBanner() {
    const entries = Object.values(conflicts);
    if (entries.length) {
      banner.hidden = false;
      banner.classList.toggle('is-error', false);
      banner.replaceChildren(
        el('span', {}, conflictBannerText(entries)),
        el('button', { id: 'open-conflicts', type: 'button', className: 'primary' }, 'Resolve conflicts'),
      );
    } else if (status.state === 'error' && status.error) {
      banner.hidden = false;
      banner.classList.toggle('is-error', true);
      banner.replaceChildren(
        el('span', {}, `Sync error: ${status.error}`),
        el('button', { id: 'retry-sync', type: 'button' }, 'Retry'),
        el('button', { id: 'sync-options', type: 'button' }, 'Options'),
      );
    } else {
      banner.hidden = true;
      banner.replaceChildren();
    }
  }

  async function refresh() {
    let tree;
    [conflicts, status, tree] = await Promise.all([getSyncConflicts(), getSyncStatus(), getTree()]);
    folders = tree.folders;
    renderBanner();
    renderDialog();
  }

  banner.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.id === 'open-conflicts') {
      renderDialog();
      dialog.showModal();
    } else if (button.id === 'retry-sync') {
      syncNow();
    } else if (button.id === 'sync-options') {
      api.runtime.openOptionsPage();
    }
  });

  dialog.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.classList.contains('conflict-close')) {
      dialog.close();
      return;
    }
    const choice = button.dataset.choice;
    const item = button.closest('.conflict-item');
    if (!choice || !item) return;
    for (const b of item.querySelectorAll('button')) b.disabled = true;
    await resolveConflict(item.dataset.key, choice);
  });

  onStorageChanged(async (changes) => {
    if (changes[SYNC_CONFLICTS_KEY] || changes[SYNC_STATUS_KEY] || (Object.keys(conflicts).length && touchesTree(changes))) {
      await refresh();
    }
  });

  await refresh();
}
