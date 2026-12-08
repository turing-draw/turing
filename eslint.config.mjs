import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import turing from './scripts/lint/eslint-rules.mjs';

export default [
  { ignores: ['node_modules/**', 'dist*/**', 'run/**', 'backups/**', 'logs/**', '.wrangler/**', 'scripts/fixtures/**', 'public/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx,mts,cts}'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { turing },
    rules: {
      // Existing JS/TS deliberately uses dynamic fixture/API shapes; tsc checks types.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      // No style migration: preserve existing regex/fixture spellings and declarations.
      'no-useless-escape': 'off',
      'no-regex-spaces': 'off',
      'prefer-const': 'off',
      // Control-byte rejection is intentional in validators; empty catches are best effort cleanup.
      'no-control-regex': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-useless-assignment': 'warn',
      'preserve-caught-error': 'warn',
    },
  },
  { files: ['scripts/**/*.{js,mjs,cjs,ts}'], rules: { 'turing/no-refed-long-timer': 'error' } },
  // Assigning scrollTop to itself deliberately interrupts native smooth scrolling.
  { files: ['scripts/e2e/specs/deck-reflow.mjs'], rules: { 'no-self-assign': ['error', { props: false }] } },
  // The fallback array preserves RegExp.exec's capture-group index 1.
  { files: ['scripts/user-review/file-issues.mjs'], rules: { 'no-sparse-arrays': 'off' } },
  { files: ['scripts/e2e/**/*.{js,mjs,ts}'], rules: { 'turing/no-fixed-wait': 'error' } },
];
