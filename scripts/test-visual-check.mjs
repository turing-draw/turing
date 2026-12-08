// CLI contract tests: stub only browser/preview/layout infrastructure, exercise real file I/O and exit codes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'turing-visual-check-'));
const visual = resolve('scripts/slow/visual.mjs'), slow = resolve('scripts/slow/run-slow.mjs');
const ids = ['desktop-light', 'desktop-dark', 'desktop-nav3', 'ipad-light', 'phone-light', 'phone-dark'];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6N8AAAAASUVORK5CYII=', 'base64');
let count = 0;
try {
  const stub = join(root, 'infrastructure.mjs'), loader = join(root, 'loader.mjs'), fixture = join(root, 'fixture.json');
  writeFileSync(fixture, JSON.stringify({ layouts: {}, sessionId: 'test-visual', updatedAt: 'test' }));
  writeFileSync(stub, `
    import { appendFileSync } from 'node:fs';
    const trace = s => appendFileSync(process.env.VISUAL_TEST_TRACE, s + '\\n');
    const page = () => ({
      route: async () => {}, goto: async () => {}, waitForFunction: async () => {}, waitForTimeout: async () => {},
      keyboard: { press: async () => {} },
      screenshot: async () => { trace('capture'); return Buffer.from(process.env.VISUAL_TEST_EMPTY_CAPTURE === '1' ? '' : ${JSON.stringify(png.toString('base64'))}, 'base64'); },
      evaluate: async () => process.env.VISUAL_TEST_EMPTY_DIFF === '1' ? undefined : { ratio: Number(process.env.VISUAL_TEST_RATIO || '0') },
    });
    export const chromium = { launch: async () => {
      if (process.env.VISUAL_TEST_LAUNCH_FAIL === '1') throw new Error('test launch failed');
      return { newContext: async () => ({ newPage: async () => page(), close: async () => {} }), close: async () => trace('browser closed') };
    }};
    export const startPreview = async () => ({ base: 'http://127.0.0.1:0', kill: () => trace('preview stopped') });
    export const precomputeLayouts = async () => ({});
    export const validateLesson = lesson => lesson;
  `);
  writeFileSync(loader, `
    import { registerHooks } from 'node:module';
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier === 'playwright' || /(?:preview|layout-precompute|lesson)\\.mjs$/.test(specifier))
          return { url: ${JSON.stringify(pathToFileURL(stub).href)}, shortCircuit: true };
        return next(specifier, context);
      },
      load(url, context, next) {
        const result = next(url, context);
        if (url === ${JSON.stringify(pathToFileURL(visual).href)} && process.env.VISUAL_TEST_EMPTY_CASES === '1') {
          const source = String(result.source);
          const empty = source.replace(/const CASES = \\[[\\s\\S]*?\\n\\];/, 'const CASES = [];');
          if (source === empty) throw new Error('could not simulate an empty capture matrix');
          return { ...result, source: empty };
        }
        return result;
      },
    });
  `);
  const run = ({ baseline = ids, env = {}, entry = visual, cwd } = {}) => {
    const dir = join(root, String(++count)), base = join(dir, 'baseline'), out = join(dir, 'out'), trace = join(dir, 'trace');
    mkdirSync(dir);
    if (baseline !== null) {
      mkdirSync(base);
      for (const id of baseline) writeFileSync(join(base, id + '.png'), png);
    }
    const result = spawnSync(process.execPath, ['--import', loader, entry], {
      encoding: 'utf8', timeout: 10000, cwd,
      env: { ...process.env, TURING_CLOUD_SYNC: '0', UPDATE: '0', THRESH: '0.006', FIXTURE: fixture, BASE_DIR: base, OUT: out,
        VISUAL_TEST_TRACE: trace, VISUAL_TEST_RATIO: '0', ...env },
    });
    assert.ifError(result.error);
    return { ...result, text: result.stdout + result.stderr, base, out, trace: existsSync(trace) ? readFileSync(trace, 'utf8') : '' };
  };
  const failed = (r, message) => {
    assert.equal(r.status, 1, r.text);
    assert.match(r.text, message);
    assert.doesNotMatch(r.text, /\bPASS\b/, 'unverified visual checks cannot report PASS');
  };
  const missing = run({ baseline: null });
  failed(missing, /缺少视觉基线/);
  assert.ok(!existsSync(missing.base), 'check mode must not create a baseline directory');
  assert.equal(missing.trace, '', 'missing baselines must fail before capture');
  const partial = run({ baseline: [ids[0]] });
  failed(partial, /缺少视觉基线/);
  assert.deepEqual(readFileSync(join(partial.base, ids[0] + '.png')), png);
  assert.ok(!existsSync(join(partial.base, ids[1] + '.png')), 'check mode must not fill missing baselines');
  // An empty baseline is different from a missing file.
  const emptyBase = join(root, 'empty-baseline');
  mkdirSync(emptyBase);
  for (const id of ids) writeFileSync(join(emptyBase, id + '.png'), '');
  failed(run({ env: { BASE_DIR: emptyBase } }), /视觉基线为空/);
  failed(run({ env: { VISUAL_TEST_EMPTY_CAPTURE: '1' } }), /视觉截图为空/);
  failed(run({ env: { VISUAL_TEST_EMPTY_DIFF: '1' } }), /视觉比较没有有效结果/);
  for (const ratio of ['NaN', 'Infinity', '-0.1', '1.1']) failed(run({ env: { VISUAL_TEST_RATIO: ratio } }), /视觉比较没有有效结果/);
  for (const update of ['0', '1']) failed(run({ env: { UPDATE: update, VISUAL_TEST_EMPTY_CASES: '1' } }), /没有截图用例/);
  for (const threshold of ['NaN', '-1', '1', 'Infinity']) failed(run({ env: { THRESH: threshold } }), /THRESH/);
  const pass = run();
  assert.equal(pass.status, 0, pass.text);
  assert.equal((pass.stdout.match(/^PASS /gm) || []).length, ids.length, pass.text);
  assert.equal(run({ env: { VISUAL_TEST_RATIO: '0.006' } }).status, 0, 'threshold boundary still passes');
  const diff = run({ env: { VISUAL_TEST_RATIO: '0.01' } });
  assert.equal(diff.status, 1, diff.text);
  assert.equal((diff.stdout.match(/^FAIL /gm) || []).length, ids.length, diff.text);
  const update = run({ baseline: null, env: { UPDATE: '1' } });
  assert.equal(update.status, 0, update.text);
  assert.match(update.stdout, /BASELINE.*未执行视觉比较/);
  assert.doesNotMatch(update.stdout, /\bPASS\b/);
  for (const id of ids) assert.deepEqual(readFileSync(join(update.base, id + '.png')), png);
  const recheck = run({ env: { BASE_DIR: update.base } });
  assert.equal(recheck.status, 0, recheck.text);
  assert.equal((recheck.stdout.match(/^PASS /gm) || []).length, ids.length);
  const launchFail = run({ env: { VISUAL_TEST_LAUNCH_FAIL: '1' } });
  failed(launchFail, /test launch failed/);
  assert.match(launchFail.trace, /preview stopped/, 'preview must close even when browser launch fails');
  const slowUpdate = run({ entry: slow, env: { UPDATE: '1' } });
  failed(slowUpdate, /慢档不接受 UPDATE=1/);
  assert.equal(slowUpdate.trace, '', 'slow gate rejects baseline updates before starting work');
  // Run the actual slow caller too; stub its unrelated build/performance work.
  const slowCwd = join(root, 'slow-caller');
  mkdirSync(join(slowCwd, 'node_modules/.bin'), { recursive: true });
  mkdirSync(join(slowCwd, 'scripts/slow'), { recursive: true });
  writeFileSync(join(slowCwd, 'node_modules/.bin/vite'), '#!/usr/bin/env node\nprocess.exit(0);\n', { mode: 0o755 });
  writeFileSync(join(slowCwd, 'scripts/slow/visual.mjs'), readFileSync(visual));
  writeFileSync(join(slowCwd, 'scripts/slow/perf-budget.mjs'), 'process.exit(0);\n');
  const slowMissing = run({ entry: slow, cwd: slowCwd, baseline: null,
    env: { SKIP_MUTANTS: '1', NODE_OPTIONS: `--import=${pathToFileURL(loader).href}` } });
  assert.equal(slowMissing.status, 1, slowMissing.text);
  assert.match(slowMissing.text, /缺少视觉基线/);
  assert.match(slowMissing.stdout, /FAIL 视觉回归/);
  assert.doesNotMatch(slowMissing.stdout, /PASS 视觉回归/);
  assert.ok(!existsSync(slowMissing.base));
  console.log(`PASS visual check CLI: ${count} paths (missing/partial/empty baselines, empty capture/comparison/matrix, pass/fail/update, slow gate)`);
} finally { rmSync(root, { recursive: true, force: true }); }
