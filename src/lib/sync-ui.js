// Sync banner and side-by-side conflict resolution dialogue for the TabStore page.
// Built dynamically so tabstore.html and tabstore.js stay minimal.

import { api, onStorageChanged } from './store.js';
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

function renderSide(heading, collection) {
  const tabs = collection?.tabs ?? [];
  return el(
    'div',
    { className: 'conflict-side' },
    el('h4', {}, heading),
    el('p', { className: 'conflict-meta' }, `${label(collection)} · ${plural(tabs.length, 'tab')}`),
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
          el(
            'div',
            { className: 'conflict-columns' },
            renderSide('This browser', conflict.local),
            renderSide('Other browser', conflict.remote),
          ),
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
    const count = Object.keys(conflicts).length;
    if (count) {
      banner.hidden = false;
      banner.classList.toggle('is-error', false);
      banner.replaceChildren(
        el('span', {}, `${plural(count, 'collection')} paused with a sync conflict.`),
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
    [conflicts, status] = await Promise.all([getSyncConflicts(), getSyncStatus()]);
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
    if (changes[SYNC_CONFLICTS_KEY] || changes[SYNC_STATUS_KEY]) await refresh();
  });

  await refresh();
}
