// Pure decisions behind the toolbar popup.

import { collectionLabel, plural } from './format.js';

// The window whose tabs the popup lists, when its address names one (?windowId=); null means the
// current window.
export function windowIdFrom(search) {
  const id = Number(new URLSearchParams(search).get('windowId'));
  return Number.isInteger(id) && id > 0 ? id : null;
}

export const destinationLabel = (collection) => `${collectionLabel(collection)} (${plural(collection.tabs.length, 'tab')})`;

// What the popup asks the background script to save. An empty destination means a new collection.
export const saveChosenMessage = ({ windowId, selected, destination, name, closeTabs }) => ({
  type: 'save-chosen',
  windowId,
  tabIds: [...selected],
  collectionId: destination || null,
  name,
  closeTabs,
});

// `result` is the background script's answer to saveChosenMessage, if any, or { error } when sending
// it failed; '' means it saved.
export const saveError = (result) => (result?.ok ? '' : result?.error || 'Could not save tabs.');
