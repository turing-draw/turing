// 门禁输入、配对与退出码回归；全部使用临时课程，不写仓库基线。
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { listInputs } from './edge-metrics.mjs';
import { checkEdgeMetrics, EdgeMetricsInputError } from './test-edge-metrics.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const defaults = await listInputs([]);
assert.ok(defaults.includes(path.join(root, 'content/sessions/turing-self.json')));
const courseFiles = defaults.filter(file => file.startsWith(path.join(root, 'content/sessions/')));
assert.ok(courseFiles.length > 0, '默认必须包括仓库当前课程');
const current = await checkEdgeMetrics();
assert.equal(current.unmatched, 0, '默认课程的每张有效图都必须有明确基线覆盖');
for (const file of courseFiles) assert.ok(current.coverage.some(row => row.file === file && row.compared), `${file} 必须实际比较`);
assert.deepEqual(current.fails, []);

const dir = await mkdtemp(path.join(tmpdir(), 'turing-edge-gate-'));
const file = name => path.join(dir, name);
const json = (name, value) => writeFile(file(name), JSON.stringify(value));
try {
  await mkdir(file('empty'));
  const baseline = file('baseline.json');
  const sample = { title: 'gate-sample', layout: 'flow', direction: 'TB', nodes: [{ id: 'a', label: 'A', step: 1 }, { id: 'b', label: 'B', step: 1 }], edges: [{ id: 'ab', from: 'a', to: 'b', label: 'to', step: 1 }], steps: [{ id: 1, title: '一步', narration: 'x', focus: ['a'] }] };
  await json('lesson.json', sample);
  const args = [file('lesson.json')];
  await assert.rejects(listInputs([file('empty')]), /没有 JSON/);
  await assert.rejects(listInputs([file('missing.json')]), /ENOENT/);
  await assert.rejects(checkEdgeMetrics({ args: [file('empty')] }), EdgeMetricsInputError);
  await assert.rejects(checkEdgeMetrics({ args, baseFile: file('missing-baseline.json') }), /输入\/基线不可用/);
  await json('baseline.json', { rows: {} });
  await assert.rejects(checkEdgeMetrics({ args, baseFile: baseline }), /基线 rows 为空/);
  await json('baseline.json', { rows: { broken: { bendsMax: 0 } } });
  await assert.rejects(checkEdgeMetrics({ args, baseFile: baseline }), /基线行无效/);
  await writeFile(baseline, '{broken');
  await assert.rejects(checkEdgeMetrics({ args, baseFile: baseline }), EdgeMetricsInputError);

  const update = await checkEdgeMetrics({ args, baseFile: baseline, update: true });
  assert.equal(update.updated, true);
  assert.equal(update.checked, 0, '生成基线不能冒充比较通过');
  const valid = await checkEdgeMetrics({ args, baseFile: baseline });
  assert.equal(valid.checked, 1);
  assert.deepEqual(valid.fails, []);
  const saved = JSON.parse(await readFile(baseline, 'utf8'));
  const hash = Object.keys(saved.rows)[0];
  const row = saved.rows[hash];
  await json('baseline.json', { rows: { differentHash: row } });
  await assert.rejects(checkEdgeMetrics({ args, baseFile: baseline }), /零有效基线比较/);
  await json('baseline.json', { rows: { [hash]: { ...row, areaM: 0 } } });
  const regression = await checkEdgeMetrics({ args, baseFile: baseline });
  assert.equal(regression.checked, 1);
  assert.ok(regression.fails.some(message => /areaM.*比基线/.test(message)), '真实回归与输入缺失分开');

  await json('invalid.json', { nodes: 'invalid' });
  await assert.rejects(checkEdgeMetrics({ args: [file('invalid.json')] }), /课程无效/);
  const noEdges = { nodes: [{ id: 'a', label: 'A', step: 1 }], edges: [], steps: [{ id: 1, title: '一步' }] };
  await json('no-edges.json', noEdges);
  await json('sequence.json', { ...sample, layout: 'sequence' });
  for (const name of ['no-edges.json', 'sequence.json']) {
    const before = await readFile(baseline, 'utf8');
    await assert.rejects(checkEdgeMetrics({ args: [file(name)], baseFile: baseline, update: true }), /没有可测量连线/);
    assert.equal(await readFile(baseline, 'utf8'), before, '空更新不能覆盖基线');
  }
  // 命令行必须返回非零，且不能含 PASS；报告工具也不能对空测量成功。
  for (const script of ['test-edge-metrics.mjs', 'edge-metrics.mjs']) {
    for (const name of ['missing.json', 'empty', 'no-edges.json', 'sequence.json']) {
      const result = spawnSync(process.execPath, [path.join(root, 'scripts', script), file(name)], { encoding: 'utf8', env: { ...process.env, UPDATE: '0' }, timeout: 10000 });
      assert.equal(result.error, undefined);
      assert.ok(result.status !== 0, `${script} ${name} 应失败`);
      assert.doesNotMatch(result.stdout + result.stderr, /PASS/);
    }
  }
  await json('unmatched.json', { ...sample, title: '没有基线的课程内容' });
  const unmatched = spawnSync(process.execPath, [path.join(root, 'scripts/test-edge-metrics.mjs'), file('unmatched.json')], { encoding: 'utf8', env: { ...process.env, UPDATE: '0' }, timeout: 10000 });
  assert.equal(unmatched.status, 2);
  assert.match(unmatched.stderr, /零有效基线比较/);
  assert.doesNotMatch(unmatched.stdout + unmatched.stderr, /PASS/);
  console.log('PASS edge metrics gate: default course coverage / missing and invalid inputs / empty measurement / hash pairing / regression / safe update / CLI failure');
} finally { await rm(dir, { recursive: true, force: true }); }
