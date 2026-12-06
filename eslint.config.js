import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/'] },
  js.configs.recommended,
  { files: ['src/**/*.js'], languageOptions: { globals: { ...globals.browser, ...globals.webextensions } } },
  { files: ['test/**/*.js', 'scripts/**/*.js', '*.js'], languageOptions: { globals: globals.node } },
  // Browser tests pass callbacks that Puppeteer runs inside the page.
  { files: ['test/browser/**/*.js'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
];
