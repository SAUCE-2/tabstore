// Entry point for both browsers: Chromium runs it as a service worker, Firefox as an event page.
// Listeners are registered at the top level so the browser can wake the script for them.
import { openPage, saveAllWindows, saveWindow } from './lib/actions.js';
import { api } from './lib/store.js';

api.action.onClicked.addListener((tab) => saveWindow(tab.windowId));

api.runtime.onInstalled.addListener(async () => {
  // Menu items outlive updates, so clear them before creating them again.
  await api.contextMenus.removeAll();
  api.contextMenus.create({ id: 'open', title: 'Open TabStore', contexts: ['action'] });
  api.contextMenus.create({ id: 'save-all', title: 'Save tabs from all windows', contexts: ['action'] });
});

api.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'open') openPage(tab.windowId);
  if (info.menuItemId === 'save-all') saveAllWindows(tab.windowId);
});
