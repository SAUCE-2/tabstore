// What the TabStore page shows about sync: the banner, and both copies of a paused record in the
// conflict dialogue. Pure functions, so node:test covers them.

import { folderPath, normaliseSettings } from './collections.js';
import { recordKind } from './sync-plan.js';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const TOOLBAR_LABELS = {
  window: 'Save all tabs in this window',
  smart: 'Save selected tabs, or all tabs in this window',
  current: 'Save only the current tab',
  popup: 'Choose tabs and collection in a popup',
};
const RESTORE_TARGET_LABELS = {
  current: 'Current window',
  'new-window': 'New window',
  'new-window-unless-only': 'New window unless TabStore is the only tab',
};
const URL_DISPLAY_LABELS = { full: 'Full', domain: 'Domain only', none: 'Hidden' };
const COPY_FORMAT_LABELS = {
  'url-title': 'URL | Title',
  'title-url': 'Title | URL',
  url: 'URL only',
  markdown: 'Markdown',
  rich: 'Rich links',
};
const onOff = (value) => (value ? 'On' : 'Off');
const SETTING_FIELDS = [
  { key: 'toolbarAction', label: 'Toolbar button', format: (v) => TOOLBAR_LABELS[v] ?? String(v) },
  { key: 'skipDuplicates', label: 'Skip tabs already saved', format: onOff },
  { key: 'savePinnedTabs', label: 'Save pinned tabs', format: onOff },
  { key: 'keepAfterRestore', label: 'Keep collections after restoring', format: onOff },
  { key: 'discardRestoredTabs', label: 'Unload restored tabs to save memory', format: onOff },
  { key: 'restoreTarget', label: 'Default restore target', format: (v) => RESTORE_TARGET_LABELS[v] ?? String(v) },
  { key: 'focusClickedTab', label: 'When clicking a single tab', format: (v) => (v ? 'Open and switch to it' : 'Open in background') },
  { key: 'urlDisplay', label: 'Show URLs', format: (v) => URL_DISPLAY_LABELS[v] ?? String(v) },
  { key: 'copyFormat', label: 'Copy format', format: (v) => COPY_FORMAT_LABELS[v] ?? String(v) },
  { key: 'excludedSites', label: 'Sites never saved', format: (v) => (Array.isArray(v) && v.length ? v.join(', ') : 'None') },
];

function pausedCount(conflicts) {
  const counts = { collection: 0, folder: 0, settings: 0 };
  for (const c of conflicts) counts[recordKind(c.key) ?? 'collection'] += 1;
  const parts = [
    counts.collection && plural(counts.collection, 'collection'),
    counts.folder && plural(counts.folder, 'folder'),
    counts.settings && 'settings',
  ].filter(Boolean);
  const joined = parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return joined ? joined[0].toUpperCase() + joined.slice(1) : '';
}

// The banner over the page, { kind, text }: paused conflicts first, else the last pass's error, or null.
export function syncBanner(conflicts, status) {
  if (conflicts.length) return { kind: 'conflicts', text: `${pausedCount(conflicts)} paused with a sync conflict.` };
  if (status.state === 'error' && status.error) return { kind: 'error', text: `Sync error: ${status.error}` };
  return null;
}

// The path of the folder with this id, or the top level.
function folderLocation(id, folders) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  if (!byId.has(id)) return 'Top level';
  return [...folderPath(folders, id), id]
    .map((at) => byId.get(at).name)
    .filter(Boolean)
    .join(' / ');
}

const folderSide = (folder, folders) => ({ title: `${folder.name || 'Deleted'} · Folder`, location: folderLocation(folder.parentId, folders), tabs: null });

function collectionSide(collection, folders, showLocation) {
  const tabs = collection.tabs ?? [];
  const name = collection.name || (collection.createdAt ? dateFormat.format(collection.createdAt) : 'Deleted');
  return { title: `${name} · ${plural(tabs.length, 'tab')}`, location: showLocation ? folderLocation(collection.folderId, folders) : null, tabs };
}

function settingsSides(local, remote) {
  const a = normaliseSettings(local);
  const b = normaliseSettings(remote);
  const diff = SETTING_FIELDS.filter(({ key, format }) => format(a[key]) !== format(b[key]));
  const side = (s) => ({
    title: 'Settings',
    location: null,
    tabs: null,
    details: diff.map(({ key, label, format }) => ({ label, value: format(s[key]) })),
  });
  return { local: side(a), remote: side(b) };
}

// Both copies of a paused record, { local, remote }, each { title, location, tabs, details? }. A
// folder shows where it is; a collection shows its tabs, and where it is when the copies are in
// different folders (location null otherwise); settings show only the options that differ. Neither
// copy is ever deleted: an edit beats a deletion (see resolve), so only two edits pause a record.
export function conflictSides({ key, local, remote }, folders) {
  const kind = recordKind(key);
  if (kind === 'settings') return settingsSides(local, remote);
  if (kind === 'folder') return { local: folderSide(local, folders), remote: folderSide(remote, folders) };
  const moved = (local.folderId ?? null) !== (remote.folderId ?? null);
  return { local: collectionSide(local, folders, moved), remote: collectionSide(remote, folders, moved) };
}
