import assert from 'node:assert/strict';
import { applyOps, validateLesson } from '../src/lib/lesson.mjs';
import { noteRole, canvasLesson } from '../src/lib/noteRole.ts';
import { layout } from '../src/lib/layout.ts';
import { computeGroupLayout, layoutKey, LAYOUT_VERSION } from '../src/lib/groupLayoutCore.ts';
import { cachedLayout, hydrateLayouts } from '../src/lib/groupLayout.ts';
import { relatedStepEdges } from '../src/lib/stepMotion.ts';
import { precomputeLayouts } from '../server/layout-precompute.mjs';

const role = (label, extra = {}) => noteRole(Object.freeze({ kind: 'note', label, ...extra }));
assert.equal(role('图例\n解释'), 'legend');
assert.equal(role('图例\r\n解释'), 'legend');
assert.equal(role('第一节范围\n内容'), 'scope');
assert.equal(role('范围\n内容'), 'scope');
for (const label of [' 图例', '图例说明', '范围说明', '第一节范围 ', '旁注']) assert.equal(role(label), 'note');
assert.equal(role('图例\n内容', { role: 'note' }), 'note', '显式 note 覆盖旧标题推断');
assert.equal(role('其他标题', { role: 'legend' }), 'legend');
assert.equal(role('图例', { role: 'scope' }), 'scope');
assert.equal(noteRole({ label: '图例', role: 'legend' }), 'note', '普通节点不迁移');

const input = {
  title: '说明块测试', direction: 'TB',
  nodes: [
    { id: 'a', label: '入口' }, { id: 'b', label: '出口' },
    { id: 'legend', kind: 'note', label: '图例\n**蓝色**' },
    { id: 'scope', kind: 'note', label: '第一节范围\n起点\n终点' },
    { id: 'side', kind: 'note', label: '模块旁注' },
    { id: 'kept', kind: 'note', role: 'note', label: '图例\n明确留在画布' },
    { id: 'regular', label: '第一节范围' },
  ],
  edges: [
    { id: 'ab', from: 'a', to: 'b' },
    { id: 'to-legend', from: 'a', to: 'legend' },
    { id: 'from-scope', from: 'scope', to: 'b' },
    { id: 'side-b', from: 'side', to: 'b' },
  ],
  groups: [{ id: 'g', label: '分组', children: ['a', 'legend', 'scope', 'side'] }],
  steps: [{ id: 1, title: '第一节', narration: '', focus: ['ab', 'to-legend', 'from-scope'] }],
};
const lesson = validateLesson(input), original = structuredClone(lesson);
const canvas = canvasLesson(lesson);
assert.deepEqual(canvas.nodes.map(n => n.id), ['a', 'b', 'side', 'kept', 'regular']);
assert.deepEqual(canvas.edges.map(e => e.id), ['ab', 'side-b']);
assert.deepEqual(canvas.groups[0].children, ['a', 'side']);
assert.deepEqual(lesson, original, '投影不能修改原课程、分组或边');
assert.equal(canvasLesson(canvas), canvas, '无说明块时直接复用输入');
assert.deepEqual(relatedStepEdges(lesson, lesson.steps[0], null, 'main').map(e => e.id), ['ab'], '演示忽略说明块的边');

const fallback = layout(lesson);
assert.deepEqual(Object.keys(fallback.nodes).sort(), canvas.nodes.map(n => n.id).sort());
assert.deepEqual(Object.keys(fallback.edges).sort(), canvas.edges.map(e => e.id).sort());
const sequence = layout({ ...lesson, layout: 'sequence' });
assert.deepEqual(Object.keys(sequence.nodes).sort(), canvas.nodes.map(n => n.id).sort());
assert.deepEqual(Object.keys(sequence.edges).sort(), canvas.edges.map(e => e.id).sort());

assert.equal(LAYOUT_VERSION, 'rec-elk-v16-readable-code-names-note');
const actual = await computeGroupLayout(lesson);
assert.deepEqual(Object.keys(actual.nodes).sort(), canvas.nodes.map(n => n.id).sort());
assert.deepEqual(Object.keys(actual.edges).sort(), canvas.edges.map(e => e.id).sort());
assert.ok(actual.groups.g && actual.nodes.side, '保留组与模块旁注');
const server = await precomputeLayouts(lesson);
assert.deepEqual(server[layoutKey(lesson)], actual, '后台与前端共享同一份绘图投影');
assert.equal(hydrateLayouts(lesson, server), 1, '新布局能够进入前端缓存');
assert.deepEqual(cachedLayout(lesson), actual);
assert.deepEqual(layout(lesson).nodes, actual.nodes, '绘图使用预计算结果');

const changeRole = structuredClone(lesson);
changeRole.nodes.find(n => n.id === 'legend').role = 'note';
assert.notEqual(layoutKey(changeRole), layoutKey(lesson), '改变节点是否参与布局必须改变缓存键');
assert.equal(hydrateLayouts(changeRole, server), 0, '不可复用角色改变前的预计算');
const rewriteHiddenText = structuredClone(lesson);
rewriteHiddenText.nodes.find(n => n.id === 'legend').label = '图例\n更新正文';
assert.equal(layoutKey(rewriteHiddenText), layoutKey(lesson), '说明正文不影响画布几何');

for (const value of ['legend', 'scope', 'note']) {
  const added = applyOps({ title: 'push', nodes: [], edges: [] }, [{ op: 'add', node: { id: 'n', kind: 'note', role: value, label: '文字' } }]);
  assert.equal(added.nodes[0].role, value);
  const updated = applyOps(added, [{ op: 'update', id: 'n', patch: { role: value } }]);
  assert.equal(updated.nodes[0].role, value);
}
assert.throws(() => applyOps(input, [{ op: 'add', node: { id: 'bad', kind: 'note', label: '坏值', role: 'wrong' } }]), /role/);
assert.throws(() => applyOps(input, [{ op: 'update', id: 'side', patch: { role: 'wrong' } }]), /role/);
const old = structuredClone(input);
old.nodes.find(n => n.id === 'legend').role = 'wrong';
assert.equal(noteRole(validateLesson(old).nodes.find(n => n.id === 'legend')), 'legend', '旧数据非法值忽略后仍能按标题识别');
assert.deepEqual(lesson, original, '计算、预计算和缓存不写课程');
console.log('PASS note role: 显式/旧标题、旁注、边与分组、两种布局、后端预计算和缓存、push 校验');
