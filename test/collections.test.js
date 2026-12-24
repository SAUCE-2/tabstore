import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newCollection,
  defaultPopupSelection,
  tabsToSave,
  canReopen,
  droppedLinks,
  skipSavedDuplicates,
  tabsInScope,
  resolveToolbarAction,
  toolbarScope,
  planWindowCollections,
  siteOf,
  excludeSite,
  formatUrl,
  removeTab,
  renameCollection,
  dedupeCollection,
  dedupeAll,
  BACKUP_VERSION,
  COPY_FORMATS,
  exportJson,
  exportText,
  formatCopy,
  formatHtml,
  formatImportSummary,
  formatText,
  importJson,
  importText,
  parseImport,
  clickSelection,
  limitSelection,
  pickTabs,
  tabKey,
  deleteTabs,
  moveTabs,
  newFolder,
  renameFolder,
  moveCollection,
  moveFolder,
  deleteFolder,
  folderPath,
  buildTree,
  flattenFolders,
  treeCollections,
  searchCollections,
  findTabs,
  findTabByUrl,
  omniboxDescription,
  sortCollections,
  reorderCollection,
  moveTab,
  addTabs,
  setLocked,
  setStarred,
  shouldRestoreInNewWindow,
  singleTabDisposition,
  starredFirst,
  tabCreateOptions,
  unlockedCollections,
  deleteCollection,
} from '../src/lib/collections.js';

const EXTENSION = 'moz-extension://abc/';
const PAGE = `${EXTENSION}tabstore.html`;
// An open browser tab.
const tab = (url, extra = {}) => ({ url, title: url.toUpperCase(), pinned: false, ...extra });
let n = 0;
const ids = () => `id${++n}`;
// A stored collection whose tabs have these ids, each at https://<id>.test/.
const stored = (id, tabIds, fields = {}) => ({ id, name: '', createdAt: 1, updatedAt: 1, ...fields, tabs: tabIds.map((t) => ({ id: t, url: `https://${t}.test/`, title: t })) });
// A stored collection with one tab, in folder `folderId`.
const inFolder = (id, folderId, fields = {}) => stored(id, [`${id}t`], { folderId, ...fields });
const folder = (id, parentId = null, name = id) => ({ id, name, parentId, createdAt: 1, updatedAt: 1 });
// Stored collections at the given positions, with the given ids.
const ranked = (positions) => Object.entries(positions).map(([id, position]) => stored(id, [], { name: id, position }));
// Collections A (oldest) to D (newest), shown newest first.
const four = () => ['A', 'B', 'C', 'D'].map((name, i) => ({ ...newCollection([tab(`https://${name}.test/`)], { now: i + 1, id: ids }), name }));
const names = (collections) => sortCollections(collections).map((c) => c.name);
const tabIdsOf = (c) => c.tabs.map((t) => t.id);
// The collections once a { changed, deleted } update is stored.
const apply = (collections, { changed = [], deleted = [] }) =>
  collections.filter((c) => !deleted.includes(c.id)).map((c) => changed.find((x) => x.id === c.id) ?? c).concat(changed.filter((x) => !collections.some((c) => c.id === x.id)));
// A tree as nested arrays of names, so a test reads like the sidebar.
const shape = (level) => [...level.folders.map((n) => [n.folder.name, shape(n)]), ...level.collections.map((c) => c.id)];

test('a saved collection keeps the tabs in order, with url and title only, and an optional trimmed name', () => {
  const collection = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 1000, id: ids });
  assert.equal(collection.createdAt, 1000);
  assert.equal(collection.updatedAt, 1000);
  assert.equal(collection.name, '', 'unnamed collections show their date and time');
  assert.deepEqual(collection.tabs.map((t) => t.url), ['https://a.test/', 'https://b.test/']);
  assert.deepEqual(Object.keys(collection.tabs[0]).sort(), ['id', 'title', 'url']);
  assert.equal(newCollection([tab('https://a.test/')], { name: '  Work  ', id: ids }).name, 'Work');
  assert.equal(newCollection([tab('https://a.test/')], { name: '   ', id: ids }).name, '');
});

test('saving skips TabStore\'s own pages and pinned tabs, unless savePinnedTabs is on', () => {
  const tabs = [tab('https://a.test/', { pinned: true }), tab(PAGE, { pinned: true }), tab(`${EXTENSION}options.html`), tab('https://b.test/')];
  assert.deepEqual(tabsToSave(tabs, EXTENSION).map((t) => t.url), ['https://b.test/']);
  assert.deepEqual(tabsToSave(tabs, EXTENSION, [], { savePinnedTabs: true }).map((t) => t.url), ['https://a.test/', 'https://b.test/']);
  assert.deepEqual(tabsToSave(tabs, EXTENSION, ['a.test'], { savePinnedTabs: true }).map((t) => t.url), ['https://b.test/'], 'excluded sites still stay open');
});

test('saving skips pages the browser won\'t let TabStore reopen: privileged and local pages in Firefox, javascript: everywhere', () => {
  const tabs = ['https://a.test/', 'about:addons', 'ABOUT:CONFIG', 'about:newtab', 'chrome://settings/', 'file:///etc/hosts', 'data:text/html,hi', 'JavaScript:void(0)', 'not a url'].map((url) => tab(url));
  assert.deepEqual(tabsToSave(tabs, EXTENSION, [], { isFirefox: true }).map((t) => t.url), ['https://a.test/', 'not a url']);
  assert.deepEqual(
    tabsToSave(tabs, EXTENSION).map((t) => t.url),
    ['https://a.test/', 'about:addons', 'ABOUT:CONFIG', 'about:newtab', 'chrome://settings/', 'file:///etc/hosts', 'data:text/html,hi', 'not a url'],
  );
});

test('saving takes a loading tab at the address it is going to, judged by every other rule, and keeps a committed address', () => {
  const pending = (url, pendingUrl, title = '') => tab(url, { pendingUrl, title });
  const tabs = [
    tab('https://a.test/'),
    pending('', 'https://new.test/'),
    pending('about:blank', 'https://from-blank.test/', 'about:blank'),
    pending('https://old.test/', 'https://next.test/', 'Old'),
    pending('', PAGE),
    pending('', 'https://excluded.test/'),
    pending('', 'javascript:void(0)'),
  ];
  assert.deepEqual(
    tabsToSave(tabs, EXTENSION, ['excluded.test']).map((t) => [t.url, t.title]),
    [
      ['https://a.test/', 'HTTPS://A.TEST/'],
      ['https://new.test/', ''],
      ['https://from-blank.test/', ''],
      ['https://old.test/', 'Old'],
    ],
  );
});

test('saving skips a tab with no address yet, in every browser', () => {
  const tabs = ['', 'about:blank', 'about:BLANK#x', 'about:blank?x'].map((url) => tab(url));
  tabs.push(tab('', { pendingUrl: '' }), tab('', { pendingUrl: 'about:blank' }), tab('https://a.test/about:blank'));
  for (const isFirefox of [false, true]) {
    assert.deepEqual(tabsToSave(tabs, EXTENSION, [], { isFirefox }).map((t) => t.url), ['https://a.test/about:blank']);
  }
});

test('about:blank can be reopened in every browser, though saving never takes it', () => {
  for (const url of ['about:blank', 'about:BLANK#x']) {
    assert.equal(canReopen(url, { isFirefox: true }), true);
    assert.equal(canReopen(url), true);
  }
  assert.equal(canReopen('about:config', { isFirefox: true }), false);
});

test('saving skips tabs from excluded sites, matched by exact host name', () => {
  const tabs = [tab('https://a.test/x'), tab('http://a.test:8080/'), tab('https://sub.a.test/'), tab('https://b.test/')];
  assert.deepEqual(tabsToSave(tabs, EXTENSION, ['a.test']).map((t) => t.url), ['https://sub.a.test/', 'https://b.test/']);
});
test('a dropped link takes its title from text/x-moz-url, or falls back to its URL from text/uri-list', () => {
  const drop = (data) => (type) => data[type] ?? '';
  assert.deepEqual(droppedLinks(drop({ 'text/x-moz-url': 'https://a.test/\nA\nhttps://b.test/\n', 'text/uri-list': 'https://c.test/' })), [
    { url: 'https://a.test/', title: 'A' },
    { url: 'https://b.test/', title: 'https://b.test/' },
  ]);
  assert.deepEqual(droppedLinks(drop({ 'text/uri-list': '# a comment\r\nhttps://c.test/\r\nnot a url\r\n' })), [
    { url: 'https://c.test/', title: 'https://c.test/' },
  ]);
  assert.deepEqual(droppedLinks(drop({ 'text/plain': 'https://d.test/' })), []);
  assert.deepEqual(droppedLinks(drop({ 'text/x-moz-url': 'https://e.test/' })), [{ url: 'https://e.test/', title: 'https://e.test/' }]);
});

test('skipSavedDuplicates drops URLs already in existing collections and repeated URLs in the same batch', () => {
  const existing = [
    newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 1, id: ids }),
    newCollection([tab('https://c.test/')], { now: 2, id: ids }),
  ];
  const incoming = [
    tab('https://a.test/'),
    tab('https://d.test/'),
    tab('https://c.test/'),
    tab('https://d.test/'),
    tab('https://e.test/'),
  ];
  assert.deepEqual(skipSavedDuplicates(incoming, existing).map((t) => t.url), ['https://d.test/', 'https://e.test/']);
  assert.deepEqual(skipSavedDuplicates([tab('https://a.test/')], existing), []);
  assert.deepEqual(skipSavedDuplicates([tab('https://x.test/'), tab('https://x.test/')], []).map((t) => t.url), ['https://x.test/']);
});
test('excluding a site adds its host name once, and ignores URLs with no site', () => {
  assert.equal(siteOf('https://a.test:8080/x?y'), 'a.test');
  assert.equal(siteOf('file:///home/a.html'), '');
  assert.equal(siteOf('not a url'), '');
  const sites = excludeSite(excludeSite([], 'https://b.test/'), 'https://a.test/x');
  assert.deepEqual(sites, ['a.test', 'b.test']);
  assert.equal(excludeSite(sites, 'https://a.test/y'), sites);
  assert.equal(excludeSite(sites, 'about:blank'), sites);
});
test('formatting a URL respects full, domain and none modes, falling back for non-http URLs', () => {
  assert.equal(formatUrl('https://www.example.com/a/b?c=1#d'), 'https://www.example.com/a/b?c=1#d');
  assert.equal(formatUrl('https://www.example.com/a/b?c=1#d', 'full'), 'https://www.example.com/a/b?c=1#d');
  assert.equal(formatUrl('https://www.example.com/a/b?c=1#d', 'domain'), 'example.com');
  assert.equal(formatUrl('https://WWW.BBC.co.uk/news', 'domain'), 'bbc.co.uk');
  assert.equal(formatUrl('https://docs.example.com/guide', 'domain'), 'docs.example.com');
  assert.equal(formatUrl('https://www.test/page', 'domain'), 'www.test', 'a bare www.<tld> host keeps its prefix');
  assert.equal(formatUrl('http://127.0.0.1:8080/a', 'domain'), '127.0.0.1');
  assert.equal(formatUrl('file:///home/a.html', 'domain'), 'file:///home/a.html');
  assert.equal(formatUrl('about:blank', 'domain'), 'about:blank');
  assert.equal(formatUrl('chrome://extensions', 'domain'), 'chrome://extensions');
  assert.equal(formatUrl('not a url', 'domain'), 'not a url');
  assert.equal(formatUrl('https://www.example.com/a', 'none'), '');
  assert.equal(formatUrl('file:///home/a.html', 'none'), '');
  assert.equal(formatUrl('https://www.example.com/a', 'unknown'), 'https://www.example.com/a');
});
test('each save scope takes the right tabs of the window, in tab order', () => {
  // Five tabs, out of order; tabs 1 and 2 are grouped and selected, tab 2 is the one clicked.
  const tabs = [4, 0, 2, 1, 3].map((index) => ({
    id: `t${index}`,
    index,
    groupId: index === 1 || index === 2 ? 7 : -1,
    highlighted: index === 1 || index === 2,
  }));
  const clicked = tabs.find((t) => t.index === 2);
  const pick = (scope, on = clicked) => tabsInScope(scope, tabs, on).map((t) => t.index);
  assert.deepEqual(pick('window'), [0, 1, 2, 3, 4]);
  assert.deepEqual(pick('group'), [1, 2]);
  assert.deepEqual(pick('group', tabs[0]), [], 'a tab with no group saves nothing');
  assert.deepEqual(pick('selected'), [1, 2]);
  assert.deepEqual(pick('this'), [2]);
  assert.deepEqual(pick('others'), [0, 1, 3, 4]);
  assert.deepEqual(pick('left'), [0, 1]);
  assert.deepEqual(pick('right'), [3, 4]);
});

test('toolbarScope picks the right scope for window, current and smart actions', () => {
  const oneSelected = [
    { id: 1, index: 0, highlighted: true },
    { id: 2, index: 1, highlighted: false },
  ];
  const twoSelected = [
    { id: 1, index: 0, highlighted: true },
    { id: 2, index: 1, highlighted: true },
    { id: 3, index: 2, highlighted: false },
  ];
  assert.equal(toolbarScope('window', twoSelected), 'window');
  assert.equal(toolbarScope('current', twoSelected), 'this');
  assert.equal(toolbarScope('smart', oneSelected), 'window', 'a single highlighted tab falls back to the window');
  assert.equal(toolbarScope('smart', twoSelected), 'selected', 'multiple highlighted tabs save the selection');
  assert.equal(toolbarScope('unknown', twoSelected), 'window');
});

test('resolveToolbarAction handles every toolbar action and legacy useActionPopup', () => {
  assert.equal(resolveToolbarAction(), 'window');
  assert.equal(resolveToolbarAction({}), 'window');
  assert.equal(resolveToolbarAction({ toolbarAction: 'window' }), 'window');
  assert.equal(resolveToolbarAction({ toolbarAction: 'smart' }), 'smart');
  assert.equal(resolveToolbarAction({ toolbarAction: 'current' }), 'current');
  assert.equal(resolveToolbarAction({ toolbarAction: 'popup' }), 'popup');
  assert.equal(resolveToolbarAction({ toolbarAction: 'unknown' }), 'window');
  assert.equal(resolveToolbarAction({ useActionPopup: true }), 'popup');
  assert.equal(resolveToolbarAction({ useActionPopup: true, toolbarAction: 'window' }), 'popup');
  assert.equal(resolveToolbarAction({ useActionPopup: true, toolbarAction: 'smart' }), 'popup');
  assert.equal(resolveToolbarAction({ useActionPopup: false, toolbarAction: 'current' }), 'current');
});

test('planWindowCollections creates one collection per window, respecting filters and skipDuplicates', () => {
  const win1 = [
    tab('https://b.test/', { id: 2, index: 1 }),
    tab('https://a.test/', { id: 1, index: 0 }),
    tab('https://pinned.test/', { id: 3, index: 2, pinned: true }),
    tab(PAGE, { id: 4, index: 3 }),
  ];
  const winEmpty = [
    tab('https://excluded.test/', { id: 5, index: 0 }),
    tab('https://pinned-only.test/', { id: 6, index: 1, pinned: true }),
  ];
  const win2 = [
    tab('https://c.test/', { id: 7, index: 0 }),
    tab('https://b.test/', { id: 8, index: 1 }),
  ];

  const basic = planWindowCollections([win1, winEmpty, win2], EXTENSION, {
    excludedSites: ['excluded.test'],
    now: 100,
    id: ids,
  });
  assert.deepEqual(
    basic.collections.map((c) => [c.createdAt, c.tabs.map((t) => t.url)]),
    [
      [100, ['https://a.test/', 'https://b.test/']],
      [101, ['https://c.test/', 'https://b.test/']],
    ],
  );
  assert.deepEqual(basic.tabIds, [1, 2, 7, 8]);

  // With savePinnedTabs on, pinned web tabs are included too (still skipping excluded and TabStore).
  const withPinned = planWindowCollections([win1, winEmpty], EXTENSION, {
    excludedSites: ['excluded.test'],
    savePinnedTabs: true,
    now: 200,
    id: ids,
  });
  assert.deepEqual(
    withPinned.collections.map((c) => c.tabs.map((t) => t.url)),
    [['https://a.test/', 'https://b.test/', 'https://pinned.test/'], ['https://pinned-only.test/']],
  );
  assert.deepEqual(withPinned.tabIds, [1, 2, 3, 6]);

  // With skipDuplicates on, URLs in existing collections, earlier windows or repeated in a window
  // are skipped when creating collections, while every eligible tab id is still returned to close.
  const existing = [newCollection([tab('https://a.test/')], { now: 1, id: ids })];
  const win3AllDupes = [tab('https://a.test/', { id: 9, index: 0 }), tab('https://c.test/', { id: 10, index: 1 })];
  const deduped = planWindowCollections([win1, win2, win3AllDupes], EXTENSION, {
    skipDuplicates: true,
    existing,
    now: 300,
    id: ids,
  });
  assert.deepEqual(
    deduped.collections.map((c) => c.tabs.map((t) => t.url)),
    [['https://b.test/'], ['https://c.test/']],
  );
  assert.deepEqual(deduped.tabIds, [1, 2, 7, 8, 9, 10]);

  // In Firefox, pages TabStore couldn't reopen stay open.
  const firefox = planWindowCollections([[tab('about:addons', { id: 11, index: 0 }), tab('https://a.test/', { id: 12, index: 1 })]], EXTENSION, {
    isFirefox: true,
    id: ids,
  });
  assert.deepEqual(firefox.collections.map((c) => c.tabs.map((t) => t.url)), [['https://a.test/']]);
  assert.deepEqual(firefox.tabIds, [12]);
});

test('opening or deleting a tab removes it from its collection', () => {
  const collection = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 1, id: ids });
  const after = removeTab(collection, collection.tabs[0].id, 5);
  assert.deepEqual(after.tabs.map((t) => t.url), ['https://b.test/']);
  assert.equal(after.updatedAt, 5);
  assert.equal(collection.tabs.length, 2, 'collections are not mutated');
});

test('renaming a collection sets its name and trims it', () => {
  const collection = newCollection([tab('https://a.test/')], { now: 1, id: ids });
  assert.equal(renameCollection(collection, '  Reading  ', 9).name, 'Reading');
  assert.equal(renameCollection(collection, '  Reading  ', 9).updatedAt, 9);
  assert.equal(renameCollection(collection, ' ', 9), collection, 'an unchanged name changes nothing');
});

test('removing duplicates in a collection keeps the first copy of each exact URL', () => {
  const collection = newCollection(
    [tab('https://a.test/'), tab('https://a.test/#x'), tab('https://a.test/'), tab('https://a.test')],
    { now: 1, id: ids },
  );
  const after = dedupeCollection(collection, 2);
  assert.deepEqual(after.tabs.map((t) => t.url), ['https://a.test/', 'https://a.test/#x', 'https://a.test']);
  assert.equal(after.tabs[0].id, collection.tabs[0].id);
  assert.equal(dedupeCollection(after, 3), after, 'an unchanged collection is returned as is');
});

test('removing duplicates in all collections keeps the copy in the oldest collection and drops collections left empty', () => {
  const newer = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 20, id: ids });
  const older = newCollection([tab('https://a.test/')], { now: 10, id: ids });
  const onlyDupes = newCollection([tab('https://b.test/')], { now: 30, id: ids });
  const { changed, deleted } = dedupeAll([newer, onlyDupes, older], 99);
  assert.deepEqual(deleted, [onlyDupes.id]);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].id, newer.id);
  assert.deepEqual(changed[0].tabs.map((t) => t.url), ['https://b.test/']);
});

test('text export and copying write each collection, oldest first, as url-title, title-url, url or markdown lines', () => {
  const newer = newCollection([{ url: 'https://c.test/', title: 'C' }], { now: 2, id: ids });
  const older = newCollection(
    [
      { url: 'https://a.test/', title: 'Alpha' },
      { url: 'https://b.test/', title: '' },
    ],
    { now: 1, id: ids },
  );

  for (const format of COPY_FORMATS) assert.match(formatCopy([newer], format).text, /https:\/\/c\.test\//, `${format} copies the link`);
  const urlTitle = 'https://a.test/ | Alpha\nhttps://b.test/ | \n\nhttps://c.test/ | C\n';
  assert.equal(exportText([newer, older]), urlTitle);
  assert.equal(formatText([newer, older]), urlTitle);
  assert.equal(formatText([newer, older], 'url-title'), urlTitle);
  assert.equal(formatText([newer, older], 'title-url'), 'Alpha | https://a.test/\nhttps://b.test/ | https://b.test/\n\nC | https://c.test/\n');
  assert.equal(formatText([newer, older], 'url'), 'https://a.test/\nhttps://b.test/\n\nhttps://c.test/\n');
  assert.equal(
    formatText([newer, older], 'markdown'),
    '[Alpha](https://a.test/)\n[https://b.test/](https://b.test/)\n\n[C](https://c.test/)\n',
  );
  assert.equal(formatText([newer, older], 'unknown'), formatText([newer, older], 'url-title'), 'unknown formats fall back to url-title');
  assert.equal(formatText([], 'url'), '');
});

test('markdown formatting escapes brackets, backslashes, angle brackets, newlines and URL parentheses cleanly', () => {
  const collection = newCollection(
    [
      { url: 'https://en.wikipedia.org/wiki/Foo_(bar)', title: 'Foo [bar] \\ <baz>' },
      { url: 'https://a.test/path with spaces<1>\\x', title: 'Line 1\nLine 2\r\nLine 3' },
      { url: 'https://b.test/(x)', title: '' },
    ],
    { now: 1, id: ids },
  );
  assert.equal(
    formatText([collection], 'markdown'),
    '[Foo \\[bar\\] \\\\ \\<baz\\>](https://en.wikipedia.org/wiki/Foo_%28bar%29)\n' +
      '[Line 1 Line 2 Line 3](https://a.test/path%20with%20spaces%3C1%3E%5Cx)\n' +
      '[https://b.test/(x)](https://b.test/%28x%29)\n',
  );
});

test('formatHtml and formatCopy build escaped HTML lists for rich links and plain text for every format', () => {
  const older = newCollection(
    [
      { url: 'https://a.test/?x=1&y="2"', title: 'Tom & Jerry <3 \'quote\'' },
      { url: 'https://b.test/', title: '' },
    ],
    { now: 1, id: ids },
  );
  const newer = newCollection([{ url: 'https://c.test/', title: 'C' }], { now: 2, id: ids });

  const expectedHtml =
    '<ul><li><a href="https://a.test/?x=1&amp;y=&quot;2&quot;">Tom &amp; Jerry &lt;3 &apos;quote&apos;</a></li>' +
    '<li><a href="https://b.test/">https://b.test/</a></li></ul>\n' +
    '<ul><li><a href="https://c.test/">C</a></li></ul>';

  assert.equal(formatHtml([newer, older]), expectedHtml);
  assert.equal(formatHtml([]), '');
  assert.deepEqual(formatCopy([newer, older], 'rich'), {
    text: 'https://a.test/?x=1&y="2" | Tom & Jerry <3 \'quote\'\nhttps://b.test/ | \n\nhttps://c.test/ | C\n',
    html: expectedHtml,
  });
  assert.deepEqual(formatCopy([newer], 'markdown'), {
    text: '[C](https://c.test/)\n',
    html: null,
  });
  assert.deepEqual(formatCopy([newer]), {
    text: 'https://c.test/ | C\n',
    html: null,
  });
});

test('import reads collections separated by blank lines, titles optional, and round-trips export', () => {
  const text = '\r\nhttps://a.test/ | A | with bar\nhttps://b.test/\n\n\n  https://c.test/   |  C \n';
  const collections = importText(text, { now: 50, id: ids });
  assert.equal(collections.length, 2);
  assert.deepEqual(collections[0].tabs.map(({ url, title }) => [url, title]), [
    ['https://a.test/', 'A | with bar'],
    ['https://b.test/', 'https://b.test/'],
  ]);
  assert.deepEqual(collections[1].tabs.map(({ url, title }) => [url, title]), [['https://c.test/', 'C']]);
  assert.ok(collections[0].createdAt < collections[1].createdAt, 'import keeps the order of the text');
  assert.equal(exportText(importText(exportText(collections), { now: 1, id: ids })), exportText(collections));
});

test('importText validates http(s) URLs, skips headings and unsafe schemes, and drops empty blocks', () => {
  const text = [
    '# Reading list',
    'just some notes | with a pipe',
    'javascript:alert(1) | XSS',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'chrome://settings',
    'about:blank',
    'ftp://files.example.com/a',
    'http:no-slashes',
    'https://a.test/has space',
    'https://a.test/\u007fdelete',
    'https://',
    'https://a.test:99999/',
    '',
    'Notes before links',
    'HTTP://localhost:8080/page | Local',
    'https://[2001:db8::1]/path?q=1#top | IPv6',
    'javascript:void(0) | Ignored',
    '',
    'Another heading only',
    '',
    'https://valid.test/',
  ].join('\n');

  const collections = importText(text, { now: 100, id: ids });
  assert.equal(collections.length, 2);
  assert.deepEqual(
    collections[0].tabs.map(({ url, title }) => [url, title]),
    [
      ['HTTP://localhost:8080/page', 'Local'],
      ['https://[2001:db8::1]/path?q=1#top', 'IPv6'],
    ],
  );
  assert.deepEqual(
    collections[1].tabs.map(({ url, title }) => [url, title]),
    [['https://valid.test/', 'https://valid.test/']],
  );
  assert.deepEqual(
    collections.map((c) => c.createdAt),
    [100, 101],
    'dropped blocks do not leave timestamp gaps',
  );
  assert.deepEqual(importText('Just notes\n\njavascript:alert(1)\n'), []);
});

test('exportJson and importJson round-trip folders, hierarchy, metadata and manual order with remapped IDs', () => {
  const parent = { id: 'f-parent', name: 'Work', parentId: null, createdAt: 10, updatedAt: 11 };
  const child = { id: 'f-child', name: 'Docs', parentId: 'f-parent', createdAt: 20, updatedAt: 25 };
  const emptyFolder = { id: 'f-empty', name: 'Archive', parentId: null, createdAt: 30, updatedAt: 30 };

  const inChild = {
    id: 'c-1',
    name: 'Specs',
    createdAt: 100,
    updatedAt: 150,
    folderId: 'f-child',
    position: 2.5,
    starred: true,
    locked: true,
    tabs: [
      { id: 't-1', url: 'https://a.test/', title: 'Alpha' },
      { id: 't-2', url: 'https://b.test/', title: '' },
    ],
  };
  const atRoot = {
    id: 'c-2',
    name: '',
    createdAt: 200,
    updatedAt: 200,
    position: 1,
    tabs: [{ id: 't-3', url: 'https://c.test/', title: 'Gamma' }],
  };

  const json = exportJson({ collections: [inChild, atRoot], folders: [child, emptyFolder, parent] });
  const raw = JSON.parse(json);
  assert.equal(raw.v, BACKUP_VERSION);
  assert.equal(raw.folders.length, 3);
  assert.equal(raw.collections.length, 2);

  const restored = importJson(`\uFEFF${json}`, { now: 999, id: ids });
  assert.equal(restored.folders.length, 3);
  assert.equal(restored.collections.length, 2);

  // Every ID is freshly generated and distinct from originals.
  const originalIds = new Set(['f-parent', 'f-child', 'f-empty', 'c-1', 'c-2', 't-1', 't-2', 't-3']);
  const restoredIds = [
    ...restored.folders.map((f) => f.id),
    ...restored.collections.map((c) => c.id),
    ...restored.collections.flatMap((c) => c.tabs.map((t) => t.id)),
  ];
  assert.equal(new Set(restoredIds).size, restoredIds.length, 'every imported ID is unique');
  for (const newId of restoredIds) assert.ok(!originalIds.has(newId), `${newId} should not reuse an original ID`);

  // Hierarchy and metadata are preserved.
  const work = restored.folders.find((f) => f.name === 'Work');
  const docs = restored.folders.find((f) => f.name === 'Docs');
  const archive = restored.folders.find((f) => f.name === 'Archive');
  assert.equal(work.parentId, null);
  assert.equal(work.createdAt, 10);
  assert.equal(work.updatedAt, 11);
  assert.equal(docs.parentId, work.id);
  assert.equal(docs.createdAt, 20);
  assert.equal(docs.updatedAt, 25);
  assert.equal(archive.parentId, null);

  const specs = restored.collections.find((c) => c.name === 'Specs');
  assert.equal(specs.folderId, docs.id);
  assert.equal(specs.createdAt, 100);
  assert.equal(specs.updatedAt, 150);
  assert.equal(specs.position, 2.5);
  assert.equal(specs.starred, true);
  assert.equal(specs.locked, true);
  assert.deepEqual(
    specs.tabs.map(({ url, title }) => [url, title]),
    [
      ['https://a.test/', 'Alpha'],
      ['https://b.test/', ''],
    ],
  );

  const unnamed = restored.collections.find((c) => c.name === '');
  assert.equal(unnamed.folderId, undefined);
  assert.equal(unnamed.position, 1);
  assert.equal(unnamed.starred, undefined);
  assert.equal(unnamed.locked, undefined);

  // Importing the same backup a second time produces another completely disjoint set of IDs.
  const second = importJson(json, { now: 1000, id: ids });
  const secondIds = new Set([
    ...second.folders.map((f) => f.id),
    ...second.collections.map((c) => c.id),
    ...second.collections.flatMap((c) => c.tabs.map((t) => t.id)),
  ]);
  for (const firstId of restoredIds) assert.ok(!secondIds.has(firstId));

  // Sidebar tree shape matches the original.
  const treeNames = (level) => [
    ...level.folders.map((n) => [n.folder.name, treeNames(n)]),
    ...level.collections.map((c) => c.name || 'unnamed'),
  ];
  assert.deepEqual(
    treeNames(buildTree(restored.folders, restored.collections)),
    treeNames(buildTree([parent, child, emptyFolder], [inChild, atRoot])),
  );
});

test('importJson strictly validates schema, rejects unsupported versions, sanitises records and breaks cycles', () => {
  assert.throws(() => importJson('{not json'), /Invalid JSON backup/);
  assert.throws(() => importJson('[]'), /Unsupported backup format/);
  assert.throws(() => importJson('null'), /Unsupported backup format/);
  assert.throws(() => importJson('{}'), /Unsupported backup format/);
  assert.throws(() => importJson(JSON.stringify({ v: 0, folders: [], collections: [] })), /Unsupported backup format/);
  assert.throws(() => importJson(JSON.stringify({ v: 2, folders: [], collections: [] })), /newer version of TabStore/);
  assert.throws(() => importJson(JSON.stringify({ v: 1, collections: 'bad' })), /Invalid backup format/);
  assert.throws(() => importJson(JSON.stringify({ v: 1, folders: 'bad', collections: [] })), /Invalid backup format/);
  assert.throws(() => importJson(JSON.stringify({ v: 1, folders: null, collections: [] })), /Invalid backup format/);

  // Crafted backup: forward child reference, duplicate folder ID, empty folder name, loop,
  // missing parent, __proto__ ID, unsafe URLs, invalid types and unknown properties.
  const crafted = JSON.stringify({
    v: 1,
    folders: [
      null,
      { id: '', name: 'No ID', parentId: null },
      { id: 'blank', name: '   ', parentId: null },
      { id: 'child', name: 'Child', parentId: '__proto__', createdAt: 2 },
      { id: '__proto__', name: 'Root', parentId: 'missing', createdAt: 1 },
      { id: '__proto__', name: 'Duplicate Root', parentId: null, createdAt: 99 },
      { id: 'loop-a', name: 'Loop A', parentId: 'loop-b', createdAt: 3 },
      { id: 'loop-b', name: 'Loop B', parentId: 'loop-a', createdAt: 4 },
    ],
    collections: [
      null,
      'not an object',
      { id: 'empty', name: 'Empty', tabs: [{ url: 'javascript:alert(1)', title: 'Bad' }] },
      {
        id: 'mixed',
        name: '  Clean  ',
        folderId: 'child',
        createdAt: 'not a number',
        position: 'bad',
        starred: 'true',
        locked: 1,
        extra: 'stripped',
        tabs: [
          null,
          { url: 'javascript:alert(1)', title: 'XSS' },
          { url: 'data:text/html,hi', title: 'Data' },
          { url: 'vbscript:msgbox(1)', title: 'VBS' },
          { url: 'file:///etc/hosts', title: 'File' },
          { url: 'https://a.test/\u0000bad', title: 'Control' },
          { url: '  https://ok.test/  ', title: 'OK', extra: true },
          { url: 'https://notitle.test/', title: 42 },
        ],
      },
      {
        id: 'orphan',
        name: 123,
        folderId: 'does-not-exist',
        tabs: [{ url: 'https://orphan.test/', title: 'Orphan' }],
      },
    ],
  });

  const { folders, collections, skipped } = importJson(crafted, { now: 500, id: ids });
  assert.equal(skipped, 6, 'every tab left out is counted');
  assert.deepEqual(
    folders.map((f) => f.name),
    ['Child', 'Root', 'Loop A', 'Loop B'],
  );
  const root = folders.find((f) => f.name === 'Root');
  const child = folders.find((f) => f.name === 'Child');
  const loopA = folders.find((f) => f.name === 'Loop A');
  const loopB = folders.find((f) => f.name === 'Loop B');
  assert.equal(root.parentId, null, 'missing parent becomes top level');
  assert.equal(child.parentId, root.id, 'forward reference and __proto__ id remap safely');
  assert.equal(loopA.parentId, null, 'cycle broken on import');
  assert.equal(loopB.parentId, null, 'cycle broken on import');

  assert.equal(collections.length, 2);
  const [mixed, orphan] = collections;
  assert.equal(mixed.name, 'Clean');
  assert.equal(mixed.folderId, child.id);
  assert.equal(mixed.createdAt, 500);
  assert.equal(mixed.updatedAt, 500);
  assert.equal(mixed.position, undefined);
  assert.equal(mixed.starred, undefined);
  assert.equal(mixed.locked, undefined);
  assert.equal('extra' in mixed, false);
  assert.deepEqual(
    mixed.tabs.map(({ url, title }) => [url, title]),
    [
      ['file:///etc/hosts', 'File'],
      ['https://ok.test/', 'OK'],
      ['https://notitle.test/', ''],
    ],
  );
  assert.deepEqual(Object.keys(mixed.tabs[0]).sort(), ['id', 'title', 'url']);

  assert.equal(orphan.name, '');
  assert.equal(orphan.folderId, undefined, 'dangling folderId lands at top level');
  assert.equal(orphan.createdAt, 501);
});

test('a JSON backup brings back every kind of page that can be saved, and text import only web pages', () => {
  const urls = [
    'file:///docs/a.pdf',
    'chrome://settings/',
    'edge://settings/',
    'about:version',
    'view-source:https://a.test/',
    'chrome-extension://abc/page.html',
    'moz-extension://abc/page.html',
    'https://a.test/',
  ];
  const saved = tabsToSave(urls.map((url) => tab(url)), 'chrome-extension://fake/').map((t) => t.url);
  const backup = exportJson({ collections: [newCollection(saved.map((url) => ({ url, title: '' })))], folders: [] });
  const { collections, skipped } = importJson(backup);
  assert.deepEqual(collections[0].tabs.map((t) => t.url), saved);
  assert.equal(skipped, 0);
  assert.equal(importJson(JSON.stringify({ v: 1, collections: [{ tabs: [{ url: 'view-source:javascript:alert(1)' }] }] })).skipped, 1);
  assert.deepEqual(importText(urls.join('\n'))[0].tabs.map((t) => t.url), ['https://a.test/']);
});

test('importJson keeps timestamps and positions of zero', () => {
  const { folders, collections } = importJson(
    JSON.stringify({
      v: 1,
      folders: [{ id: 'f', name: 'F', createdAt: 0, updatedAt: 0 }],
      collections: [{ name: 'C', createdAt: 0, updatedAt: 0, position: 0, tabs: [{ url: 'https://a.test/' }] }],
    }),
    { now: 500, id: ids },
  );
  assert.deepEqual([folders[0].createdAt, folders[0].updatedAt], [0, 0]);
  assert.deepEqual([collections[0].createdAt, collections[0].updatedAt, collections[0].position], [0, 0, 0]);
});

test('a JSON backup lists folders oldest first and collections in sidebar order, leaving out empty collections and unset fields', () => {
  const json = exportJson({
    folders: [folder('b'), folder('a'), { ...folder('c'), createdAt: 0 }],
    collections: [
      inFolder('x', null, { position: 2, starred: false, locked: false, stray: 'left out' }),
      inFolder('y', 'a', { position: 1 }),
      stored('empty', []),
    ],
  });
  assert.match(json, /^{\n {2}"v": 1,\n {2}"folders": \[\n/);
  assert.ok(json.endsWith('}\n'));
  const backup = JSON.parse(json);
  assert.deepEqual(backup.folders.map((f) => f.id), ['c', 'a', 'b']);
  assert.deepEqual(backup.collections, [
    { id: 'y', name: '', createdAt: 1, updatedAt: 1, folderId: 'a', position: 1, tabs: [{ id: 'yt', url: 'https://yt.test/', title: 'yt' }] },
    { id: 'x', name: '', createdAt: 1, updatedAt: 1, position: 2, tabs: [{ id: 'xt', url: 'https://xt.test/', title: 'xt' }] },
  ]);
});

test('parseImport auto-detects JSON backups vs plain text and honours explicit format', () => {
  const backup = exportJson({
    folders: [{ id: 'f1', name: 'Work', parentId: null, createdAt: 1, updatedAt: 1 }],
    collections: [{ id: 'c1', name: 'Tabs', folderId: 'f1', createdAt: 2, updatedAt: 2, tabs: [{ id: 't1', url: 'https://a.test/', title: 'A' }] }],
  });

  const fromJson = parseImport(backup, { id: ids });
  assert.equal(fromJson.folders.length, 1);
  assert.equal(fromJson.collections.length, 1);
  assert.equal(fromJson.collections[0].name, 'Tabs');

  const fromText = parseImport('https://a.test/ | A\n', { id: ids });
  assert.equal(fromText.folders.length, 0);
  assert.equal(fromText.collections.length, 1);

  const noteWithBrace = parseImport('{notes}\nhttps://a.test/ | A\n', { id: ids });
  assert.equal(noteWithBrace.folders.length, 0);
  assert.equal(noteWithBrace.collections.length, 1);

  assert.throws(() => parseImport('{"v": 99, "collections": []}', { id: ids }), /newer version/);
  assert.throws(() => parseImport('{"v": 1, "collections": [', { id: ids }), /Invalid JSON backup/);
  assert.throws(() => parseImport('https://a.test/ | A\n', { format: 'json', id: ids }), /Invalid JSON backup/);
  assert.equal(parseImport(backup, { format: 'text', id: ids }).collections.length, 0);
});

test('formatImportSummary formats singular and plural counts cleanly', () => {
  assert.equal(formatImportSummary({ tabs: 1, collections: 1 }), 'Imported 1 tab in 1 collection.');
  assert.equal(formatImportSummary({ tabs: 3, collections: 2 }), 'Imported 3 tabs in 2 collections.');
  assert.equal(formatImportSummary({ tabs: 2, collections: 1, folders: 1 }), 'Imported 2 tabs in 1 collection and 1 folder.');
  assert.equal(formatImportSummary({ tabs: 5, collections: 2, folders: 3 }), 'Imported 5 tabs in 2 collections and 3 folders.');
  assert.equal(formatImportSummary({ folders: 1 }), 'Imported 1 folder.');
  assert.equal(formatImportSummary({ folders: 2 }), 'Imported 2 folders.');
  assert.equal(formatImportSummary({}), '');
});

const order = ['a', 'b', 'c', 'd', 'e'];
const sel = (ids, anchor = null) => ({ selected: new Set(ids), anchor });
const selectedIds = ({ selected }) => [...selected].sort();

test('a plain click selects only that tab and makes it the anchor', () => {
  const after = clickSelection(sel(['a', 'b'], 'a'), order, 'd');
  assert.deepEqual(selectedIds(after), ['d']);
  assert.equal(after.anchor, 'd');
});

test('Ctrl/Cmd+click toggles one tab and moves the anchor', () => {
  let s = clickSelection(sel(['a'], 'a'), order, 'c', { toggle: true });
  assert.deepEqual(selectedIds(s), ['a', 'c']);
  assert.equal(s.anchor, 'c');
  s = clickSelection(s, order, 'a', { toggle: true });
  assert.deepEqual(selectedIds(s), ['c']);
});

test('Shift+click selects the range from the anchor, either way round, and keeps the anchor', () => {
  assert.deepEqual(selectedIds(clickSelection(sel(['b', 'e'], 'b'), order, 'd', { range: true })), ['b', 'c', 'd']);
  const up = clickSelection(sel(['d'], 'd'), order, 'b', { range: true });
  assert.deepEqual(selectedIds(up), ['b', 'c', 'd']);
  assert.equal(up.anchor, 'd');
});

test('Shift with toggle adds the range to the selection', () => {
  assert.deepEqual(selectedIds(clickSelection(sel(['a', 'd'], 'd'), order, 'e', { range: true, toggle: true })), ['a', 'd', 'e']);
});

test('Shift+click with no anchor on screen acts like a plain click', () => {
  assert.deepEqual(selectedIds(clickSelection(sel([], 'gone'), order, 'c', { range: true })), ['c']);
});

test('limiting a selection to the tabs on screen drops hidden tabs and a hidden anchor', () => {
  const after = limitSelection(sel(['a', 'x', 'c'], 'x'), order);
  assert.deepEqual(selectedIds(after), ['a', 'c']);
  assert.equal(after.anchor, null);
  assert.equal(limitSelection(sel(['a'], 'a'), order).anchor, 'a');
});

test('picking tabs keeps only collections that hold them, cut down to those tabs', () => {
  const picked = pickTabs([stored('one', ['a', 'b']), stored('two', ['c']), stored('three', ['d', 'e'])], new Set(['one/b', 'three/d', 'three/e']));
  assert.deepEqual(picked.map((c) => [c.id, tabIdsOf(c)]), [['one', ['b']], ['three', ['d', 'e']]]);
});

test('deleting tabs across collections changes the ones that hold them and deletes emptied ones', () => {
  const { changed, deleted } = deleteTabs([stored('one', ['a', 'b']), stored('two', ['c']), stored('three', ['d'])], new Set(['one/a', 'two/c']), 5);
  assert.deepEqual(changed.map((c) => [c.id, tabIdsOf(c), c.updatedAt]), [['one', ['b'], 5]]);
  assert.deepEqual(deleted, ['two']);
});

test('moving tabs appends them to the target in order, leaves tabs already there, and deletes emptied sources', () => {
  const collections = [stored('one', ['a', 'b']), stored('two', ['c', 'd']), stored('three', ['e'])];
  const { changed, deleted } = moveTabs(collections, new Set(['one/b', 'two/c', 'three/e']), 'two', { now: 9 });
  assert.deepEqual(changed.map((c) => [c.id, tabIdsOf(c)]), [['one', ['a']], ['two', ['c', 'd', 'b', 'e']]]);
  assert.equal(changed[1].updatedAt, 9);
  assert.deepEqual(deleted, ['three']);
});

test('moving tabs into a new collection keeps their ids and order', () => {
  const { changed, deleted } = moveTabs([stored('one', ['a', 'b']), stored('two', ['c'])], new Set(['one/b', 'two/c']), null, { now: 7, id: () => 'new' });
  assert.deepEqual(changed.map((c) => [c.id, tabIdsOf(c)]), [['one', ['a']], ['new', ['b', 'c']]]);
  assert.equal(changed[1].createdAt, 7);
  assert.deepEqual(deleted, ['two']);
});

// Two collections can hold the same tab id: sync merges each by itself, so a tab moved in one browser
// while its old collection is edited in another ends up in both.
test('picking, deleting and moving a tab leaves one with its id in another collection alone', () => {
  const collections = [stored('one', ['x', 'a']), stored('two', ['x', 'b']), stored('three', ['c'])];
  const picked = new Set(['two/x']);
  assert.deepEqual(pickTabs(collections, picked).map((c) => [c.id, tabIdsOf(c)]), [['two', ['x']]]);
  assert.deepEqual(deleteTabs(collections, picked).changed.map((c) => [c.id, tabIdsOf(c)]), [['two', ['b']]]);
  assert.deepEqual(moveTabs(collections, picked, 'three').changed.map((c) => [c.id, tabIdsOf(c)]), [['two', ['b']], ['three', ['c', 'x']]]);
});

test('moving a tab to a collection that has its id keeps both tabs, the moved one with a new id', () => {
  const other = { id: 'x', url: 'https://other.test/', title: 'Other' };
  const collections = [stored('one', ['a', 'x']), { ...stored('two', ['b']), tabs: [other, ...stored('two', ['b']).tabs] }];
  const [, x] = collections[0].tabs;
  const id = () => 'new';
  const expected = (tabs) => ({ changed: [{ ...collections[0], tabs: [collections[0].tabs[0]], updatedAt: 9 }, { ...collections[1], tabs, updatedAt: 9 }], deleted: [] });
  const [, b] = collections[1].tabs;
  assert.deepEqual(moveTabs(collections, new Set(['one/x']), 'two', { now: 9, id }), expected([other, b, { ...x, id: 'new' }]));
  const byId = ({ changed, deleted }) => ({ changed: changed.toSorted((c, d) => c.id.localeCompare(d.id)), deleted });
  assert.deepEqual(byId(moveTab(collections, 'one', 'x', 'two', 'b', 9, id)), expected([other, { ...x, id: 'new' }, b]));
  assert.deepEqual(byId(moveTab(collections, 'one', 'x', 'two', 'x', 9, id)), expected([{ ...x, id: 'new' }, other, b]), 'to just before the tab with its id');
});

test('moving two tabs that share an id keeps both', () => {
  let n = 0;
  const { changed, deleted } = moveTabs([stored('one', ['x']), stored('two', ['x', 'a'])], new Set(['one/x', 'two/x']), null, { id: () => `n${++n}` });
  assert.deepEqual(changed.map((c) => [c.id, tabIdsOf(c)]), [['two', ['a']], ['n1', ['x', 'n2']]]);
  assert.deepEqual(deleted, ['one']);
});

test('moving nothing, or into a collection that is gone, changes nothing', () => {
  const collections = [stored('one', ['a']), stored('two', ['b'])];
  assert.deepEqual(moveTabs(collections, new Set(['two/b']), 'two'), { changed: [], deleted: [] });
  assert.deepEqual(moveTabs(collections, new Set(['one/a']), 'gone'), { changed: [], deleted: [] });
});

test('a new folder has a trimmed name and a parent, and a rename never empties it', () => {
  const f = newFolder('  Work ', 'p1', { now: 5, id: ids });
  assert.deepEqual({ ...f, id: 'x' }, { id: 'x', name: 'Work', parentId: 'p1', createdAt: 5, updatedAt: 5 });
  assert.equal(renameFolder(f, '   ', 9), f, 'an empty name keeps the old one');
  assert.equal(renameFolder(f, 'Work', 9), f);
  assert.deepEqual(renameFolder(f, ' Play ', 9), { ...f, name: 'Play', updatedAt: 9 });
});

test('the tree nests folders and collections, folders first by name, then collections newest first', () => {
  const folders = [folder('b', null, 'Beta'), folder('a', null, 'alpha'), folder('c', 'a', 'Child')];
  const collections = [inFolder('top1', undefined), inFolder('top2', null, { createdAt: 2 }), inFolder('inA', 'a'), inFolder('inC', 'c')];
  const tree = buildTree(folders, collections);
  assert.deepEqual(shape(tree), [['alpha', [['Child', ['inC']], 'inA']], ['Beta', []], 'top2', 'top1']);
  assert.equal(tree.tabCount, 4);
  assert.equal(tree.folders[0].tabCount, 2, 'a folder counts the tabs in the folders inside it');
  assert.deepEqual(flattenFolders(tree).map(({ folder, depth }) => [folder.id, depth]), [['a', 0], ['c', 1], ['b', 0]]);
  assert.deepEqual(treeCollections(tree).map((c) => c.id), ['inC', 'inA', 'top2', 'top1'], 'every collection, in sidebar order');
});

test('in the tree, starred collections come first at each level, and folders with the same name oldest first', () => {
  const folders = [{ ...folder('new', null, 'Same'), createdAt: 2 }, folder('old', null, 'Same')];
  const collections = [
    inFolder('plain', null, { createdAt: 2 }),
    inFolder('star', null, { starred: true }),
    inFolder('inPlain', 'old', { createdAt: 2 }),
    inFolder('inStar', 'old', { starred: true }),
  ];
  const tree = buildTree(folders, collections);
  assert.deepEqual(tree.folders.map((n) => n.folder.id), ['old', 'new']);
  assert.deepEqual(treeCollections(tree).map((c) => c.id), ['inStar', 'inPlain', 'star', 'plain']);
});

test('a collection or folder whose parent is gone shows at the top level', () => {
  const tree = buildTree([folder('a', 'gone')], [inFolder('x', 'deleted')]);
  assert.deepEqual(shape(tree), [['a', []], 'x']);
});

test('folders that two devices moved into each other show at the top level, and nothing is lost', () => {
  // a and b form a loop; c sits inside a and stays there.
  const folders = [folder('a', 'b'), folder('b', 'a'), folder('c', 'a'), folder('self', 'self')];
  assert.deepEqual(shape(buildTree(folders, [inFolder('x', 'c')])), [['a', [['c', ['x']]]], ['b', []], ['self', []]]);
  assert.deepEqual(folderPath(folders, 'c'), ['a']);
});

test('moving a collection sets its folder and touches nothing when it stays put', () => {
  const c = inFolder('x', undefined);
  assert.equal(moveCollection(c, null, 9), c, 'no folder and the top level are the same place');
  assert.deepEqual(moveCollection(c, 'f', 9), { ...c, folderId: 'f', updatedAt: 9 });
  assert.equal(moveCollection(moveCollection(c, 'f', 9), 'f', 10).updatedAt, 9);
  assert.equal(moveCollection(moveCollection(c, 'f', 9), '', 10).folderId, null);
});

test('a folder can move anywhere except into itself or a folder inside it', () => {
  const folders = [folder('a'), folder('b', 'a'), folder('c', 'b'), folder('d')];
  assert.deepEqual(moveFolder(folders, 'a', 'd', 9), { ...folders[0], parentId: 'd', updatedAt: 9 });
  assert.equal(moveFolder(folders, 'a', 'a', 9), folders[0]);
  assert.equal(moveFolder(folders, 'a', 'c', 9), folders[0], 'c is inside a');
  assert.equal(moveFolder(folders, 'b', 'a', 9), folders[1], 'already there');
  assert.deepEqual(moveFolder(folders, 'c', null, 9), { ...folders[2], parentId: null, updatedAt: 9 });
  assert.deepEqual(folderPath(folders, 'c'), ['a', 'b']);
});

test('deleting a folder moves what was in it up to its parent', () => {
  const folders = [folder('a'), folder('b', 'a'), folder('c', 'b'), folder('d')];
  const collections = [inFolder('x', 'b'), inFolder('y', 'a'), inFolder('z', 'd')];
  const { changed, changedFolders, deletedFolders } = deleteFolder(folders, collections, 'b', 9);
  assert.deepEqual(deletedFolders, ['b']);
  assert.deepEqual(changed.map((c) => [c.id, c.folderId, c.updatedAt]), [['x', 'a', 9]]);
  assert.deepEqual(changedFolders.map((f) => [f.id, f.parentId, f.updatedAt]), [['c', 'a', 9]]);
  const top = deleteFolder(folders, collections, 'a', 9);
  assert.deepEqual([top.changed[0].folderId, top.changedFolders[0].parentId], [null, null]);
});

test('search matches when every word of the query is in the title, URL, collection or folder name, ignoring case', () => {
  const extensions = { ...newCollection([{ url: 'https://docs.test/omnibox', title: 'Address Bar API' }], { name: 'Extensions', id: ids }), folderId: 'b' };
  const matches = (query) => searchCollections([extensions], [folder('b', null, 'Browser')], query).length === 1;
  assert.ok(matches(''), 'an empty query matches everything');
  assert.ok(matches('   '), 'a whitespace query matches everything');
  assert.ok(matches('  bar  '));
  assert.ok(matches('OMNIBOX address'), 'words can match in the URL and the title');
  assert.ok(!matches('address tabs'), 'every word has to match');
  assert.ok(!matches('bar api zzz'));
  assert.ok(matches('extensions omnibox'));
  assert.ok(matches('browser bar'));
  assert.ok(!matches('browserextensions'), 'words do not bridge across fields');
  assert.ok(!matches('apihttps'), 'nor across the title and the URL');
});

test('searchCollections matches collection names, ancestor folder names and combined words', () => {
  const folders = [
    folder('travel', null, 'Travel'),
    folder('summer', 'travel', 'Summer Holiday'),
    folder('work', null, 'Work'),
    folder('loopA', 'loopB', 'LoopA'),
    folder('loopB', 'loopA', 'LoopB'),
  ];
  const holiday = {
    ...newCollection(
      [
        { url: 'https://air.test/', title: 'Cheap Flights' },
        { url: 'https://stay.test/', title: 'Seaside Hotel' },
      ],
      { name: 'Lisbon', now: 3, id: ids },
    ),
    folderId: 'summer',
  };
  const invoices = {
    ...newCollection([{ url: 'https://pay.test/', title: 'Q1 Invoices' }], { name: 'Finance', now: 2, id: ids }),
    folderId: 'work',
  };
  const orphan = {
    ...newCollection([{ url: 'https://orphan.test/', title: 'Loose Note' }], { name: '', now: 1, id: ids }),
    folderId: 'missing-folder',
  };
  const looped = {
    ...newCollection([{ url: 'https://loop.test/', title: 'Cycle' }], { name: '', now: 0, id: ids }),
    folderId: 'loopA',
  };
  const all = [holiday, invoices, orphan, looped];
  const found = (query) => searchCollections(all, folders, query).map(({ collection, tabs }) => [collection.id, tabs.map((t) => t.title)]);

  assert.deepEqual(found(''), [
    [holiday.id, ['Cheap Flights', 'Seaside Hotel']],
    [invoices.id, ['Q1 Invoices']],
    [orphan.id, ['Loose Note']],
    [looped.id, ['Cycle']],
  ]);
  assert.deepEqual(found('lisbon'), [[holiday.id, ['Cheap Flights', 'Seaside Hotel']]], 'matching a collection name returns all its tabs');
  assert.deepEqual(found('travel'), [[holiday.id, ['Cheap Flights', 'Seaside Hotel']]], 'matching a grandparent folder returns all tabs below it');
  assert.deepEqual(found('travel holiday'), [[holiday.id, ['Cheap Flights', 'Seaside Hotel']]]);
  assert.deepEqual(found('holiday flights'), [[holiday.id, ['Cheap Flights']]], 'words can span folder name and tab title');
  assert.deepEqual(found('lisbon stay.test'), [[holiday.id, ['Seaside Hotel']]], 'words can span collection name and tab URL');
  assert.deepEqual(found('travel lisbon flights'), [[holiday.id, ['Cheap Flights']]]);
  assert.deepEqual(found('work finance'), [[invoices.id, ['Q1 Invoices']]]);
  assert.deepEqual(found('missing-folder'), [], 'a deleted folder id contributes no name');
  assert.deepEqual(found('loopA'), [[looped.id, ['Cycle']]], 'folders in a loop still match their own name safely');
  assert.deepEqual(found('loopB'), [], 'a broken loop does not inherit the other folder name');
});

test('finding tabs searches the newest collection first, keeps one tab per URL, matches names and folders, and stops at the limit', () => {
  const older = { ...newCollection([tab('https://a.test/1'), tab('https://a.test/2')], { name: 'Archive', now: 1, id: ids }) };
  const newer = { ...newCollection([tab('https://a.test/2'), tab('https://b.test/')], { name: 'Reading', now: 2, id: ids }), folderId: 'f2' };
  const folders = [folder('f1', null, 'Personal'), folder('f2', 'f1', 'Holiday')];
  const found = findTabs([older, newer], 'test');
  assert.deepEqual(found.map(({ tab }) => tab.url), ['https://a.test/2', 'https://b.test/', 'https://a.test/1']);
  assert.equal(found[0].collection, newer, 'a duplicate URL comes from the newest collection');
  assert.deepEqual(findTabs([older, newer], 'a.test').map(({ tab }) => tab.url), ['https://a.test/2', 'https://a.test/1']);
  assert.equal(findTabs([older, newer], 'test', 2).length, 2);
  assert.deepEqual(findTabs([older, newer], 'nothing'), []);
  assert.deepEqual(findTabs([older, newer], 'archive').map(({ tab }) => tab.url), ['https://a.test/1', 'https://a.test/2']);
  assert.deepEqual(findTabs([older, newer], 'personal b.test', Infinity, folders).map(({ tab }) => tab.url), ['https://b.test/']);
  assert.deepEqual(findTabs([older, newer], 'holiday', 1, folders).map(({ tab }) => tab.url), ['https://a.test/2']);
});

test('finding a tab by URL takes exact matches only, from the newest collection', () => {
  const older = newCollection([tab('https://a.test/')], { now: 1, id: ids });
  const newer = newCollection([tab('https://a.test/')], { now: 2, id: ids });
  assert.equal(findTabByUrl([older, newer], 'https://a.test/').collection, newer);
  assert.equal(findTabByUrl([older, newer], 'https://a.test'), undefined);
});

test('address bar suggestions are XML for Chromium and plain text for Firefox', () => {
  const saved = { url: 'https://a.test/?x=1&y=2', title: 'Tom & Jerry <3' };
  assert.equal(
    omniboxDescription(saved, { markup: true }),
    'Tom &amp; Jerry &lt;3 <dim>-</dim> <url>https://a.test/?x=1&amp;y=2</url>',
  );
  assert.equal(omniboxDescription(saved, { markup: false }), 'Tom & Jerry <3 - https://a.test/?x=1&y=2');
  assert.equal(omniboxDescription({ url: 'https://a.test/', title: '' }, { markup: false }), 'https://a.test/ - https://a.test/');
});

test('collections are listed newest first until one is moved', () => {
  assert.deepEqual(names(four()), ['D', 'C', 'B', 'A']);
});

test('moving a collection changes only that collection, and new collections still come first', () => {
  let all = four();
  const id = (name) => all.find((c) => c.name === name).id;
  const move = (name, before) => {
    const result = reorderCollection(all, id(name), before && id(before), 50);
    all = apply(all, result);
    return result.changed;
  };
  assert.deepEqual(move('A', 'C').map((c) => c.name), ['A'], 'one collection changes');
  assert.equal(all.find((c) => c.name === 'A').updatedAt, 50, 'a move counts as a change, for sync');
  assert.deepEqual(names(all), ['D', 'A', 'C', 'B']);
  move('B', 'D');
  assert.deepEqual(names(all), ['B', 'D', 'A', 'C']);
  move('B', null);
  assert.deepEqual(names(all), ['D', 'A', 'C', 'B']);
  assert.deepEqual(move('A', 'C'), [], 'moving to where it already is changes nothing');
  assert.deepEqual(move('A', 'A'), []);
  const newest = newCollection([tab('https://e.test/')], { now: 99, id: ids });
  assert.equal(names([...all, { ...newest, name: 'E' }])[0], 'E');
});

test('a collection at position 0 sorts by that position, not by its age', () => {
  const moved = stored('moved', [], { createdAt: 100, position: 0 });
  assert.deepEqual(sortCollections([moved, stored('unmoved', [], { createdAt: 50 })]).map((c) => c.id), ['unmoved', 'moved']);
});

test('collections at the same position are listed by id, whatever order they come in', () => {
  const [a, b] = ranked({ a: 0, b: 0 });
  assert.deepEqual(sortCollections([b, a]).map((c) => c.id), ['a', 'b']);
  assert.deepEqual(sortCollections([a, b]).map((c) => c.id), ['a', 'b']);
});

test('a collection moves to the start or the end, ahead of a neighbour whose id sorts first', () => {
  const all = ranked({ a: 0, z: 1 });
  const first = reorderCollection(all, 'z', 'a', 5).changed;
  assert.equal(first.length, 1);
  assert.deepEqual(names(apply(all, { changed: first })), ['z', 'a']);
  const last = reorderCollection(all, 'a', null, 5).changed;
  assert.equal(last.length, 1);
  assert.deepEqual(names(apply(all, { changed: last })), ['z', 'a']);
});

test('moving a collection that is gone, or before one that is gone, changes nothing', () => {
  const all = ranked({ a: 0, b: 1 });
  assert.deepEqual(reorderCollection(all, 'gone', 'a'), { changed: [] });
  assert.deepEqual(reorderCollection(all, 'a', 'gone'), { changed: [] });
});

test('a move into a gap too small to split numbers every collection again, in order', () => {
  // Halfway between neighbours one float apart rounds onto one of them: the lower, then the upper.
  for (const [low, high] of [
    [1, 1 + Number.EPSILON],
    [1 - Number.EPSILON / 2, 1],
  ]) {
    const { changed } = reorderCollection(ranked({ a: low, b: high, c: 5 }), 'c', 'b', 9);
    assert.deepEqual(changed.map((c) => [c.id, c.position, c.updatedAt]), [['a', 0, 9], ['c', 1, 9], ['b', 2, 9]]);
  }
});

test('a tab moves within its collection, before another tab or to the end', () => {
  const c = newCollection(['a', 'b', 'c'].map((x) => tab(`https://${x}.test/`)), { now: 1, id: ids });
  const [a, b, x] = c.tabs;
  const order = (result) => result.changed[0].tabs.map((t) => t.id);
  assert.deepEqual(order(moveTab([c], c.id, x.id, c.id, a.id, 5)), [x.id, a.id, b.id]);
  assert.deepEqual(order(moveTab([c], c.id, a.id, c.id, null, 5)), [b.id, x.id, a.id]);
  assert.equal(moveTab([c], c.id, a.id, c.id, null, 5).changed[0].updatedAt, 5);
  assert.deepEqual(moveTab([c], c.id, a.id, c.id, b.id, 5), { changed: [], deleted: [] }, 'already there');
  assert.deepEqual(moveTab([c], c.id, a.id, c.id, a.id, 5), { changed: [], deleted: [] });
});

test('a tab moves to another collection, and a collection the move empties is deleted', () => {
  const one = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 1, id: ids });
  const two = newCollection([tab('https://c.test/')], { now: 2, id: ids });
  const [a, b] = one.tabs;
  let result = moveTab([one, two], one.id, a.id, two.id, two.tabs[0].id, 5);
  assert.deepEqual(result.deleted, []);
  assert.deepEqual(result.changed.map((c) => [c.id, c.tabs.map((t) => t.url)]), [
    [two.id, ['https://a.test/', 'https://c.test/']],
    [one.id, ['https://b.test/']],
  ]);
  assert.equal(result.changed[0].tabs[0], a, 'the tab keeps its id');
  result = moveTab([apply([one, two], result)[0], result.changed[0]], one.id, b.id, two.id, null, 6);
  assert.deepEqual(result.deleted, [one.id]);
  assert.deepEqual(result.changed[0].tabs.map((t) => t.url), ['https://a.test/', 'https://c.test/', 'https://b.test/']);
  assert.deepEqual(moveTab([one], one.id, 'gone', one.id, null), { changed: [], deleted: [] }, 'a tab that is gone moves nothing');
  assert.deepEqual(moveTab([two], one.id, a.id, two.id, null), { changed: [], deleted: [] }, 'nor does a tab whose collection is gone');
});

test('an open tab added to a collection becomes a new saved tab with url and title only', () => {
  const c = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 1, id: ids });
  const open = { id: 42, url: 'https://new.test/', title: 'New', pinned: false, index: 3 };
  const after = addTabs(c, [open], c.tabs[1].id, { now: 7, id: () => 'saved' });
  assert.deepEqual(after.tabs.map((t) => t.url), ['https://a.test/', 'https://new.test/', 'https://b.test/']);
  assert.deepEqual(after.tabs[1], { id: 'saved', url: 'https://new.test/', title: 'New' });
  assert.equal(after.updatedAt, 7);
  assert.equal(addTabs(c, [open], null, { id: ids }).tabs.at(-1).url, 'https://new.test/');
});

test('locking and starring set the field and bump updatedAt, and setting it again changes nothing', () => {
  const collection = newCollection([tab('https://a.test/')], { now: 1, id: ids });
  const locked = setLocked(collection, true, 5);
  assert.equal(locked.locked, true);
  assert.equal(locked.updatedAt, 5);
  assert.equal(setLocked(locked, true, 9), locked);
  assert.equal(setLocked(collection, false, 9), collection, 'a collection with no field is unlocked');
  assert.equal(setLocked(locked, false, 7).locked, false);
  const starred = setStarred(collection, true, 6);
  assert.deepEqual([starred.starred, starred.updatedAt], [true, 6]);
  assert.equal(setStarred(starred, true, 9), starred);
  assert.equal(setStarred(starred, false, 8).starred, false);
  assert.equal(collection.locked, undefined, 'collections are not mutated');
});

test('a locked collection can\'t be renamed, deleted or have tabs added, moved or removed until it is unlocked', () => {
  const collection = newCollection([tab('https://a.test/'), tab('https://a.test/')], { now: 1, id: ids });
  const locked = setLocked(collection, true, 2);
  assert.equal(addTabs(locked, [tab('https://b.test/')], null, { now: 3, id: ids }), locked);
  assert.equal(removeTab(locked, locked.tabs[0].id, 3), locked, 'restoring or deleting a tab keeps it');
  assert.equal(renameCollection(locked, 'Reading', 3), locked);
  assert.equal(dedupeCollection(locked, 3), locked);
  assert.equal(deleteCollection(locked), locked);
  assert.deepEqual(deleteTabs([locked], new Set([tabKey(locked.id, locked.tabs[0].id)]), 3), { changed: [], deleted: [] });
  const other = newCollection([tab('https://b.test/')], { now: 2, id: ids });
  assert.deepEqual(moveTabs([locked, other], new Set([tabKey(locked.id, locked.tabs[0].id)]), other.id, { now: 3 }), { changed: [], deleted: [] });
  assert.deepEqual(moveTabs([locked, other], new Set([tabKey(other.id, other.tabs[0].id)]), locked.id, { now: 3 }), { changed: [], deleted: [] });
  assert.deepEqual(moveTab([locked, other], locked.id, locked.tabs[0].id, other.id, null, 3), { changed: [], deleted: [] });
  assert.deepEqual(moveTab([locked, other], other.id, other.tabs[0].id, locked.id, null, 3), { changed: [], deleted: [] });
  const unlocked = setLocked(locked, false, 4);
  assert.equal(removeTab(unlocked, unlocked.tabs[0].id, 5).tabs.length, 1);
  assert.equal(renameCollection(unlocked, 'Reading', 5).name, 'Reading');
  assert.equal(deleteCollection(unlocked), null);
});

test('removing duplicates in all collections never changes a locked one, and its copy wins', () => {
  const older = newCollection([tab('https://a.test/'), tab('https://b.test/')], { now: 10, id: ids });
  const locked = setLocked(newCollection([tab('https://a.test/'), tab('https://a.test/')], { now: 20, id: ids }), true, 20);
  const { changed, deleted } = dedupeAll([older, locked], 99);
  assert.deepEqual(deleted, []);
  assert.deepEqual(changed.map((c) => [c.id, c.tabs.map((t) => t.url)]), [[older.id, ['https://b.test/']]]);
});

test('starred collections come first in the sidebar, each group keeping its order', () => {
  const [a, b, c, d] = [1, 2, 3, 4].map((now) => newCollection([tab('https://a.test/')], { now, id: ids }));
  const order = starredFirst([a, setStarred(b, true), c, setStarred(d, true)]).map((x) => x.createdAt);
  assert.deepEqual(order, [2, 4, 1, 3]);
});

test('shouldRestoreInNewWindow respects the default restore target and whether TabStore is alone', () => {
  assert.equal(shouldRestoreInNewWindow('current', [tab(PAGE), tab('https://a.test/')], PAGE), false);
  assert.equal(shouldRestoreInNewWindow(undefined, [tab(PAGE), tab('https://a.test/')], PAGE), false);
  assert.equal(shouldRestoreInNewWindow('new-window', [tab(PAGE)], PAGE), true);
  assert.equal(shouldRestoreInNewWindow('new-window-unless-only', [tab(PAGE)], PAGE), false);
  assert.equal(shouldRestoreInNewWindow('new-window-unless-only', [tab(`${PAGE}#col-1`)], PAGE), false);
  assert.equal(shouldRestoreInNewWindow('new-window-unless-only', [tab(PAGE), tab('https://a.test/')], PAGE), true);
  assert.equal(shouldRestoreInNewWindow('new-window-unless-only', [tab(PAGE), tab(PAGE)], PAGE), true);
  assert.equal(shouldRestoreInNewWindow('new-window-unless-only', [tab('https://a.test/')], PAGE), true);
  assert.equal(shouldRestoreInNewWindow('new-window-unless-only', [], PAGE), true);
});

test('singleTabDisposition picks foreground only when focusClickedTab is enabled', () => {
  assert.equal(singleTabDisposition(), 'newBackgroundTab');
  assert.equal(singleTabDisposition({ focusClickedTab: false }), 'newBackgroundTab');
  assert.equal(singleTabDisposition({ focusClickedTab: true }), 'newForegroundTab');
});

test('tabCreateOptions sets discarded and title only for background tabs on Firefox', () => {
  const saved = { url: 'https://a.test/', title: 'Example' };
  assert.deepEqual(tabCreateOptions(saved, 7), { windowId: 7, url: 'https://a.test/', active: false });
  assert.deepEqual(
    tabCreateOptions(saved, 7, { active: false, discard: true, isFirefox: true }),
    { windowId: 7, url: 'https://a.test/', active: false, discarded: true, title: 'Example' },
  );
  assert.deepEqual(
    tabCreateOptions({ url: 'https://a.test/', title: '' }, 7, { active: false, discard: true, isFirefox: true }),
    { windowId: 7, url: 'https://a.test/', active: false, discarded: true },
  );
  assert.deepEqual(
    tabCreateOptions(saved, 7, { active: true, discard: true, isFirefox: true }),
    { windowId: 7, url: 'https://a.test/', active: true },
  );
  assert.deepEqual(
    tabCreateOptions(saved, 7, { active: false, discard: true, isFirefox: false }),
    { windowId: 7, url: 'https://a.test/', active: false },
  );
  assert.deepEqual(tabCreateOptions(saved, undefined), { url: 'https://a.test/', active: false });
});

test('the popup starts with every saveable tab checked, or only the highlighted ones when several tabs are highlighted', () => {
  const open = (...highlighted) => ['https://a.test/', 'https://excluded.test/', 'about:blank', PAGE, 'https://c.test/'].map((url, id) => tab(url, { id, highlighted: highlighted.includes(id) }));
  const checked = (tabs) => [...defaultPopupSelection(tabs, tabsToSave(tabs, EXTENSION, ['excluded.test']))];
  assert.deepEqual(checked(open(0)), [0, 4]);
  assert.deepEqual(checked(open(1)), [0, 4], 'one highlighted tab is only the active one');
  assert.deepEqual(checked(open(0, 4)), [0, 4]);
  for (const unsaveable of [1, 2, 3]) assert.deepEqual(checked(open(0, unsaveable)), [0], 'a highlighted tab that can\'t be saved still counts');
  assert.deepEqual(checked(open(1, 2)), [], 'nothing the user highlighted can be saved');
  assert.deepEqual(checked([]), []);
});

test('unlockedCollections excludes locked collections and sorts starred first, then by position', () => {
  const oldest = newCollection([tab('https://a.test/')], { now: 1, id: ids });
  const starred = setStarred(newCollection([tab('https://b.test/')], { now: 2, id: ids }), true, 2);
  const locked = setLocked(newCollection([tab('https://c.test/')], { now: 3, id: ids }), true, 3);
  const newest = newCollection([tab('https://d.test/')], { now: 4, id: ids });
  assert.deepEqual(
    unlockedCollections([oldest, locked, newest, starred]).map((c) => c.id),
    [starred.id, newest.id, oldest.id],
  );
});
