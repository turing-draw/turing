// Node-only checks: no browser, network, real sessions or credentials.
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { validateLesson, diagramLesson, lessonDiagrams } from '../src/lib/lesson.mjs';
import { precomputeLayouts } from '../server/layout-precompute.mjs';
import { computeGroupLayout, layoutKey, LAYOUT_VERSION, hydrateLayouts, cachedLayout, prepareLayout } from '../src/lib/groupLayout.ts';
import { canvasLesson } from '../src/lib/noteRole.ts';

function assertGroupGeometry(lesson, layout, name) {
  const groups = lesson.groups || [], parent = new Map();
  for (const group of groups) for (const child of group.children) parent.set(child, group.id);
  const ancestorOf = (ancestor, id) => {
    for (let current = parent.get(id); current; current = parent.get(current)) if (current === ancestor) return true;
    return false;
  };
  for (const group of groups) {
    const outer = layout.groups[group.id];
    assert.ok(outer, `${name}: 缺少组 ${group.id}`);
    for (const child of group.children) {
      const inner = layout.groups[child] || layout.nodes[child];
      assert.ok(inner && inner.x >= outer.x - 1e-6 && inner.y >= outer.y - 1e-6 &&
        inner.x + inner.width <= outer.x + outer.width + 1e-6 &&
        inner.y + inner.height <= outer.y + outer.height + 1e-6, `${name}: ${child} 越出组 ${group.id}`);
    }
  }
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const a = groups[i].id, b = groups[j].id, x = layout.groups[a], y = layout.groups[b];
    if (ancestorOf(a, b) || ancestorOf(b, a)) continue;
    assert.ok(!(x.x < y.x + y.width - 1e-6 && y.x < x.x + x.width - 1e-6 &&
      x.y < y.y + y.height - 1e-6 && y.y < x.y + x.height - 1e-6), `${name}: 组 ${a} 和 ${b} 重叠`);
  }
}

const sample = validateLesson(JSON.parse(await readFile(new URL('../src/static/turing-self.json', import.meta.url), 'utf8')).lesson);
const legacyFixture = JSON.parse(await readFile(new URL('./fixtures/lesson1-layout.json', import.meta.url), 'utf8'));
const serverLayouts = await precomputeLayouts(sample);
const sampleKey = layoutKey(sample);
assert.notEqual(LAYOUT_VERSION, 'rec-elk-v8-precomputed', '布局行为变更后必须更新版本');
const currentLayout = await computeGroupLayout(sample);
assertGroupGeometry(sample, currentLayout, '样例课');
assert.notDeepEqual(currentLayout, legacyFixture, '纵向布局不再使用旧版几何');
assert.deepEqual(serverLayouts[sampleKey], currentLayout, '后台与前端回退布局逐字段一致');
assert.deepEqual(await computeGroupLayout(sample), currentLayout, '相同输入重复布局应一致');
assert.equal(cachedLayout(sample), null);
assert.equal(hydrateLayouts(sample, serverLayouts), 1);
assert.deepEqual(cachedLayout(sample), currentLayout);

// A different version/content key and an incomplete matching value are both ignored.
const altered = validateLesson({ ...sample, nodes: sample.nodes.map((n, i) => i ? n : { ...n, label: `${n.label} changed` }) });
assert.equal(hydrateLayouts(altered, serverLayouts), 0);
assert.equal(hydrateLayouts(sample, { [sampleKey.replace(/^[^:]+:/, 'rec-elk-v8-precomputed:')]: legacyFixture }), 0);
assert.equal(hydrateLayouts(altered, { [layoutKey(altered)]: { nodes: {}, groups: {}, edges: {}, wrapped: {} } }), 0);
assert.equal(cachedLayout(altered), null);
// 缓存命中不应走 ELK；未命中在 Node 下走同进程实现且结果一致。
await prepareLayout(sample);
assert.deepEqual(cachedLayout(sample), currentLayout);
await prepareLayout(altered);
assert.deepEqual(cachedLayout(altered), await computeGroupLayout(altered));

// The supplied large lesson is optional, so this test remains portable.
const perfPath = '/tmp/perf-session.json';
if (await access(perfPath).then(() => true, () => false)) {
  const input = JSON.parse(await readFile(perfPath, 'utf8'));
  const lesson = validateLesson(input.lesson);
  const result = await precomputeLayouts(lesson);
  for (const { id } of lessonDiagrams(lesson)) {
    const sub = diagramLesson(lesson, id), actual = result[layoutKey(lesson, id)];
    assert.deepEqual(actual, await computeGroupLayout(sub), `${id}: 后台与前端计算一致`);
    assertGroupGeometry(canvasLesson(sub), actual, id);
  }
  console.log(`PASS large lesson: ${lessonDiagrams(lesson).length} diagrams, backend/frontend deepEqual, group boundaries and overlap`);
}
console.log('PASS layout: changed geometry / backend parity / deterministic layout / content and version validation / cache hit / Node path');
