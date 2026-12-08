import assert from 'node:assert/strict';
import { validateLesson } from '../src/lib/lesson.mjs';
import { CODE_SIZE, computeGroupLayout, edgeLabelSize, layoutKey, nodeSize, sourceLabel, wrapLabel } from '../src/lib/groupLayoutCore.ts';
import { layout } from '../src/lib/layout.ts';

const refs = [
  { code: 'CardSender.send_request_with_a_long_name_for_wrapping', side: '发送', src: 'examples/workshop/sender.ts:12' },
  { code: 'WorkshopDesk.receive_request', side: '接收', src: 'examples/workshop/desk.ts:34' },
];
assert.ok(CODE_SIZE >= 18, '源码名字号需要比旧版 14px 更易读');
const lesson = validateLesson({ title: '源码布局', direction: 'TB',
  nodes: [
    { id: 'a', label: '发送请求', shape: 'rectangle', refs, step: 1 },
    { id: 'b', label: '处理请求', shape: 'ellipse', refs, step: 1 },
    { id: 'c', label: '是否完成', shape: 'diamond', refs, step: 1 },
  ],
  edges: [{ id: 'ab', from: 'a', to: 'b', label: '传输', refs, step: 1 },
    { id: 'bc', from: 'b', to: 'c', refs: [{ code: 'finish' }], step: 1 }],
  groups: [{ id: 'group', label: '引擎', children: ['a', 'b', 'c'], step: 1 }], steps: [] });
const shown = { ...lesson, __showCodeNames: true };
assert.equal(validateLesson(shown).__showCodeNames, undefined, '显示偏好不能由课程数据控制');
assert.notEqual(layoutKey(lesson), layoutKey(shown), '源码名开关必须使用不同的布局缓存');
const changed = structuredClone(lesson);
changed.nodes[0].refs = structuredClone(changed.nodes[0].refs);
changed.nodes[0].refs[0].code = 'different';
assert.equal(layoutKey(lesson), layoutKey(changed), '关掉源码名时字段不应改变几何');
assert.notEqual(layoutKey(shown), layoutKey({ ...changed, __showCodeNames: true }), '打开源码名时名称应进入几何缓存键');
assert.match(sourceLabel(refs), /发送 · CardSender/);
assert.match(sourceLabel(refs), /接收 · WorkshopDesk/);
assert.ok(sourceLabel(refs).includes('\n'), '多个源码名须分行');
assert.ok(sourceLabel([{ code: 'W'.repeat(80) }]).split('\n').every(line => line.length <= 25), '连续宽字母也要在容器内换行');
assert.equal(edgeLabelSize(lesson.edges[0], false).height, 22);
assert.ok(edgeLabelSize(lesson.edges[0], true).height >= 20 + 5 + sourceLabel(refs).split('\n').length * 17.5, '边标签必须给所有源码名留高度');
for (const node of lesson.nodes) {
  const plain = nodeSize(node, wrapLabel(node.label));
  const named = nodeSize(node, wrapLabel(node.label), true);
  assert.ok(named.height > plain.height && named.width >= plain.width, `${node.shape} 须为源码名留空间`);
}
const off = await computeGroupLayout(lesson), on = await computeGroupLayout(shown);
for (const node of lesson.nodes) assert.ok(on.nodes[node.id].height > off.nodes[node.id].height, `${node.id} 打开源码名后应变高`);
const overlap = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
for (const [id, box] of Object.entries(on.nodes)) {
  const group = on.groups.group;
  assert.ok(box.x >= group.x && box.y >= group.y && box.x + box.width <= group.x + group.width && box.y + box.height <= group.y + group.height, `${id} 须留在组内`);
  for (const [other, otherBox] of Object.entries(on.nodes)) if (id !== other) assert.ok(!overlap(box, otherBox), `${id} 和 ${other} 不应重叠`);
}
for (const edge of shown.edges) {
  const size = edgeLabelSize(edge, true), center = on.edges[edge.id];
  const label = { x: center.x - size.width / 2, y: center.y - size.height / 2, ...size };
  for (const [id, box] of Object.entries(on.nodes)) assert.ok(!overlap(label, box), `${edge.id} 的完整标签不应覆盖节点 ${id}`);
}
const fallback = layout(shown);
assert.ok(fallback.nodes.a.height >= nodeSize(lesson.nodes[0], wrapLabel(lesson.nodes[0].label), true).height, 'dagre 回退也要为源码名留空间');
const seqOff = layout({ ...lesson, groups: [], layout: 'sequence' });
const seqOn = layout({ ...shown, groups: [], layout: 'sequence' });
assert.ok(seqOn.nodes.a.height > seqOff.nodes.a.height, '时序图参与者也要为源码名留空间');
assert.ok(seqOn.edges.ab.points[0].y > seqOff.edges.ab.points[0].y, '时序图消息须避开变高的参与者');
console.log('PASS code layout: 缓存键、节点/边空间、组包含、dagre 回退和时序图');
