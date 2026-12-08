import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mutations } from './e2e/mutation-cases.mjs';
import { loadSpecs, selectSpecs, specTimeoutMs, e2eTimeoutMs, validateMutationCoverage, MAX_E2E_TIMEOUT_MS, parseShard, shardSpecs } from './e2e/specs.mjs';

const specs = await loadSpecs();
validateMutationCoverage(specs, mutations);
const sources = new Map();
for (const mutation of mutations) {
  const patches = [{ file: mutation.file, find: mutation.find }, ...(mutation.also ?? [])];
  for (const patch of patches) {
    if (!sources.has(patch.file)) sources.set(patch.file, await readFile(patch.file, 'utf8'));
    assert.equal(sources.get(patch.file).split(patch.find).length - 1, 1,
      `${mutation.id}: 变异必须匹配唯一的当前产品源码${patch.file !== mutation.file ? `（${patch.file}）` : ''}`);
  }
}
for (const spec of specs) {
  assert.throws(() => validateMutationCoverage(specs, mutations.filter(item => item.spec !== spec.name)),
    error => error.message.includes(`缺失：${spec.name}`), `${spec.name}: 删除全部映射必须失败`);
}
assert.throws(() => validateMutationCoverage(specs, [...mutations, { id: 'unknown', spec: 'removed-spec' }]), /未知：removed-spec/);
assert.throws(() => validateMutationCoverage(specs, [...mutations, mutations[0]]), /变异 id 必须唯一/);
assert.throws(() => validateMutationCoverage([...specs, specs[0]], mutations), /spec 名称必须唯一/);

// 分片：每个 spec 恰好落在一片；权重表跟 spec 列表同步（新增/删除 spec 时更新 scripts/e2e/spec-weights.json）。
const weights = JSON.parse(await readFile('scripts/e2e/spec-weights.json', 'utf8'));
assert.deepEqual(specs.map(spec => spec.name).filter(name => !(name in weights)), [], 'spec-weights.json 缺少新 spec 的耗时');
assert.deepEqual(Object.keys(weights).filter(name => !specs.some(spec => spec.name === name)), [], 'spec-weights.json 里有已删除的 spec');
for (const total of [1, 2, 4, 7]) {
  const shards = Array.from({ length: total }, (_, i) => shardSpecs(specs, { index: i + 1, total }, weights).map(spec => spec.name));
  assert.deepEqual(shards.flat().sort(), specs.map(spec => spec.name).sort(), `${total} 片应不重不漏`);
  const loads = shards.map(names => names.reduce((sum, name) => sum + weights[name], 0));
  assert.ok(Math.max(...loads) - Math.min(...loads) <= Math.max(...Object.values(weights)), `${total} 片负载应接近：${loads}`);
}
assert.equal(parseShard(undefined), null);
assert.deepEqual(parseShard('2/4'), { index: 2, total: 4 });
for (const bad of ['0/4', '5/4', '1/0', '1', 'a/b', '1/2/3']) assert.throws(() => parseShard(bad), /E2E_SHARD/);

assert.equal(specTimeoutMs({ name: 'default' }), 60_000);
for (const timeoutMs of [0, -1, NaN, Infinity, 1.5, '60000', 300_001]) {
  assert.throws(() => specTimeoutMs({ name: 'bad', timeoutMs }), /timeoutMs 必须/);
}
for (const spec of specs) {
  assert.ok(e2eTimeoutMs([spec], 1) > specTimeoutMs(spec), `${spec.name}: 外层不能先于内层超时`);
}
const long = { name: 'long', timeoutMs: 300_000 }, short = { name: 'short' };
assert.ok(e2eTimeoutMs([long], 1) > 120_000, '旧的固定120秒预算不足');
assert.ok(e2eTimeoutMs([long, long], 1) > 600_000, '串行基线须包含两项完整预算');
assert.ok(e2eTimeoutMs([long, short, short], 2) >= 330_000, '长短混排不能只用平均预算');
assert.ok(e2eTimeoutMs(specs, 4) <= MAX_E2E_TIMEOUT_MS);
assert.throws(() => e2eTimeoutMs(Array(20).fill(long), 1), /外层预算.*超过上限/);
for (const concurrency of [0, -1, NaN, Infinity, 1.5]) assert.throws(() => e2eTimeoutMs([long], concurrency), /CONC/);
assert.throws(() => e2eTimeoutMs([], 1), /零条 spec/);
assert.deepEqual(selectSpecs([{ name: 'note' }, { name: 'note-view' }], ['note']).map(spec => spec.name), ['note', 'note-view']);

// Exercise the actual CLI preflight without browser/build dependencies. A filter
// must never hide a newly added unmapped spec or an invalid inner timeout.
const dir = await mkdtemp(join(tmpdir(), 'turing-mutant-plan-'));
const copies = await mkdtemp(join(tmpdir(), 'turing-mutant-plan-copies-'));
try {
  const target = join(dir, 'scripts/e2e');
  await mkdir(join(target, 'specs'), { recursive: true });
  for (const file of ['mutants.mjs', 'mutation-cases.mjs', 'specs.mjs']) {
    await cp(new URL(`./e2e/${file}`, import.meta.url), join(target, file));
  }
  const writeSpec = (name, timeoutMs = '60000') => writeFile(join(target, 'specs', `${name}.mjs`),
    `export const name=${JSON.stringify(name)}, tier='fast', timeoutMs=${timeoutMs}; export async function run() {}`);
  for (const spec of specs) await writeSpec(spec.name);
  const cli = () => spawnSync(process.execPath, [join(target, 'mutants.mjs'), '--check', mutations[0].id],
    { cwd: dir, encoding: 'utf8', timeout: 10_000 });
  assert.equal(cli().status, 0, '完整目录不需要 node_modules 即可检查');
  await writeSpec('new-unmapped-spec');
  const missing = cli();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /缺失：new-unmapped-spec/);
  await rm(join(target, 'specs/new-unmapped-spec.mjs'));
  await writeSpec(specs[0].name, 'Infinity');
  const invalid = cli();
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /timeoutMs 必须/);

  // Observe timers in the real parent CLI; child build/e2e programs are tiny
  // stand-ins, so this catches a fixed-120s call-site regression without sleeps.
  await writeSpec(specs[0].name);
  const mutation = mutations[0];
  await writeSpec(mutation.spec, '300000');
  await mkdir(join(dir, 'node_modules/.bin'), { recursive: true });
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, mutation.file), mutation.find);
  await writeFile(join(dir, 'node_modules/.bin/vite'), '#!/usr/bin/env node\n', { mode: 0o755 });
  await writeFile(join(dir, 'scripts/cloud-export.mjs'), '');
  await writeFile(join(target, 'run.mjs'), `
    import { readFileSync } from 'node:fs';
    const broken = readFileSync(${JSON.stringify(mutation.file)}, 'utf8').includes(${JSON.stringify(mutation.replace)});
    console.log((broken ? 'FAIL' : 'PASS') + ' ${mutation.spec} (1ms)');
    if (broken) console.error(${JSON.stringify(mutation.expected)});
    process.exitCode = broken ? 1 : 0;
  `);
  const timers = join(copies, 'timers.jsonl'), probe = join(dir, 'timer-probe.mjs');
  await writeFile(probe, `
    import { appendFileSync } from 'node:fs';
    const original = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...args) => {
      appendFileSync(${JSON.stringify(timers)}, JSON.stringify(ms) + '\\n');
      return original(fn, ms, ...args);
    };
  `);
  const wired = spawnSync(process.execPath, ['--import', probe, join(target, 'mutants.mjs'), mutation.id], {
    cwd: dir, encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, MUTANT_FILTER: '', MUTANT_CONC: '1', MUTANT_BASE_CONC: '1',
      MUTANT_ROOT: join(copies, 'work'), MUTANT_OUT: join(copies, 'report'), E2E_OUT: join(copies, 'shots') },
  });
  assert.equal(wired.status, 0, wired.stdout + wired.stderr);
  assert.match(wired.stdout, new RegExp(`KILLED ${mutation.id}`));
  const configured = (await readFile(timers, 'utf8')).trim().split('\n').map(Number);
  const expectedTimeout = e2eTimeoutMs([{ name: mutation.spec, timeoutMs: 300000 }], 1);
  assert.deepEqual(configured, [120000, 120000, expectedTimeout, 120000, 120000, expectedTimeout],
    'baseline 与 mutant 的实际 command 都必须使用选中 spec 预算；构建预算保持不变');
} finally {
  await rm(dir, { recursive: true, force: true });
  await rm(copies, { recursive: true, force: true });
}
console.log(`PASS mutant plan: ${specs.length} specs / ${mutations.length} mutations; missing mapping and invalid timeout fail closed`);
