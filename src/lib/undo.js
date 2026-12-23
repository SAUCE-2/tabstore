// Undo for destructive actions on the TabStore page. It takes back what a change did, not the whole
// record: a collection or folder keeps whatever has been added, moved or edited since.
//
// Tab ids are not unique: two collections, or one, can hold the same id. So Undo counts the tabs
// with an id rather than looking for the one deleted. When there are more now than the change left,
// that many have come back by another route, such as a sync, and it puts back that many fewer.
//
// Pure functions only: no browser APIs, so node:test covers all of it.

const byId = (records) => new Map(records.map((r) => [r.id, r]));
// Folders have no tabs.
const tabsOf = (record) => record?.tabs ?? [];
const withTabs = (record, tabs) => (record.tabs ? { ...record, tabs } : record);
const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Counts of tabs by id: `counts` with each of `tabs` added `by` times.
function count(tabs, counts = new Map(), by = 1) {
  for (const { id } of tabs) counts.set(id, (counts.get(id) ?? 0) + by);
  return counts;
}

// Whether `counts` has any of this id left, taking one off if so.
function take(counts, id) {
  const left = counts.get(id) ?? 0;
  if (left > 0) counts.set(id, left - 1);
  return left > 0;
}

// Where each of `tabs` is in `others`, for those that are there. Tabs that share an id are matched
// one to one: identical ones first, then in order.
function match(tabs, others) {
  const found = new Map();
  const free = new Set(others.keys());
  for (const key of [(t) => JSON.stringify(t), (t) => t.id]) {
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

// The captured tabs to put back into `current`, given how many tabs with each id the change `left`.
function tabsToPutBack(changes, left, current) {
  const stored = byId(current);
  const returned = count(current.flatMap(tabsOf));
  for (const [id, n] of left) returned.set(id, (returned.get(id) ?? 0) - n);
  const lost = changes.flatMap(({ before, after }) => {
    const now = stored.get(before.id);
    if (!now) {
      // Gone since, so it has lost the tabs the change left in it too.
      count(tabsOf(after), returned);
      return tabsOf(before);
    }
    const kept = match(tabsOf(before), tabsOf(after));
    const again = count(tabsOf(after), count(now.tabs), -1);
    return tabsOf(before).filter((tab) => {
      if (kept.has(tab)) return false;
      // This collection holds the id again, so it doesn't get it twice.
      const isBack = take(again, tab.id);
      if (isBack) take(returned, tab.id);
      return !isBack;
    });
  });
  return new Set(lost.filter((tab) => !take(returned, tab.id)));
}

// `tabs` with the `missing` ones among `was` put back: each run of them after the tab it followed, or
// before the tab it preceded when none of those ahead of it is still here.
function putBack(tabs, was, missing) {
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
// when there is nothing to put back. `missing` holds the tabs to put back.
function undone(change, stored, missing) {
  const { before, after } = change;
  const back = tabsOf(before).filter((t) => missing.has(t));
  if (!stored) return tabsOf(before).length && !back.length ? null : withTabs(before, back);
  const isWhole = back.length === tabsOf(before).length - tabsOf(after).length;
  if (isWhole && isSame(stored, after)) return before;
  const fields = fieldsBack(change, stored);
  if (!back.length && !Object.keys(fields).length) return null;
  return withTabs({ ...stored, ...fields }, putBack(tabsOf(stored), tabsOf(before), missing));
}

function restore({ restore, remove }, current, now, missing = new Set()) {
  const stored = byId(current);
  const changed = restore.flatMap((change) => {
    const record = undone(change, stored.get(change.before.id), missing);
    return record ? [{ ...structuredClone(record), updatedAt: restoredAt(change.before, stored.get(record.id), now) }] : [];
  });
  return { changed, deleted: [...remove] };
}

// Captures what an updateTree patch is about to change, from the tree it is applied to.
// Returns null when the patch changes nothing.
export function captureUndo(before, patch) {
  const collections = capture(before.collections, patch.changed, patch.deleted);
  const folders = capture(before.folders, patch.changedFolders, patch.deletedFolders);
  const empty = [collections, folders].every(({ restore, remove }) => !restore.length && !remove.length);
  if (empty) return null;
  const after = new Map([...byId(before.collections), ...byId(patch.changed ?? [])]);
  for (const id of patch.deleted ?? []) after.delete(id);
  return { collections, folders, left: count([...after.values()].flatMap(tabsOf)) };
}

// Turns what captureUndo captured into the updateTree patch that takes the change back in `current`.
export function applyUndo(snapshot, current, now = Date.now()) {
  const missing = tabsToPutBack(snapshot.collections.restore, snapshot.left, current.collections);
  const collections = restore(snapshot.collections, current.collections, now, missing);
  const folders = restore(snapshot.folders, current.folders, now);
  return { ...collections, changedFolders: folders.changed, deletedFolders: folders.deleted };
}

// How many tabs a patch removed: the tabs its collections had before, less those they have after.
export function removedTabCount(before, { changed = [], deleted = [] }) {
  const tabsBefore = new Map(before.collections.map((c) => [c.id, c.tabs.length]));
  const had = [...changed.map((c) => c.id), ...deleted].reduce((sum, id) => sum + tabsBefore.get(id), 0);
  return had - changed.reduce((sum, c) => sum + c.tabs.length, 0);
}
