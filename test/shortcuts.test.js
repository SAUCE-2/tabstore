import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS, isEditableTarget, resolveCommand, shortcutSettingsHint, shouldFocusSearch } from '../src/lib/shortcuts.js';

test('resolveCommand maps every declared command and rejects unknown or prototype keys', () => {
  assert.deepEqual(resolveCommand('open'), { action: 'open' });
  assert.deepEqual(resolveCommand('save-window'), { action: 'saveWindow' });
  assert.deepEqual(resolveCommand('save-all'), { action: 'saveAllWindows' });
  assert.deepEqual(resolveCommand('save-group'), { action: 'saveTabs', scope: 'group' });
  assert.deepEqual(resolveCommand('save-selected'), { action: 'saveTabs', scope: 'selected' });
  assert.deepEqual(resolveCommand('save-this'), { action: 'saveTabs', scope: 'this' });
  assert.deepEqual(resolveCommand('save-others'), { action: 'saveTabs', scope: 'others' });
  assert.deepEqual(resolveCommand('save-left'), { action: 'saveTabs', scope: 'left' });
  assert.deepEqual(resolveCommand('save-right'), { action: 'saveTabs', scope: 'right' });
  assert.equal(Object.keys(COMMANDS).length, 9);
  assert.equal(resolveCommand('unknown'), null);
  assert.equal(resolveCommand('toString'), null);
});

test('isEditableTarget recognises inputs, textareas, selects and contenteditable elements', () => {
  assert.equal(isEditableTarget(null), false);
  assert.equal(isEditableTarget({ tagName: 'BODY' }), false);
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
  assert.equal(isEditableTarget({ tagName: 'LI' }), false);
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true);
  assert.equal(isEditableTarget({ tagName: 'SELECT' }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? '' : null) }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? 'true' : null) }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? 'plaintext-only' : null) }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'contenteditable' ? 'false' : null) }), false);
});

test('shouldFocusSearch accepts "/" outside editable controls, including with Shift', () => {
  const nonEditable = { tagName: 'BODY' };
  assert.equal(shouldFocusSearch({ key: '/', target: nonEditable }), true);
  assert.equal(shouldFocusSearch({ key: '/', shiftKey: true, target: nonEditable }), true);
  assert.equal(shouldFocusSearch({ key: 'a', target: nonEditable }), false);
  assert.equal(shouldFocusSearch({ key: '/', ctrlKey: true, target: nonEditable }), false);
  assert.equal(shouldFocusSearch({ key: '/', metaKey: true, target: nonEditable }), false);
  assert.equal(shouldFocusSearch({ key: '/', altKey: true, target: nonEditable }), false);
  assert.equal(shouldFocusSearch({ key: '/', isComposing: true, target: nonEditable }), false);
  assert.equal(shouldFocusSearch({ key: '/', defaultPrevented: true, target: nonEditable }), false);
  assert.equal(shouldFocusSearch({ key: '/', target: { tagName: 'INPUT' } }), false);
  assert.equal(shouldFocusSearch({ key: '/', target: { tagName: 'TEXTAREA' } }), false);
  assert.equal(shouldFocusSearch({ key: '/', target: { tagName: 'SELECT' } }), false);
  assert.equal(shouldFocusSearch({ key: '/', target: { tagName: 'DIV', isContentEditable: true } }), false);
});

test('shortcutSettingsHint gives browser-specific instructions', () => {
  assert.match(shortcutSettingsHint(false), /chrome:\/\/extensions\/shortcuts/);
  assert.match(shortcutSettingsHint(true), /about:addons/);
  assert.match(shortcutSettingsHint(true), /Manage Extension Shortcuts/);
});
