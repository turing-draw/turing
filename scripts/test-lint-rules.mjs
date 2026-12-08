import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, openSync, closeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import stylelint from 'stylelint';
import { checkForcePush, forceMessage } from './check-no-force-push.mjs';
import { uiErrors, uiMessage } from './lint-changed.mjs';
import { waitMessage, timerMessage } from './lint/eslint-rules.mjs';
import { ruleName, message as cssMessage } from './lint/stylelint-rules.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const cases = JSON.parse(readFileSync(new URL('./fixtures/lint/cases.json', import.meta.url), 'utf8'));
if (process.argv.includes('--eslint')) {
  const { ESLint } = await import('eslint');
  const eslint = new ESLint({ cwd: root });
  const check = async (source, filePath, rule, message, bad) => {
    const [result] = await eslint.lintText(source, { filePath });
    assert.ok(!result.messages.some(m => m.fatal), JSON.stringify(result.messages));
    const found = result.messages.filter(m => m.ruleId === rule);
    assert.equal(found.length > 0, bad, source);
    if (bad) assert.ok(found.every(m => m.severity === 2 && m.message === message));
  };
  for (const source of cases.wait) await check(source, 'scripts/e2e/lint-fixture.ts', 'turing/no-fixed-wait', waitMessage, true);
  await check('await page.waitForFunction(() => window.ready);', 'scripts/e2e/lint-fixture.ts', 'turing/no-fixed-wait', waitMessage, false);
  for (const source of cases.timer) await check(source, 'scripts/test-lint-fixture.ts', 'turing/no-refed-long-timer', timerMessage, true);
  for (const source of cases.timerGood) await check(source, 'scripts/test-lint-fixture.ts', 'turing/no-refed-long-timer', timerMessage, false);
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  assert.match(require('typescript').version, /^6\./);
  assert.match((await import('typescript')).default.version, /^6\./);
  console.log('PASS ESLint fixtures; require/import use TS 6');
} else {
  const outputDir = mkdtempSync(join(tmpdir(), 'turing-lint-output-'));
  try {
    const output = join(outputDir, 'eslint.log'), fd = openSync(output, 'w');
    let r;
    try { r = spawnSync(process.execPath, ['--require', join(root, 'scripts/eslint-ts6-hook.cjs'), fileURLToPath(import.meta.url), '--eslint'], { cwd: root, stdio: ['ignore', fd, fd] }); }
    finally { closeSync(fd); }
    const log = readFileSync(output, 'utf8');
    assert.equal(r.status, 0, log); assert.match(log, /PASS ESLint fixtures/); process.stdout.write(log);
  } finally { rmSync(outputDir, { recursive: true, force: true }); }
  const cli = spawnSync('pnpm', ['exec', 'tsc', '--version'], { cwd: root, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr); assert.match(cli.stdout, /Version 7\./);
  for (const [sources, bad] of [[cases.cssBad, true], [cases.cssGood, false]]) for (const code of sources) {
    const result = await stylelint.lint({ code, config: { plugins: ['./scripts/lint/stylelint-rules.mjs'], rules: { [ruleName]: true } }, configBasedir: root });
    const warnings = result.results[0].warnings;
    assert.equal(result.errored, bad, code);
    if (bad) assert.ok(warnings.some(w => w.severity === 'error' && w.text.includes(cssMessage)), code);
  }
  for (const source of cases.uiBad) assert.ok(uiErrors(source, '.tsx').some(e => e.message === uiMessage), source);
  for (const source of cases.uiGood) assert.deepEqual(uiErrors(source, '.tsx'), []);
  for (const [source, ext] of cases.forceBad) assert.ok(checkForcePush(source, ext).some(e => e.message === forceMessage), source);
  for (const [source, ext] of cases.forceGood) assert.deepEqual(checkForcePush(source, ext), [], source);
  // A branch without lint files passes even if Git inherits a hook path elsewhere.
  const dir = mkdtempSync(join(tmpdir(), 'turing-lint-hook-'));
  try {
    assert.equal(spawnSync('git', ['init', '-q', dir]).status, 0);
    assert.equal(spawnSync('sh', [join(root, 'scripts/githooks/pre-commit')], { cwd: dir }).status, 0);
    // Once enabled, dispatch only staged files; no config changes are required.
    for (const file of ['eslint.config.mjs', 'stylelint.config.mjs', 'scripts/githooks/pre-commit']) {
      mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), '');
    }
    writeFileSync(join(dir, 'scripts/lint-changed.mjs'), 'process.exitCode = 23;');
    assert.equal(spawnSync('sh', [join(root, 'scripts/githooks/pre-commit')], { cwd: dir }).status, 23);
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'scripts/run-eslint.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync('lint-args.json', JSON.stringify(process.argv.slice(2)));`);
    writeFileSync(join(dir, 'scripts/changed.mjs'), 'export const valid = 1;');
    writeFileSync(join(dir, 'src/untracked.tsx'), cases.uiBad[0]);
    assert.equal(spawnSync('git', ['add', 'scripts/changed.mjs'], { cwd: dir }).status, 0);
    const runChanged = () => spawnSync(process.execPath, [join(root, 'scripts/lint-changed.mjs')], { cwd: dir, stdio: 'ignore' }).status;
    assert.equal(runChanged(), 0, 'untracked UI is outside this commit');
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'lint-args.json'), 'utf8')), ['--no-warn-ignored', '--', 'scripts/changed.mjs']);
    writeFileSync(join(dir, 'scripts/changed.mjs'), 'export const valid = 2;');
    assert.equal(runChanged(), 1, 'partial staging must not validate a different version');
    assert.equal(spawnSync('git', ['add', 'scripts/changed.mjs', 'src/untracked.tsx'], { cwd: dir }).status, 0);
    assert.equal(runChanged(), 1, 'staged UI uses the same i18n scanner');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  console.log('PASS lint rules: CSS, waits, timers, i18n, force push, worktree hook isolation; compiler remains TS 7');
}
