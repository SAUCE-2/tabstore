// Entry point for both browsers: Chromium runs it as a service worker, Firefox as an event page.
// Listeners are registered at the top level so the browser can wake the script for them.
import { excludeSiteOf, openPage, runCommand, runToolbarAction, saveAllWindows, saveChosenTabs, saveTabs } from './lib/actions.js';
import * as omnibox from './lib/omnibox.js';
import { api, getSettings, onStorageChanged } from './lib/store.js';
import { initBackgroundSync } from './lib/sync.js';

api.action.onClicked.addListener((tab) => runToolbarAction(tab));

async function applyActionPopup() {
  const { toolbarAction } = await getSettings();
  await api.action.setPopup({ popup: toolbarAction === 'popup' ? 'popup.html' : '' });
}

api.runtime.onStartup.addListener(() => {
  applyActionPopup();
});

onStorageChanged((changes) => {
  if (changes.settings) applyActionPopup();
});

api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'save-chosen') return;
  saveChosenTabs(message.windowId, message.tabIds, {
    collectionId: message.collectionId ?? null,
    name: message.name ?? '',
    closeTabs: message.closeTabs ?? true,
  }).then(
    ({ ok, collection }) => sendResponse({ ok, id: collection?.id ?? null }),
    (error) => sendResponse({ ok: false, error: error.message }),
  );
  return true;
});

// A page's right-click menu gets every item (the browser nests them under "TabStore"), wherever
// on the page it opens: 'page' alone leaves it out over links, images and selected text. The
// toolbar button's menu allows only six top-level items, so it gets the ones marked `button`;
// a plain click on the button already saves the window. Browsers that know the 'tab' context
// (Firefox, Chrome 150+) also show it on a tab's right-click menu in the tab strip, where "this
// tab" means the tab clicked; older Chrome rejects that context.
const TAB = api.contextMenus?.ContextType?.TAB;
const MENU_CONTEXTS = ['page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio', ...(TAB ? [TAB] : [])];
const MENU = [
  { id: 'open', title: 'Open TabStore', button: true },
  { type: 'separator' },
  { id: 'save:window', title: 'Save all tabs in this window' },
  { id: 'save:group', title: 'Save all tabs in this tab group', button: true },
  { id: 'save:selected', title: 'Save selected tabs', button: true },
  { type: 'separator' },
  { id: 'save:this', title: 'Save only this tab', button: true },
  { id: 'save:others', title: 'Save all tabs except this one', button: true },
  { id: 'save:left', title: 'Save tabs on the left' },
  { id: 'save:right', title: 'Save tabs on the right' },
  { id: 'save-all', title: 'Save tabs from all windows', button: true },
  { type: 'separator' },
  { id: 'exclude', title: 'Never save tabs from this site', documentUrlPatterns: ['http://*/*', 'https://*/*'] },
];

api.runtime.onInstalled.addListener(async ({ reason }) => {
  await applyActionPopup();
  if (api.contextMenus) {
    // Menu items outlive updates, so clear them before creating them again.
    await api.contextMenus.removeAll();
    MENU.forEach(({ button, ...item }, i) =>
      api.contextMenus.create({ id: item.id ?? `separator-${i}`, ...item, contexts: button ? [...MENU_CONTEXTS, 'action'] : MENU_CONTEXTS }),
    );
  }
  if (reason === 'install') {
    await api.tabs.create({ url: api.runtime.getURL('onboarding.html') });
  }
});

// Not in Firefox for Android, which has no contextMenus API.
if (api.contextMenus) {
  api.contextMenus.onClicked.addListener((info, tab) => {
    const id = info.menuItemId;
    if (id === 'open') openPage(tab.windowId);
    else if (id === 'save-all') saveAllWindows(tab.windowId);
    else if (id === 'exclude') excludeSiteOf(info.pageUrl);
    else if (id.startsWith('save:')) saveTabs(id.slice(5), tab);
  });
}

// Not in Firefox for Android, which has no address bar API.
if (api.omnibox) {
  // In Firefox 162+ this returns a promise; older versions return nothing.
  api.omnibox.setDefaultSuggestion(omnibox.defaultSuggestion);
  api.omnibox.onInputChanged.addListener(async (text, suggest) => suggest(await omnibox.suggestions(text)));
  api.omnibox.onInputEntered.addListener((text, disposition) => omnibox.enter(text, disposition));
}

// Not in Firefox for Android, which has no keyboard shortcut API.
if (api.commands) {
  api.commands.onCommand.addListener((command, tab) => runCommand(command, tab));
}

applyActionPopup();
initBackgroundSync();
