// 连线流动选边、路径裁剪与「正文+分析」合并（11-11 极简界面）。
import assert from 'node:assert/strict';
import { flowEdgeIds, trimPath, coverRuns, FLOW_HEAD_GAP } from '../src/lib/edgeFlow.ts';
import { readerText } from '../src/lib/readerText.ts';

const lesson = {
  title: 't', direction: 'LR',
  nodes: [{ id: 'a', label: 'A', step: 1 }, { id: 'b', label: 'B', step: 1 }, { id: 'c', label: 'C', step: 2 }, { id: 'd', label: 'D', step: 2 }],
  edges: [{ id: 'ab', from: 'a', to: 'b', step: 1 }, { id: 'bc', from: 'b', to: 'c', step: 2 }, { id: 'cd', from: 'c', to: 'd', step: 2 }],
  steps: [
    { id: 1, title: 's1', narration: '', focus: ['a', 'b', 'ab'] },
    { id: 2, title: 's2', narration: '', focus: ['b', 'c', 'd'] },
    { id: 3, title: 's3', narration: '', focus: ['c'] },
  ],
};
const diagram = 'main';
const step = id => lesson.steps.find(s => s.id === id);
// 讲解关着：不流动。
assert.deepEqual(flowEdgeIds(lesson, undefined, step(1), null, diagram), []);
// 按步骤打开：沿用当前步骤的线定义（显式边 / 多框之间的边 / 单框的邻边）。
assert.deepEqual(flowEdgeIds(lesson, null, step(1), null, diagram), ['ab']);
assert.deepEqual(flowEdgeIds(lesson, null, step(2), null, diagram).sort(), ['bc', 'cd']);
assert.deepEqual(flowEdgeIds(lesson, null, step(3), null, diagram).sort(), ['bc', 'cd']);
// 点中框：入边和出边都流动。
assert.deepEqual(flowEdgeIds(lesson, 'b', step(1), null, diagram).sort(), ['ab', 'bc']);
assert.deepEqual(flowEdgeIds(lesson, 'd', step(1), null, diagram), ['cd']);
// 点中线：只流动这条线；未知 id 不流动。
assert.deepEqual(flowEdgeIds(lesson, 'bc', step(1), null, diagram), ['bc']);
assert.deepEqual(flowEdgeIds(lesson, 'zzz', step(1), null, diagram), []);
assert.deepEqual(flowEdgeIds(null, null, step(1), null, diagram), []);
const withDemo = { ...step(2), demo: [{ edge: 'ab' }] };
assert.deepEqual(flowEdgeIds(lesson, null, withDemo, null, diagram, ['b', 'c']), ['bc'], '作者分镜只流动本景交接的边');
assert.deepEqual(flowEdgeIds(lesson, null, withDemo, null, diagram, ['cd']), ['cd'], '换景后只保留新景显式点名的边');
assert.deepEqual(flowEdgeIds(lesson, 'b', withDemo, null, diagram, ['cd']).sort(), ['ab', 'bc'], '点框仍以主动选择为准');

// 线上内容的 demo 普遍是 []：按步骤流动不依赖 demo（11-11 09:28）——
// focus 里显式的边 ∪ 两端都在 focus 框集合里的边；demo 非空时按 demo 顺序在前。
{
  const L = structuredClone(lesson);
  L.steps = [
    { id: 1, title: 's1', narration: '', focus: ['a', 'b', 'ab'], demo: [] },
    { id: 2, title: 's2', narration: '', focus: ['b', 'c', 'd'], demo: [] },
    { id: 3, title: 's3', narration: '', focus: ['c'], demo: [] },
    { id: 4, title: 's4', narration: '', focus: ['a', 'b'], demo: [{ edge: 'cd' }], points: [{ id: 'p', title: 'p', focus: ['bc', 'c', 'd'], demo: [] }] },
  ];
  const at = id => L.steps.find(s => s.id === id);
  assert.deepEqual(flowEdgeIds(L, null, at(1), null, diagram), ['ab'], 'demo=[] 仍流动显式边');
  assert.deepEqual(flowEdgeIds(L, null, at(2), null, diagram).sort(), ['bc', 'cd'], 'demo=[] 仍流动框之间的边');
  assert.deepEqual(flowEdgeIds(L, null, at(3), null, diagram), [], '单框没有框间线');
  assert.deepEqual(flowEdgeIds(L, null, at(4), null, diagram), ['cd', 'ab'], 'demo 顺序在前，再并上框间线');
  assert.deepEqual(flowEdgeIds(L, null, at(4), at(4).points[0], diagram), ['bc', 'cd'], '子点用子点自己的 focus');
  assert.deepEqual(flowEdgeIds(L, null, at(2), null, 'other'), [], '只看当前图');
}

// 裁剪：箭头端留出实线，折线拐点保留。
const trimmed = trimPath([[0, 0], [100, 0], [100, 100]], 0, FLOW_HEAD_GAP);
assert.deepEqual(trimmed[0], [0, 0]);
assert.deepEqual(trimmed[1], [100, 0]);
assert.deepEqual(trimmed.at(-1), [100, 100 - FLOW_HEAD_GAP]);
assert.deepEqual(trimPath([[0, 0], [10, 0]], 6, 6), [], '太短的线不画虚线');

// 盖线底色按区域分段：跨分组边界时分成两段，并在边界处相接。
const runs = coverRuns([[0, 0], [100, 0]], x => x < 50 ? 'canvas' : 'group');
assert.deepEqual(runs.map(r => r.fill), ['canvas', 'group']);
assert.deepEqual(runs[0].points.at(-1), runs[1].points[0]);
assert.deepEqual(runs[0].points[0], [0, 0]); assert.deepEqual(runs[1].points.at(-1), [100, 0]);
assert.deepEqual(coverRuns([[0, 0], [30, 0]], () => 'bg').map(r => r.fill), ['bg']);

// 分析作为普通段落接在正文后面；空分析不留痕迹。
assert.equal(readerText('正文。', '分析段。'), '正文。\n\n分析段。');
assert.equal(readerText('正文。', ''), '正文。');
assert.equal(readerText('正文。', '   '), '正文。');
assert.equal(readerText(undefined, '只有分析。'), '只有分析。');
assert.equal(readerText(null, undefined), '');
assert.equal(readerText('    const x = 1;\n    log(x);', '分析。'), '    const x = 1;\n    log(x);\n\n分析。', '保留缩进代码块');
assert.equal(readerText('\n\n正文。\n\n', '\n分析。\n'), '正文。\n\n分析。');
console.log('edge flow ok');
