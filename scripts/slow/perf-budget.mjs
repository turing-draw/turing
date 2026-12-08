// 性能预算（慢档）：跑 perf-cloud（RUNS 默认 3，取中位数），和 perf-budget.json 比，超了退出 1。
// 用法：DIST=dist node scripts/slow/perf-budget.mjs   （FIXTURE 默认 scripts/fixtures/e2e-lesson.json）
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
const DIST = process.env.DIST || 'dist', RUNS = process.env.RUNS || '3', LABEL = process.env.LABEL || 'budget';
const OUT = process.env.OUT || '../review/perf';
if (!existsSync(`${DIST}/index.html`)) { console.error(`缺 ${DIST}，先 npm run build:cloud`); process.exit(1); }
const r = spawnSync('node', ['scripts/perf-cloud.mjs'], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8',
  env: { ...process.env, DIST, RUNS, LABEL, OUT, FIXTURE: process.env.FIXTURE || 'scripts/fixtures/e2e-lesson.json' } });
if (r.status !== 0) { console.error('perf-cloud 失败'); process.exit(1); }
const { summary: s } = JSON.parse(readFileSync(`${OUT}/perf-${LABEL}.json`, 'utf8'));
const B = JSON.parse(readFileSync(new URL('./perf-budget.json', import.meta.url), 'utf8'));
const rows = [
  ['首屏 ready', s.readyMs, B.readyMs], ['FCP', s.fcpMs, B.fcpMs], ['加载长任务合计', s.loadLongTotalMs, B.loadLongTotalMs],
  ['首屏 JS gz KB', s.jsFirstScreen.gzKB, B.jsFirstScreenGzKB], ['全部 JS gz KB', s.jsAll.gzKB, B.jsAllGzKB],
  ...Object.entries(B.inp).map(([k, v]) => [`INP ${k}`, s.inp[k], v]),
  ['空闲 20s 脚本 ms', s.idle20s.scriptMs, B.idleScriptMs], ['空闲 20s 全量拉取次数', s.idle20s.fullCalls, B.idleFullCalls],
];
let bad = 0;
console.log(`| 指标 | 中位数（${RUNS} 轮） | 预算 | |\n|---|---|---|---|`);
for (const [n, v, b] of rows) { const ok = v != null && v >= 0 && v <= b; if (!ok) bad++; console.log(`| ${n} | ${v} | ≤${b} | ${ok ? '✅' : '❌'} |`); }
if (s.errs.length) { bad++; console.log(`\n页面报错 ${s.errs.length} 条：${s.errs.slice(0, 3).join('；')}`); }
process.exit(bad ? 1 : 0);
