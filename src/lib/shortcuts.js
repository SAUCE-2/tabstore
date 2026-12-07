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

export function isEditableTarget(target) {
  if (!target) return false;
  if (typeof target.tagName === 'string' && EDITABLE_TAGS.has(target.tagName.toUpperCase())) return true;
  if (target.isContentEditable) return true;
  const attr = typeof target.getAttribute === 'function' ? target.getAttribute('contenteditable') : null;
  return attr === '' || attr?.toLowerCase() === 'true' || attr?.toLowerCase() === 'plaintext-only';
}

// Pressing "/" outside an editable control focuses the search box. Shift is allowed because
// some keyboard layouts produce "/" with Shift (for example Shift+7).
export function shouldFocusSearch(event) {
  if (!event || event.key !== '/') return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.defaultPrevented) return false;
  return !isEditableTarget(event.target);
}

export function shortcutSettingsHint(firefox) {
  return firefox
    ? 'Set shortcuts in Add-ons and themes (about:addons) via the gear menu → Manage Extension Shortcuts.'
    : 'Set shortcuts at chrome://extensions/shortcuts.';
}
