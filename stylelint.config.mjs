import standard from 'stylelint-config-standard';
export default {
  extends: ['stylelint-config-standard'],
  plugins: ['./scripts/lint/stylelint-rules.mjs'],
  ignoreFiles: ['node_modules/**', 'dist*/**', 'scripts/fixtures/**'],
  // Keep standard's recommended base, without its extra formatting conventions.
  rules: {
    ...Object.fromEntries(Object.keys(standard.rules).map(rule => [rule, null])),
    // Layered themes/components intentionally revisit selectors; ordering needs DOM context.
    'no-descending-specificity': null,
    'no-duplicate-selectors': null,
    // Existing break-word is retained to avoid changing wrapping in this lint task.
    'declaration-property-value-keyword-no-deprecated': [true, { severity: 'warning' }],
    'turing/no-animation-filter': [true, { severity: 'error' }],
  },
};
