// ESLint "flat config" (the modern format, ESLint v9+).
// One config at the repo root lints every package; blocks below add rules per area.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';

export default tseslint.config(
  {
    // Never lint generated or third-party output.
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/db/migrations/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      // Unused vars are errors, except ones deliberately prefixed with _.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      // Use `import type` for types: keeps runtime imports honest.
      '@typescript-eslint/consistent-type-imports': 'error',
      // console.* is banned in app code; we use the structured logger (pino).
      'no-console': 'error',
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
    },
  },
  // ---- Web app (browser + React) ----
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      // Rules of Hooks (call order) + correct effect dependencies.
      ...reactHooks.configs['recommended-latest'].rules,
      // Files must export only components, so hot reload keeps component state.
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  // ---- Repo scripts (scripts/*.mjs): command-line tools whose job IS printing a report ----
  {
    files: ['scripts/**/*.mjs'],
    rules: { 'no-console': 'off' },
  },
  // Must be last: turns off rules that conflict with Prettier formatting.
  prettier,
);
