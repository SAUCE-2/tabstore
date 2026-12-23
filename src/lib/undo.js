// Undo for destructive actions on the TabStore page. It takes back what a change did, not the whole
// record: a collection or folder keeps whatever has been added, moved or edited since, and a tab that
// has moved to another collection since stays there.
// Pure functions only: no browser APIs, so node:test covers all of it.

const byId = (records) => new Map(records.map((r) => [r.id, r]));
const idsOf = (tabs) => new Set(tabs.map((t) => t.id));
// Folders have no tabs.
const tabsOf = (record) => record?.tabs ?? [];
const withTabs = (record, tabs) => (record.tabs ? { ...record, tabs } : record);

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

// `tabs` with the `missing` ones among `was` put back: each run of them after the tab it followed, or
// before the tab it preceded when none of those ahead of it is still here.
function putBack(tabs, was, missing) {
  const here = idsOf(tabs);
  const leading = [];
  const following = new Map();
  let run = leading;
  for (const tab of was) {
    if (missing.has(tab)) run.push(tab);
    else if (here.has(tab.id)) following.set(tab.id, (run = following.get(tab.id) ?? []));
  }
  const [first] = following.keys();
  const at = tabs.findIndex((t) => t.id === first);
  const result = at === -1 ? [...leading] : [];
  tabs.forEach((tab, i) => {
    if (i === at) result.push(...leading);
    result.push(tab, ...(following.get(tab.id) ?? []));
    following.delete(tab.id);
  });
  return result;
}

// The fields of `stored` the change set and nothing has changed since, as they were before it.
function fieldsBack({ before, after }, stored) {
  if (!after) return {};
  const fields = Object.keys(before).filter((k) => k !== 'tabs' && k !== 'updatedAt');
  return Object.fromEntries(fields.filter((k) => before[k] !== after[k] && stored[k] === after[k]).map((k) => [k, before[k]]));
}

// The record to store to undo its change, given the one stored now (undefined when gone), or null
// when there is nothing to put back. `moved` holds the ids of tabs in another collection since.
function undone(change, stored, moved) {
  const { before, after } = change;
  const wanted = tabsOf(before).filter((t) => !moved.has(t.id));
  if (!stored) return tabsOf(before).length && !wanted.length ? null : withTabs(before, wanted);
  const kept = idsOf([...tabsOf(after), ...tabsOf(stored)]);
  const missing = new Set(wanted.filter((t) => !kept.has(t.id)));
  const fields = fieldsBack(change, stored);
  if (!missing.size && !Object.keys(fields).length) return null;
  return withTabs({ ...stored, ...fields }, putBack(tabsOf(stored), tabsOf(before), missing));
}

function restore({ restore, remove }, current, now, moved = new Set()) {
  const stored = byId(current);
  const changed = restore.flatMap((change) => {
    const record = undone(change, stored.get(change.before.id), moved);
    return record ? [{ ...structuredClone(record), updatedAt: restoredAt(change.before, stored.get(record.id), now) }] : [];
  });
  return { changed, deleted: [...remove] };
}

// Which collection holds which tab, as "collection/tab" ids. One tab id can be in several.
const homesOf = (collections) => collections.flatMap((c) => c.tabs.map((t) => ({ tabId: t.id, home: `${c.id}/${t.id}` })));

// Captures what an updateTree patch is about to change, from the tree it is applied to.
// Returns null when the patch changes nothing.
export function captureUndo(before, patch) {
  const collections = capture(before.collections, patch.changed, patch.deleted);
  const folders = capture(before.folders, patch.changedFolders, patch.deletedFolders);
  const empty = [collections, folders].every(({ restore, remove }) => !restore.length && !remove.length);
  return empty ? null : { collections, folders, homes: new Set(homesOf(before.collections).map(({ home }) => home)) };
}

// Turns what captureUndo captured into the updateTree patch that takes the change back in `current`.
export function applyUndo(snapshot, current, now = Date.now()) {
  const moved = new Set(homesOf(current.collections).filter(({ home }) => !snapshot.homes.has(home)).map(({ tabId }) => tabId));
  const collections = restore(snapshot.collections, current.collections, now, moved);
  const folders = restore(snapshot.folders, current.folders, now);
  return { ...collections, changedFolders: folders.changed, deletedFolders: folders.deleted };
}

// How many tabs a patch removed: the tabs its collections had before, less those they have after.
export function removedTabCount(before, { changed = [], deleted = [] }) {
  const tabsBefore = new Map(before.collections.map((c) => [c.id, c.tabs.length]));
  const had = [...changed.map((c) => c.id), ...deleted].reduce((sum, id) => sum + tabsBefore.get(id), 0);
  return had - changed.reduce((sum, c) => sum + c.tabs.length, 0);
}
