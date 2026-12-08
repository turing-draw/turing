import { readdir } from 'node:fs/promises';

export const DEFAULT_SPEC_TIMEOUT_MS = 60_000;
export const MAX_SPEC_TIMEOUT_MS = 300_000;
export const MAX_E2E_TIMEOUT_MS = 60 * 60_000;

export function specFailure(error) {
  const browserClosed = /Target (?:page, context or browser|page|context|browser) has been closed|Browser (?:has been closed|closed)|browser (?:has disconnected|disconnected)/i;
  return { error: error.stack || String(error), errorName: error.name, errorCode: error.code,
    failureKind: browserClosed.test(String(error.message).split('\n')[0]) && error.name !== 'AssertionError' && error.code !== 'ERR_ASSERTION'
      ? 'browser-closed' : 'test-failure',
    ...(error.assertions !== undefined && { assertions: error.assertions }) };
}

export function specTimeoutMs(spec) {
  const ms = spec.timeoutMs ?? DEFAULT_SPEC_TIMEOUT_MS;
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > MAX_SPEC_TIMEOUT_MS) {
    throw new Error(`${spec.name}: timeoutMs 必须为 1–${MAX_SPEC_TIMEOUT_MS} 的整数`);
  }
  return ms;
}

export async function loadSpecs(directory = new URL('./specs/', import.meta.url)) {
  const files = (await readdir(directory)).filter(file => file.endsWith('.mjs')).sort();
  const specs = [];
  for (const file of files) {
    const module = await import(new URL(file, directory));
    const spec = module.default || module;
    if (!spec.name || spec.tier !== 'fast' || typeof spec.run !== 'function') throw new Error(`无效的 spec：${file}`);
    if (specs.some(item => item.name === spec.name)) throw new Error(`重复的 spec 名称：${spec.name}`);
    specTimeoutMs(spec);
    specs.push(spec);
  }
  return specs;
}

// Match the runner's substring filters, including any overlapping names.
export const selectSpecs = (specs, filters) => specs.filter(spec => !filters.length || filters.some(filter => spec.name.includes(filter)));

export function validateMutationCoverage(specs, mutations) {
  const names = new Set(specs.map(spec => spec.name));
  if (names.size !== specs.length) throw new Error('spec 名称必须唯一');
  const covered = new Set(mutations.map(item => item.spec));
  const missing = [...names].filter(name => !covered.has(name));
  const unknown = [...covered].filter(name => !names.has(name));
  if (missing.length || unknown.length) throw new Error(`每条 spec 必须至少有一条变异；缺失：${missing.join(', ')}；未知：${unknown.join(', ')}`);
  if (new Set(mutations.map(item => item.id)).size !== mutations.length) throw new Error('变异 id 必须唯一');
}

export function e2eTimeoutMs(specs, concurrency) {
  if (!specs.length) throw new Error('不能为零条 spec 计算预算');
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('CONC 必须是正整数');
  // Each worker may use the full inner budget plus screenshot/cleanup time.
  // List scheduling finishes within total/workers + longest; startup/teardown
  // gets a separate 30s. Never clamp below the required budget: reject instead.
  const budgets = specs.map(spec => specTimeoutMs(spec) + 15_000);
  const workers = Math.min(concurrency, specs.length);
  const ms = 30_000 + Math.ceil(budgets.reduce((sum, value) => sum + value, 0) / workers
    + (1 - 1 / workers) * Math.max(...budgets));
  if (ms > MAX_E2E_TIMEOUT_MS) throw new Error(`e2e 外层预算 ${ms}ms 超过上限 ${MAX_E2E_TIMEOUT_MS}ms`);
  return ms;
}

// E2E_SHARD=k/N：按 spec-weights.json 的历史耗时（秒）做最长优先贪心分片，各片耗时尽量接近；
// 没记录的 spec 按 DEFAULT_SPEC_WEIGHT_S 算。片内仍按耗时从长到短排，让 CONC 个 worker 收尾更齐。
export const DEFAULT_SPEC_WEIGHT_S = 10;
export function parseShard(value) {
  if (value == null || value === '') return null;
  const m = /^(\d+)\/(\d+)$/.exec(String(value));
  const index = m && Number(m[1]), total = m && Number(m[2]);
  if (!m || total < 1 || index < 1 || index > total) throw new Error(`E2E_SHARD 必须是 k/N 且 1≤k≤N：${value}`);
  return { index, total };
}
export function shardSpecs(specs, shard, weights = {}) {
  const weight = spec => weights[spec.name] ?? DEFAULT_SPEC_WEIGHT_S;
  const ordered = [...specs].sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name));
  if (!shard) return ordered;
  const bins = Array.from({ length: shard.total }, () => ({ load: 0, specs: [] }));
  for (const spec of ordered) {
    const bin = bins.reduce((best, b) => (b.load < best.load ? b : best));
    bin.specs.push(spec); bin.load += weight(spec);
  }
  return bins[shard.index - 1].specs;
}
