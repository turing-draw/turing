import assert from 'node:assert/strict';
import { nodeStops, initialStop, stopNeighbors } from '../src/lib/nodeFilter.mjs';
import { buildRefIndex } from '../src/lib/canvasPick.ts';

const lesson = {
  title: 't', nodes: [{ id: 'x', label: 'X', step: 1 }, { id: 'y', label: 'Y', step: 1 }, { id: 'z', label: 'Z', step: 2 }, { id: 'lonely', label: '孤立框\n只有标签', step: 1 }],
  edges: [{ id: 'xy', from: 'x', to: 'y', step: 1 }], groups: [],
  steps: [
    { id: 1, title: '一', focus: ['x', 'y'], points: [
      { id: 'wide', title: '宽', focus: ['x', 'y', 'xy'] },
      { id: 'tight', title: '紧', focus: ['x'] },
      { id: 'tight2', title: '也紧', focus: ['x'] },
      { id: 'map', role: 'overview', title: '模块图位置', focus: ['x'] }] },
    { id: 2, title: '二', focus: ['z', 'x'] },
    { id: 3, title: '三', points: [{ id: 'ov', role: 'overview', title: '位置', focus: ['x', 'z'] }] },
    { id: 4, title: '四', focus: ['y'], points: [{ id: 'p4', title: '四一', focus: ['y', 'x', 'xy', 'z'] }] },
  ],
};
const index = buildRefIndex(lesson);
const stops = nodeStops(lesson, index.get('x'));
// 每步取包含它、focus 最少的普通子点；同样少取靠前；没有普通子点时用整步，再其次模块图位置点。
assert.deepEqual(stops.map(s => [s.stepId, s.pointId]), [[1, 'tight'], [2, null], [3, 'ov'], [4, 'p4']]);
console.log('PASS node stops: tightest ordinary point per step, step fallback, overview last, sorted');

assert.deepEqual(nodeStops(lesson, index.get('z')).map(s => [s.stepId, s.pointId]), [[2, null], [3, 'ov'], [4, 'p4']]);
// 只有「引入步」兜底的框不算出现在任何步骤
assert.equal(index.get('lonely')?.[0]?.kind, 'intro');
assert.deepEqual(nodeStops(lesson, index.get('lonely')), []);
assert.deepEqual(nodeStops(lesson, undefined), []);
assert.deepEqual(nodeStops(null, index.get('x')), []);
console.log('PASS node stops: intro-only and missing refs give no stops');

assert.equal(initialStop(stops, 3), 2, '当前步在其中就留在当前步');
assert.equal(initialStop(stops, 9), 0, '否则第一站');
assert.equal(initialStop([], 1), -1);
assert.deepEqual(stopNeighbors(stops, 0).previous, null);
assert.equal(stopNeighbors(stops, 0).next.stepId, 2);
assert.equal(stopNeighbors(stops, 3).next, null);
assert.equal(stopNeighbors(stops, 3).previous.stepId, 3);
assert.deepEqual(stopNeighbors(stops, -1), { previous: null, next: null });
const off = stopNeighbors(stops, -1, 9);
assert.equal(off.previous.stepId, 4, '当前步在所有站之后，左到最后一站');
assert.equal(off.next, null);
assert.equal(stopNeighbors(stops, -1, 0).next.stepId, 1, '当前步在所有站之前，右到第一站');
assert.equal(stopNeighbors(stops, -1, 0).previous, null);
assert.equal(stopNeighbors([{ stepId: 1 }, { stepId: 2 }, { stepId: 5 }, { stepId: 12 }], -1, 3).previous.stepId, 2);
assert.equal(stopNeighbors([{ stepId: 1 }, { stepId: 2 }, { stepId: 5 }, { stepId: 12 }], -1, 3).next.stepId, 5);
console.log('PASS stop neighbors: bounded, no wrap; off-stop uses nearest side');

// 换会话时清空筛选：applySession 的「不是同一会话」分支里第一件事就是 setNodeFilter(null)。
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
const sessionBranch = source.match(/if \(!sameSession\) \{\n([\s\S]*?)\n        \}/)?.[1] ?? '';
assert.match(sessionBranch, /setNodeFilter\(null\)/, '切换会话清空筛选');
assert.match(sessionBranch, /lectureScroll\.current\.clear\(\)/, '同一分支里清会话记忆');
// 孤立框标签卡不写阅读位置：滚动和关闭两条写入路径都受 labelOnlyRef 约束。
assert.match(source, /onScroll=\{event => \{ onReaderBodyScroll\(event\.currentTarget\)/);
assert.match(source, /const onReaderBodyScroll = \(scroll: HTMLElement\) => \{\n    if \(!deckRef\.current\) \{ if \(!labelOnlyRef\.current\) lectureScroll\.current\.set\(pointFrameKey/, '滚动写位置先排除孤立框卡片');
assert.match(source, /\n    if \(labelOnlyRef\.current\) return;\n    \/\/ 平滑滚动途中/, '孤立框卡片不触发连续滑动跟随');
assert.match(source, /if \(narrationScrollRef\.current && !labelOnlyRef\.current\) lectureScroll\.current\.set\(key/);
// 每条写阅读位置的路径都要排除孤立框卡片。
for (const line of source.split('\n').filter(l => /lectureScroll\.current\.set\(/.test(l))) assert.match(line, /labelOnlyRef\.current/, `写阅读位置未排除孤立框卡片：${line.trim().slice(0, 80)}`);
console.log('PASS session switch clears filter; label-only card keeps lecture scroll');

import { stepHasEdge, hopKeepsStep } from '../src/lib/nodeFilter.mjs';
import { distToPolyline, parsePathPoints, nearestFlowHit } from '../src/lib/canvasPick.ts';

assert.equal(stepHasEdge(lesson, 1, 'xy'), true, '子点 focus 含边');
assert.equal(stepHasEdge(lesson, 2, 'xy'), false, '第 2 步不含 xy');
assert.equal(stepHasEdge(lesson, 4, 'xy'), true, '第 4 步子点含 xy');
assert.equal(stepHasEdge(lesson, 9, 'xy'), false);
assert.equal(stepHasEdge(null, 1, 'xy'), false);
assert.equal(hopKeepsStep(stops, 3), false, '当前步在站里要换到该站');
assert.equal(hopKeepsStep(stops, 9), true, '当前步不在站里则 hop 不换步');
assert.equal(hopKeepsStep([], 1), true);
assert.equal(hopKeepsStep(stops, null), false);
assert.match(source, /if \(stepHasEdge\(lesson, stepRef\.current, id\)\) \{ leave\(\); setLinkFocus\(null\); setPop\(\{ id, refs, sel: 0 \}\); return; \}/,
  '点当前步的边也要清掉先前讲解链接的焦点');
assert.match(source, /if \(opts\?\.fromHop && hopKeepsStep\(stops, stepRef\.current\)\) \{[\s\S]*?setLinkFocus\(null\);[\s\S]*?setPop\(\{ id, refs: stops\.length \? stops : refs, sel: -1 \}\)/,
  'hop 不换步时要清掉先前讲解链接的焦点');
console.log('PASS stepHasEdge / hopKeepsStep');

assert.equal(distToPolyline([[0, 0], [10, 0], [10, 10]], 5, 0), 0);
assert.ok(Math.abs(distToPolyline([[0, 0], [10, 0]], 5, 3) - 3) < 1e-9);
assert.deepEqual(parsePathPoints('M0 0L10 0L10 10'), [[0, 0], [10, 0], [10, 10]]);
assert.equal(nearestFlowHit([
  { id: 'a', points: [[0, 0], [0, 20]], maxDist: 6 },
  { id: 'b', points: [[8, 0], [8, 20]], maxDist: 6 },
], 2, 10), 'a', '两条相邻线取最近的 a');
assert.equal(nearestFlowHit([
  { id: 'a', points: [[0, 0], [0, 20]], maxDist: 6 },
  { id: 'b', points: [[8, 0], [8, 20]], maxDist: 6 },
], 6, 10), 'b', '靠近 b 时取 b');
assert.equal(nearestFlowHit([
  { id: 'a', points: [[0, 0], [0, 20]], maxDist: 2 },
  { id: 'b', points: [[8, 0], [8, 20]], maxDist: 2 },
], 4, 10), null, '都不在半径内');
console.log('PASS nearestFlowHit picks the closer stroke');
