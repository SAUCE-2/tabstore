import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

// ESLint's core no-unused-vars does not mark JSX tag identifiers as used; this tiny plugin does
// without requiring eslint-plugin-react (which does not yet support ESLint 10).
const jsxUsedVars = {
  rules: {
    'jsx-uses-vars': {
      create(context) {
        return {
          JSXOpeningElement(node) {
            let name = node.name;
            while (name?.type === 'JSXMemberExpression') name = name.object;
            if (name?.type === 'JSXIdentifier' && /^[A-Z_$]/.test(name.name)) {
              context.sourceCode.markVariableAsUsed(name.name, node);
            }
          },
        };
      },
    },
  },
};

export default [
  { ignores: ['dist/'] },
  js.configs.recommended,
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.webextensions },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks, local: jsxUsedVars },
    rules: {
      'local/jsx-uses-vars': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  { files: ['test/**/*.js', 'scripts/**/*.js', '*.js'], languageOptions: { globals: globals.node } },
  // Browser tests pass callbacks that Puppeteer runs inside the page.
  { files: ['test/browser/**/*.js'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
];
