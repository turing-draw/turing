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
    plugins: { turing },
    rules: {
      // Dynamic fixtures/scripts keep relaxed rules; core runtime directories tighten below.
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
  // Environment-scoped globals & layer import boundaries (never inject Node globals on catch-all **/*).
  {
    files: ['*.{js,mjs,cjs,ts}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['shared/*.{js,mjs,ts,mts}'],
    languageOptions: { globals: { ...globals.es2022, TextEncoder: 'readonly', TextDecoder: 'readonly' } },
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['node:*'], message: 'shared/ 核心模块必须保持纯同构，禁止依赖 node:*。' },
          { group: ['../src/*', '../worker/*', '../server/*', '../cli/*', '../scripts/*'], message: 'shared/ 是最底层共享契约，禁止反向依赖上层目录。' },
        ],
      }],
    },
  },
  {
    files: ['shared/node/**/*.{js,mjs,ts,mts}'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['**/scripts/*'], message: 'shared/node/ 禁止反向依赖 scripts/。' },
        ],
      }],
    },
  },
  {
    files: ['src/**/*.{js,mjs,ts,tsx,mts}'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['node:*'], message: '浏览器前端 src/ 禁止依赖 node:*。' },
          { group: ['../worker/*', '../../worker/*', '../server/*', '../../server/*', '../cli/*', '../../cli/*', '../scripts/*', '../../scripts/*'], message: '前端 src/ 禁止直接导入 worker/server/cli/scripts/；共享逻辑请放入 shared/。' },
        ],
      }],
    },
  },
  {
    files: ['worker/**/*.{js,mjs,ts,mts}'],
    languageOptions: { globals: { ...globals.serviceworker } },
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['node:*'], message: 'Cloudflare Worker 禁止依赖 node:*。' },
          { group: ['../server/*', '../cli/*', '../scripts/*', '../src/components/*'], message: 'worker/ 禁止依赖 server/cli/scripts/src/components。' },
        ],
      }],
    },
  },
  {
    files: ['server/**/*.{js,mjs,ts,mts}', 'cli/**/*.{js,mjs,ts,mts}'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['**/scripts/*', '../src/components/*', '../../src/components/*'], message: '运行时 server/ 与 cli/ 禁止反向依赖 scripts/ 或前端组件；共享代码请放入 shared/。' },
        ],
      }],
    },
  },
  // Server Playwright snapshot helper runs browser callbacks inside page.evaluate.
  {
    files: ['server/snapshot.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ['scripts/**/*.{js,mjs,cjs,ts}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  // Core runtime directories enforce no-explicit-any & no-unused-vars.
  {
    files: ['shared/**/*.{js,mjs,ts,mts}', 'src/**/*.{js,mjs,ts,tsx,mts}', 'worker/**/*.{js,mjs,ts,mts}', 'server/**/*.{js,mjs,ts,mts}', 'cli/**/*.{js,mjs,ts,mts}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      }],
    },
  },
  { files: ['scripts/**/*.{js,mjs,cjs,ts}'], rules: { 'turing/no-refed-long-timer': 'error' } },
  // Assigning scrollTop to itself deliberately interrupts native smooth scrolling.
  { files: ['scripts/e2e/specs/deck-reflow.mjs'], rules: { 'no-self-assign': ['error', { props: false }] } },
  // The fallback array preserves RegExp.exec's capture-group index 1.
  { files: ['scripts/user-review/file-issues.mjs'], rules: { 'no-sparse-arrays': 'off' } },
  { files: ['scripts/e2e/**/*.{js,mjs,ts}'], rules: { 'turing/no-fixed-wait': 'error' } },
];
