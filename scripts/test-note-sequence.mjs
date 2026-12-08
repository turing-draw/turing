import assert from 'node:assert/strict';
import { validateLesson } from '../src/lib/lesson.mjs';
import { noteSequence, noteScope, sequenceMarkers, sequenceNumber } from '../src/lib/noteSequence.ts';

const lesson = validateLesson({ title: 'Synthetic', direction: 'RL', diagrams: [
  { id: 'a', title: 'A', direction: 'BT' }, { id: 'b', title: 'B', direction: 'LR' },
], nodes: [
  { id: 'a1', diagram: 'a', label: 'مُرسل\nتفاصيل' }, { id: 'a2', diagram: 'a', label: '受信側' },
  { id: 'b1', diagram: 'b', label: 'Source' }, { id: 'b2', diagram: 'b', label: 'Destination' },
  { id: 'scope', diagram: 'a', kind: 'note', role: 'scope', label: '范围\n只使用合成数据' },
  { id: 'legend', diagram: 'a', kind: 'note', role: 'legend', label: '图例\n回程通道未画出' },
], edges: [
  { id: 'back', from: 'a2', to: 'a1', seq: { n: 2, dir: '回程', label: 'نتيجة' } },
  { id: 'forward', from: 'a1', to: 'a2', seq: { n: 1, dir: '去程', label: '送信' } },
  { id: 'b-edge', from: 'b1', to: 'b2', seq: { n: 1, dir: '回程', label: 'reply' } },
  { id: 'plain', from: 'b2', to: 'b1' },
], steps: [{ id: 1, title: 'Synthetic', narration: '', focus: ['forward'] }] });
const before = JSON.stringify(lesson);
assert.deepEqual(noteSequence(lesson, 'a').map(row => [row.edge.id, row.seq.n, row.seq.dir, row.from, row.to]), [
  ['forward', 1, '去程', 'مُرسل', '受信側'], ['back', 2, '回程', '受信側', 'مُرسل'],
]);
assert.deepEqual(noteSequence(lesson, 'b').map(row => row.edge.id), ['b-edge'], '切图不能混用另一张图的编号');
assert.deepEqual(noteScope(lesson, 'a'), ['范围\n只使用合成数据']);
assert.equal(sequenceNumber(1), '①'); assert.equal(sequenceNumber(20), '⑳'); assert.equal(sequenceNumber(21), '(21)');
const scene = [{ id: 'forward', type: 'arrow', x: 100, y: 40, angle: 0, points: [[0, 0], [100, 0]], isDeleted: false },
  { id: 'back', type: 'arrow', x: 0, y: 0, angle: Math.PI / 2, points: [[0, 0], [20, 0], [20, 20]], isDeleted: false }];
const markers = sequenceMarkers(lesson, 'a', scene);
assert.deepEqual([markers[0].x, markers[0].y], [150, 40], '序号在自己的连线上');
assert.ok(Math.abs(markers[1].x - 20) < 1e-6 && Math.abs(markers[1].y - 20) < 1e-6, '旋转后仍在连线上');
assert.equal(sequenceMarkers(lesson, 'b', scene).length, 0, '没有场景边就不能生成游离标记');
const empty = structuredClone(lesson); empty.edges.forEach(edge => { delete edge.seq; });
assert.deepEqual(noteSequence(empty, 'a'), [], '无 seq 时不能从课程步骤猜测顺序');
const legacy = structuredClone(lesson); legacy.edges.find(edge => edge.id === 'forward').seq = 1;
assert.equal(validateLesson(legacy).edges.find(edge => edge.id === 'forward').seq, 1, '旧数字序号读回时原样保留');
assert.deepEqual(noteSequence(legacy, 'a').map(row => row.edge.id), ['back'], '旧数字序号没有方向和说明，不能生成主线');
assert.equal(JSON.stringify(lesson), before, '展示不修改课程数据');
console.log('PASS note sequence: ordering, diagrams, directions, legacy notes and edge markers');
