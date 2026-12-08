// 慢档（合并前 / 夜间）：单独构建一份云端 dist，跑 视觉回归 + 性能预算 + 变异测试。
// 用法：npm run test:slow（SKIP_MUTANTS=1 跳过变异；视觉检查要求已有完整基线）
// 基线单独建立：UPDATE=1 DIST=dist node scripts/slow/visual.mjs，再去掉 UPDATE 运行慢档。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
if (process.env.UPDATE === '1') {
  console.error('FAIL 视觉回归：慢档不接受 UPDATE=1；请单独运行 UPDATE=1 DIST=dist node scripts/slow/visual.mjs 建立基线后再检查');
  process.exit(1);
}
const dist = mkdtempSync(join(tmpdir(), 'turing-slow-dist-'));
const results = [];
const run = (name, cmd, args, env = {}) => {
  const t = Date.now(); const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  results.push({ name, ok: r.status === 0, s: Math.round((Date.now() - t) / 1000) }); return r.status === 0;
};
try {
  if (run('云端构建', 'node_modules/.bin/vite', ['build', '--outDir', dist, '--emptyOutDir'], { VITE_TURING_MODE: 'cloud' })) {
    run('视觉回归', 'node', ['scripts/slow/visual.mjs'], { DIST: dist });
    run('性能预算', 'node', ['scripts/slow/perf-budget.mjs'], { DIST: dist, LABEL: 'slow' });
  }
  if (process.env.SKIP_MUTANTS !== '1') run('变异测试', 'node', ['scripts/e2e/mutants.mjs']);
} finally { rmSync(dist, { recursive: true, force: true }); }
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.s}s)`);
process.exit(results.every(r => r.ok) ? 0 : 1);
