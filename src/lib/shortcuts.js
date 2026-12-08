// Pure helpers for browser keyboard commands and page shortcuts: no browser APIs.

// Every command declared in manifest.json and how it maps onto actions.js.
export const COMMANDS = Object.freeze({
  open: Object.freeze({ action: 'open' }),
  'save-window': Object.freeze({ action: 'saveWindow' }),
  'save-group': Object.freeze({ action: 'saveTabs', scope: 'group' }),
  'save-selected': Object.freeze({ action: 'saveTabs', scope: 'selected' }),
  'save-this': Object.freeze({ action: 'saveTabs', scope: 'this' }),
  'save-others': Object.freeze({ action: 'saveTabs', scope: 'others' }),
  'save-left': Object.freeze({ action: 'saveTabs', scope: 'left' }),
  'save-right': Object.freeze({ action: 'saveTabs', scope: 'right' }),
  'save-all': Object.freeze({ action: 'saveAllWindows' }),
});

export function resolveCommand(command) {
  return Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : null;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

// Pressing "/" outside an editable control focuses the search box. Shift is allowed because
// some keyboard layouts produce "/" with Shift (for example Shift+7).
export function shouldFocusSearch({ key, ctrlKey, metaKey, altKey, isComposing, defaultPrevented, target }) {
  if (key !== '/' || ctrlKey || metaKey || altKey || isComposing || defaultPrevented) return false;
  return !EDITABLE_TAGS.has(target.tagName) && !target.isContentEditable;
}

export function shortcutSettingsHint(firefox) {
  return firefox
    ? 'Set shortcuts in Add-ons and themes (about:addons) via the gear menu → Manage Extension Shortcuts.'
    : 'Set shortcuts at chrome://extensions/shortcuts.';
}
