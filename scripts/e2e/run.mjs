import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadSpecs, selectSpecs, specFailure, specTimeoutMs, parseShard, shardSpecs } from './specs.mjs';
import { createHarness } from './harness.mjs';
import { writeReleaseReport } from '../lib/release-gate.mjs';

const dist = process.env.DIST || 'dist';
const tier = process.env.TIER || 'fast';
// 默认 2 路并发：box 和 GitHub ubuntu runner 都只有 2–4 核，4 路时动画/镜头类等待容易被饿死。
const concurrency = Number(process.env.CONC || 2);
const shard = parseShard(process.env.E2E_SHARD);
const filters = process.argv.slice(2);
if (!existsSync(resolve(dist, 'index.html')) || !existsSync(resolve(dist, '_data/current.json'))) {
  console.error(`缺少 ${dist} 的云端构建或示例数据；请先运行 npm run build:cloud。`);
  process.exit(1);
}
if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('CONC 必须是正整数');
if (tier !== 'fast') throw new Error(`未知 TIER：${tier}`);
const weights = JSON.parse(readFileSync(new URL('./spec-weights.json', import.meta.url), 'utf8'));
const selected = selectSpecs(await loadSpecs(), filters);
if (!selected.length) throw new Error(`没有匹配的 ${tier} spec：${filters.join(', ')}`);
// E2E_REPEAT=N：每个选中的 spec 跑 N 遍（排查偶发用，配合 spec 过滤；CI 手动触发的 specs/repeat 输入走这里）。
const repeat = Number(process.env.E2E_REPEAT || 1);
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 50) throw new Error('E2E_REPEAT 必须是 1–50 的整数');
const specs = shardSpecs(selected, shard, weights).flatMap(spec => Array(repeat).fill(spec));
if (shard) console.log(`e2e 分片 ${shard.index}/${shard.total}：${specs.map(s => s.name).join(', ') || '（空）'}`);
if (!specs.length) { console.log('本分片没有 spec'); process.exit(0); }

const h = await createHarness({ dist });
const results = [];
let next = 0;
const started = Date.now();
const out = resolve(process.env.E2E_OUT || '../review/e2e');
async function worker() {
  for (;;) {
    const spec = specs[next++];
    if (!spec) return;
    const scope = h.forSpec(spec.name);
    const start = Date.now();
    // Multi-page/export suites have an explicit total budget; action timeouts stay unchanged.
    const timeoutMs = specTimeoutMs(spec);
    let outcome, error, screenshot, screenshotError, timedOut = false, uiWait;
    try {
      let timer;
      try {
        outcome = await Promise.race([
          spec.run(scope),
          new Promise((_, reject) => { timer = setTimeout(() => {
            timedOut = true; reject(new Error(`测试超过 ${timeoutMs / 1000} 秒`));
          }, timeoutMs); }),
        ]);
      } finally { clearTimeout(timer); }
      if (scope.errors.length) throw new Error(`浏览器错误：\n${scope.errors.join('\n')}`);
    } catch (err) {
      error = err;
      const page = scope.pages.findLast(item => !item.isClosed());
      if (page) {
        if (timedOut) {
          let deadline;
          try {
            uiWait = await Promise.race([
              page.evaluate(() => window.__dlUiWait ?? null).catch(() => 'page unavailable'),
              new Promise(resolve => { deadline = setTimeout(() => resolve('page unresponsive'), 1000); }),
            ]);
          } finally { clearTimeout(deadline); }
          console.error('UI wait at spec timeout', JSON.stringify(uiWait));
        }
        await mkdir(out, { recursive: true });
        screenshot = resolve(out, `fail-${spec.name.replace(/[^a-z0-9_-]/gi, '-')}-${process.pid}-${Date.now()}.png`);
        try { await page.screenshot({ path: screenshot, timeout: 10000 }); }
        catch (shotError) { screenshotError = `截图失败：${shotError.message}`; screenshot = undefined; }
      } else { screenshotError = '失败时没有可截图的页面'; }
    } finally {
      await scope.close();
    }
    const ms = Date.now() - start;
    const failure = error ? { ...specFailure(error), uiWait, screenshot, screenshotError } : {};
    // A spec assertion can throw before the harness's browser-error check above.
    if (error?.name === 'AssertionError' && scope.errors.length) {
      failure.browserErrors = scope.errors;
      console.error(`浏览器错误：\n${scope.errors.join('\n')}`);
    }
    results.push({ name: spec.name, ok: !error, ms, assertions: outcome?.assertions, ...failure });
    console.log(`${error ? 'FAIL' : 'PASS'} ${spec.name} (${ms}ms)`);
    if (error) {
      console.error(`${error.stack || error}\n${screenshotError ?? `截图：${screenshot}`}`);
      if (Array.isArray(failure.assertions)) {
        for (const item of failure.assertions) if (item?.status === 'fail' && item.error !== failure.error) console.error(item.error);
      }
    }
  }
}
try { await Promise.all(Array.from({ length: Math.min(concurrency, specs.length) }, worker)); }
finally { await h.close(); }
console.log(`e2e ${tier}: ${results.filter(row => row.ok).length}/${results.length} PASS (${Date.now() - started}ms)`);
const { requiredGreen, summary } = await writeReleaseReport(results, process.env);
if (summary) console.log(summary);
if (!requiredGreen) process.exitCode = 1;
