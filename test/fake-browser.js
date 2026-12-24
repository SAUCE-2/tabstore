// An in-memory browser for node:test: the WebExtension APIs that src/background.js and src/lib/
// use, holding tab, window and storage state for tests to check. src/ modules bind `api` and
// `isFirefox` when first imported, so set globalThis.chrome (or browser) to one before importing
// them. Each node:test file runs in its own process, so each file gets one browser.
//
// `firefox` adds runtime.getBrowserInfo, accepts tabs.create({ discarded, title }) and refuses the
// URLs Firefox won't let an extension open. `android` is Firefox for Android: no windows, menus,
// address bar, commands or pinned tabs.

const event = () => {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    emit: (...args) => [...listeners].map((fn) => fn(...args)),
  };
};

function storageArea(name, onChanged) {
  const data = {};
  const emit = (changes) => Object.keys(changes).length && setImmediate(() => onChanged.emit(changes, name));
  return {
    data,
    async get(keys) {
      const wanted = keys == null ? Object.keys(data) : [keys].flat();
      return structuredClone(Object.fromEntries(wanted.filter((k) => k in data).map((k) => [k, data[k]])));
    },
    async getKeys() {
      return Object.keys(data);
    },
    async set(items) {
      const changes = {};
      for (const [key, value] of Object.entries(structuredClone(items))) {
        changes[key] = { oldValue: data[key], newValue: value };
        data[key] = value;
      }
      emit(changes);
    },
    async remove(keys) {
      const changes = {};
      for (const key of [keys].flat().filter((k) => k in data)) {
        changes[key] = { oldValue: data[key] };
        delete data[key];
      }
      emit(changes);
    },
  };
}

const REFUSES = /^javascript:/;
const FIREFOX_REFUSES = /^(about:(?!blank$)|chrome:|file:|data:|javascript:)/;

// Browsers validate options against a schema, where a windowId must be a number if present.
function checkWindowId(options) {
  if (!('windowId' in options)) return;
  if (typeof options.windowId !== 'number') throw new TypeError(`Invalid windowId: ${options.windowId}`);
}

export function fakeBrowser({ firefox = false, android = false } = {}) {
  const base = firefox ? 'moz-extension://fake/' : 'chrome-extension://fake/';
  const windows = [];
  let nextId = 1;
  let focused = null;

  const tabsChanged = { onUpdated: event(), onRemoved: event() };
  // In Firefox for Android every tab is a window of its own, with an id that tabs.query accepts and
  // tabs.create ignores (mobile/shared/components/extensions in Firefox's source).
  const windowIdOf = (w, t) => (android ? 10000 + t.id : w.id);
  const view = (w, t) => ({ ...t, windowId: windowIdOf(w, t), index: w.tabs.indexOf(t), incognito: t.incognito ?? w.incognito });
  const windowOf = (id) => windows.find((w) => w.id === id);
  const find = (tabId) => {
    for (const w of windows) {
      const t = w.tabs.find((x) => x.id === tabId);
      if (t) return [w, t];
    }
    throw new Error(`No tab with id: ${tabId}.`);
  };
  const activate = (w, t) => w.tabs.forEach((x) => (x.active = x === t));

  function openWindow({ incognito = false, focus = true } = {}) {
    const w = { id: nextId++, incognito, type: 'normal', tabs: [] };
    windows.push(w);
    if (focus) focused = w;
    return w;
  }

  // `fields` are tab properties: url, title, pinned, highlighted, discarded, favIconUrl.
  function addTab(w, { active = true, index, ...fields }) {
    const t = { url: 'about:blank', pinned: false, discarded: false, highlighted: false, ...fields, id: nextId++, active: false };
    t.title ??= t.url;
    w.tabs.splice(index ?? w.tabs.length, 0, t);
    if (active || w.tabs.length === 1) activate(w, t);
    return t;
  }

  const browser = {
    action: { onClicked: event(), setPopup: async ({ popup }) => void (browser.action.popup = popup), popup: undefined },
    alarms: {
      onAlarm: event(),
      get: async () => undefined,
      create: async () => {},
      clear: async () => true,
    },
    extension: { isAllowedIncognitoAccess: async () => browser.extension.incognitoAllowed, incognitoAllowed: false },
    permissions: { onRemoved: event(), contains: async () => false, request: async () => true },
    runtime: {
      getURL: (path) => base + path,
      onInstalled: event(),
      onStartup: event(),
      onMessage: event(),
      ...(firefox ? { getBrowserInfo: async () => ({ name: android ? 'Fennec' : 'Firefox' }) } : {}),
    },
    storage: { onChanged: event() },
    tabs: {
      ...tabsChanged,
      async query(filter) {
        checkWindowId(filter);
        const { windowId, active, lastFocusedWindow } = filter;
        return windows
          .filter((w) => !lastFocusedWindow || w === focused)
          .flatMap((w) => w.tabs.filter((t) => (windowId === undefined || windowIdOf(w, t) === windowId) && (active === undefined || t.active === active)).map((t) => view(w, t)));
      },
      async get(tabId) {
        return view(...find(tabId));
      },
      async create(options) {
        checkWindowId(options);
        const { windowId, ...fields } = options;
        const { url } = fields;
        if (!firefox && ('discarded' in options || 'title' in options)) throw new TypeError('Unexpected property: discarded');
        if (android && options.pinned) throw new Error('pinned is not supported');
        if ((firefox ? FIREFOX_REFUSES : REFUSES).test(url)) throw new Error(`Illegal URL: ${url}`);
        const w = windowId === undefined || android ? focused : windowOf(windowId);
        if (!w) throw new Error(`No window with id: ${windowId}.`);
        const t = addTab(w, { ...fields, url: browser.tabs.commitLater ? 'about:blank' : url });
        if (browser.tabs.commitLater) browser.tabs.uncommitted.set(t.id, url);
        return view(w, t);
      },
      async update(tabId, { url, active }) {
        const [w, t] = find(tabId);
        if (active) activate(w, t);
        if (url !== undefined && browser.tabs.commitLater) {
          browser.tabs.uncommitted.set(tabId, url);
          if (!firefox) t.pendingUrl = url;
        } else if (url !== undefined) {
          t.url = url;
          t.discarded = false;
          tabsChanged.onUpdated.emit(tabId, { url }, view(w, t));
        }
        return view(w, t);
      },
      async remove(tabIds) {
        for (const tabId of [tabIds].flat()) {
          const [w, t] = find(tabId);
          w.tabs.splice(w.tabs.indexOf(t), 1);
          if (t.active && w.tabs.length) activate(w, w.tabs[0]);
          if (!w.tabs.length) windows.splice(windows.indexOf(w), 1);
          tabsChanged.onRemoved.emit(tabId, { windowId: windowIdOf(w, t), isWindowClosing: !android && !w.tabs.length });
        }
      },
      async discard(tabId) {
        const [w, t] = find(tabId);
        if (t.active) throw new Error('Cannot discard the active tab.');
        t.discarded = true;
        return view(w, t);
      },
      // Creating or updating a tab resolves before its navigation commits: with commitLater set, new
      // tabs stay on about:blank, and updated ones on their old page, until commit(tabId).
      commitLater: false,
      uncommitted: new Map(),
      commit(tabId) {
        const [w, t] = find(tabId);
        t.url = browser.tabs.uncommitted.get(tabId);
        delete t.pendingUrl;
        browser.tabs.uncommitted.delete(tabId);
        tabsChanged.onUpdated.emit(tabId, { url: t.url }, view(w, t));
      },
    },
    // Opens and focuses a normal window with these tabs ({ url, title, pinned, highlighted, active }).
    openWindow(tabs) {
      const w = openWindow();
      return { windowId: w.id, tabIds: tabs.map((t) => addTab(w, { active: false, ...t }).id) };
    },
    allTabs: () => windows.flatMap((w) => w.tabs.map((t) => view(w, t))),
    // Closes every window and empties storage, for a fresh start in each test.
    reset() {
      windows.length = 0;
      focused = null;
      for (const area of [browser.storage.local, browser.storage.session]) {
        for (const key of Object.keys(area.data)) delete area.data[key];
      }
    },
  };
  browser.storage.local = storageArea('local', browser.storage.onChanged);
  browser.storage.session = storageArea('session', browser.storage.onChanged);

  if (!android) {
    browser.windows = {
      async getCurrent() {
        return { id: focused.id };
      },
      async getAll({ populate = false } = {}) {
        return windows.map((w) => ({ id: w.id, type: w.type, ...(populate ? { tabs: w.tabs.map((t) => view(w, t)) } : {}) }));
      },
      async create({ url, incognito = false, focused: focus = true } = {}) {
        const w = openWindow({ incognito, focus });
        for (const u of url === undefined ? ['about:newtab'] : [url].flat()) addTab(w, { url: u });
        return { id: w.id, incognito, tabs: w.tabs.map((t) => view(w, t)) };
      },
      async update(windowId, { focused: focus }) {
        checkWindowId({ windowId });
        if (focus) focused = windowOf(windowId);
        return { id: windowId };
      },
      focusedId: () => focused?.id,
    };
    browser.contextMenus = {
      ContextType: { TAB: 'tab' },
      onClicked: event(),
      items: [],
      create: (item) => void browser.contextMenus.items.push(item),
      removeAll: async () => void (browser.contextMenus.items = []),
    };
    browser.omnibox = { setDefaultSuggestion: () => {}, onInputChanged: event(), onInputEntered: event() };
    browser.commands = { onCommand: event() };
  }
  return browser;
}
