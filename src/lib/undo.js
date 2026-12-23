// Undo for destructive actions on the TabStore page. It puts back the tabs and records its own change
// removed and nothing else: a collection or folder keeps whatever has been added, moved or edited
// since.
//
// Tab ids are not unique: two collections, or one, can hold the same id. So a removed tab counts as
// already back only when its own collection holds an identical one again. One that turned up in
// another collection may be a different tab, so it is put back too: too much rather than too little.
//
// Pure functions only: no browser APIs, so node:test covers all of it.

const byId = (records) => new Map(records.map((r) => [r.id, r]));
// Folders have no tabs.
const tabsOf = (record) => record?.tabs ?? [];
const withTabs = (record, tabs) => (record.tabs ? { ...record, tabs } : record);
const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Equal for identical tabs.
const contentOf = ({ id, title, url }) => JSON.stringify([id, title, url]);

// Where each of `tabs` is in `others`, for those that are there. Tabs that share an id are matched
// one to one: identical ones first, then in order.
function match(tabs, others) {
  const found = new Map();
  const free = new Set(others.keys());
  for (const key of [contentOf, (t) => t.id]) {
    const places = new Map();
    for (const i of free) places.set(key(others[i]), [...(places.get(key(others[i])) ?? []), i]);
    for (const tab of tabs.filter((t) => !found.has(t))) {
      const i = places.get(key(tab))?.shift();
      if (i === undefined) continue;
      found.set(tab, i);
      free.delete(i);
    }
  }
  return found;
}

// One kind of record (collections or folders): copies of the records `changed` and `deleted` change
// or delete, each as { before, after } with `after` null once deleted, and the ids of the ones they
// create.
function capture(before, changed = [], deleted = []) {
  const prev = byId(before);
  const next = byId(changed);
  const touched = new Set([...changed.filter((r) => prev.get(r.id) !== r).map((r) => r.id), ...deleted]);
  return {
    restore: [...touched].filter((id) => prev.has(id)).map((id) => structuredClone({ before: prev.get(id), after: next.get(id) ?? null })),
    remove: changed.filter((r) => !prev.has(r.id)).map((r) => r.id),
  };
}

// Later than now and than both the captured record and the one stored now, so sync uploads the
// restored record rather than keeping the deletion or edit it undoes.
function restoredAt(record, stored, now) {
  const latest = stored ? Math.max(record.updatedAt, stored.updatedAt) : record.updatedAt;
  return Math.max(now, latest + 1);
}

// The tabs the change removed from a record, less those `stored` holds again: as many as it has more
// identical ones than the change left.
function tabsToPutBack({ before, after }, stored) {
  const kept = match(tabsOf(before), tabsOf(after));
  const again = new Map();
  const count = (tabs, by) => tabs.forEach((t) => again.set(contentOf(t), (again.get(contentOf(t)) ?? 0) + by));
  count(tabsOf(stored), 1);
  count(tabsOf(after), -1);
  const removed = tabsOf(before).filter((t) => !kept.has(t));
  return removed.filter((tab) => {
    const isBack = again.get(contentOf(tab)) > 0;
    if (isBack) count([tab], -1);
    return !isBack;
  });
}

// `tabs` with `back`, some of those in `was`, put back: each run of them after the tab it followed,
// or before the tab it preceded when none of those ahead of it is still here.
function putBack(tabs, was, back) {
  const missing = new Set(back);
  const places = match(was.filter((t) => !missing.has(t)), tabs);
  const leading = [];
  const following = new Map();
  let run = leading;
  for (const tab of was) {
    if (missing.has(tab)) run.push(tab);
    else if (places.has(tab)) following.set(places.get(tab), (run = []));
  }
  const [first] = following.keys();
  const rest = tabs.flatMap((tab, i) => [...(i === first ? leading : []), tab, ...(following.get(i) ?? [])]);
  return first === undefined ? [...leading, ...rest] : rest;
}

// The fields of `stored` the change set and nothing has changed since, as they were before it.
function fieldsBack({ before, after }, stored) {
  if (!after) return {};
  const fields = Object.keys(before).filter((k) => k !== 'tabs' && k !== 'updatedAt');
  return Object.fromEntries(fields.filter((k) => before[k] !== after[k] && stored[k] === after[k]).map((k) => [k, before[k]]));
}

// The record to store to undo its change, given the one stored now (undefined when gone), or null
// when there is nothing to put back.
function undone(change, stored) {
  const { before, after } = change;
  const back = tabsToPutBack(change, stored);
  // One the change left without taking any tabs has been deleted separately since.
  if (!stored) return after && !back.length ? null : withTabs(before, back);
  if (isSame(stored, after)) return before;
  const fields = fieldsBack(change, stored);
  if (!back.length && !Object.keys(fields).length) return null;
  return withTabs({ ...stored, ...fields }, putBack(tabsOf(stored), tabsOf(before), back));
}

function restore({ restore, remove }, current, now) {
  const stored = byId(current);
  const changed = restore.flatMap((change) => {
    const record = undone(change, stored.get(change.before.id));
    return record ? [{ ...structuredClone(record), updatedAt: restoredAt(change.before, stored.get(record.id), now) }] : [];
  });
  return { changed, deleted: [...remove] };
}

// Captures what an updateTree patch is about to change, from the tree it is applied to.
// Returns null when the patch changes nothing.
export function captureUndo(before, patch) {
  const snapshot = {
    collections: capture(before.collections, patch.changed, patch.deleted),
    folders: capture(before.folders, patch.changedFolders, patch.deletedFolders),
  };
  const empty = Object.values(snapshot).every(({ restore, remove }) => !restore.length && !remove.length);
  return empty ? null : snapshot;
}

// Turns what captureUndo captured into the updateTree patch that takes the change back in `current`.
export function applyUndo(snapshot, current, now = Date.now()) {
  const collections = restore(snapshot.collections, current.collections, now);
  const folders = restore(snapshot.folders, current.folders, now);
  return { ...collections, changedFolders: folders.changed, deletedFolders: folders.deleted };
}

// How many tabs a patch removed: the tabs its collections had before, less those they have after.
export function removedTabCount(before, { changed = [], deleted = [] }) {
  const tabsBefore = new Map(before.collections.map((c) => [c.id, c.tabs.length]));
  const had = [...changed.map((c) => c.id), ...deleted].reduce((sum, id) => sum + tabsBefore.get(id), 0);
  return had - changed.reduce((sum, c) => sum + c.tabs.length, 0);
}
