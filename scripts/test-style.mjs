// 新字段：edge/group 的 style、color，group.band，lesson.rootDirection 与 set op；以及 rootDirection=down 的上下分区
import assert from 'node:assert/strict';
import { validateLesson, applyOps, diagramLesson } from '../src/lib/lesson.mjs';
import { computeGroupLayout } from '../src/lib/groupLayout.ts';
import { SEMANTIC_LINES, CODE_TEXT_COLOR, colors, semanticLinesEnabled, watchRawLines, edgeStyle, semanticEdgeStyle, groupLook } from '../src/lib/lineStyle.ts';
const base = () => validateLesson({ title: 't', direction: 'TB', nodes: [{ id: 'a', label: 'A', step: 1 }, { id: 'b', label: 'B', step: 1 }], edges: [{ id: 'e', from: 'a', to: 'b', step: 1 }], groups: [{ id: 'g', children: ['a'], step: 1 }], steps: [] });
const err = (f) => { try { f(); } catch (e) { return e.message; } return null; };
// 合法
let l = applyOps(base(), [{ op: 'update', id: 'e', patch: { style: 'dotted', color: 'red' } }, { op: 'update', id: 'g', patch: { style: 'dashed', color: 'violet', band: 1 } }, { op: 'set', lesson: { rootDirection: 'down' } }]);
assert.equal(l.edges[0].style, 'dotted'); assert.equal(l.groups[0].color, 'violet'); assert.equal(l.rootDirection, 'down');
l = applyOps(l, [{ op: 'set', lesson: { rootDirection: null } }]); assert.equal(l.rootDirection, undefined);
// 报错要清楚
const msgs = [
  err(() => applyOps(base(), [{ op: 'update', id: 'e', patch: { style: 'dash' } }])),
  err(() => applyOps(base(), [{ op: 'update', id: 'e', patch: { color: '#f00' } }])),
  err(() => applyOps(base(), [{ op: 'update', id: 'g', patch: { style: 'bold' } }])),
  err(() => applyOps(base(), [{ op: 'update', id: 'g', patch: { band: -1 } }])),
  err(() => applyOps(base(), [{ op: 'set', lesson: { rootDirection: 'up' } }])),
  err(() => applyOps(base(), [{ op: 'set', lesson: { title: 'x' } }])),
  err(() => validateLesson({ ...base(), rootDirection: 'left' })),
];
msgs.forEach(m => assert.ok(m, 'should throw'));
console.log(msgs.join('\n'));
// 布局：总图 ov + 两张细节图，rootDirection=down → 依次自上而下
const mk = (g, n, step) => ({ nodes: Array.from({ length: n }, (_, i) => ({ id: `${g}_${i}`, label: `${g} 节点 ${i}`, shape: 'rectangle', step })), edges: Array.from({ length: n - 1 }, (_, i) => ({ id: `${g}_e${i}`, from: `${g}_${i}`, to: `${g}_${i + 1}`, step })) });
const parts = [mk('ov', 6, 1), mk('d1', 4, 2), mk('d2', 5, 3)];
const lesson = validateLesson({ title: 't', direction: 'TB', rootDirection: 'down',
  nodes: parts.flatMap(p => p.nodes), edges: [...parts.flatMap(p => p.edges), { id: 'x1', from: 'ov_2', to: 'd1_0', step: 2, style: 'dashed' }, { id: 'x2', from: 'ov_4', to: 'd2_0', step: 3, style: 'dashed' }],
  groups: ['ov', 'd1', 'd2'].map((g, i) => ({ id: `g_${g}`, label: g, children: parts[i].nodes.map(n => n.id), step: i + 1 })), steps: [] });
const pos = await computeGroupLayout(lesson);
const G = pos.groups;
assert.ok(G.g_ov.y + G.g_ov.height <= G.g_d1.y, 'ov 在 d1 上方');
assert.ok(G.g_d1.y + G.g_d1.height <= G.g_d2.y, 'd1 在 d2 上方');
// band 相同 → 同一行
const same = structuredClone(lesson); same.groups[1].band = 1; same.groups[2].band = 1; same.groups[0].band = 0;
const p2 = await computeGroupLayout(validateLesson(same));
assert.ok(p2.groups.g_ov.y + p2.groups.g_ov.height <= Math.min(p2.groups.g_d1.y, p2.groups.g_d2.y), 'ov 在上');
assert.ok(Math.abs(p2.groups.g_d1.y - p2.groups.g_d2.y) < Math.max(p2.groups.g_d1.height, p2.groups.g_d2.height), 'd1/d2 同行');
// 未指定 rootDirection 也纵向；需要横向时显式指定 right。
const defaults = structuredClone(lesson); delete defaults.rootDirection;
const p3 = await computeGroupLayout(validateLesson(defaults));
assert.ok(p3.groups.g_ov.y + p3.groups.g_ov.height <= p3.groups.g_d1.y, '默认 ov 在 d1 上方');
assert.ok(p3.groups.g_d1.y + p3.groups.g_d1.height <= p3.groups.g_d2.y, '默认 d1 在 d2 上方');
const right = structuredClone(lesson); right.rootDirection = 'right';
const p4 = await computeGroupLayout(validateLesson(right));
assert.ok(p4.groups.g_ov.x + p4.groups.g_ov.width <= Math.min(p4.groups.g_d1.x, p4.groups.g_d2.x), '显式 right 时 ov 在左');
console.log('通过：style/color/band/rootDirection 校验与 set op、默认 down、显式 right、同 band 同行');

// 线型只影响画布样式；旧数据及切回原始线型时均按同一套规则生成图例。
const styled = validateLesson({ title: '线型', direction: 'TB',
  nodes: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id, step: 1 })),
  edges: [
    { id: 'gray-solid', from: 'a', to: 'b', style: 'solid', color: 'gray', step: 1 },
    { id: 'gray-dashed', from: 'b', to: 'c', style: 'dashed', color: 'gray', step: 1 },
    { id: 'gray-dotted', from: 'c', to: 'd', style: 'dotted', color: 'gray', step: 1 },
    { id: 'red-dashed', from: 'd', to: 'e', style: 'dashed', color: 'red', step: 1 },
    { id: 'red-dotted', from: 'e', to: 'a', style: 'dotted', color: 'red', step: 1 },
    { id: 'shared-style', from: 'a', to: 'c', style: 'dashed', color: 'blue', step: 1 },
  ],
  groups: [
    { id: 'thread', children: ['a', 'd'], style: 'dashed', color: 'violet', step: 1 },
    { id: 'pool', children: ['b', 'e'], style: 'dotted', color: 'violet', step: 1 },
    { id: 'shared-group', children: ['c'], style: 'dashed', color: 'blue', step: 1 },
    { id: 'flat-thread', children: ['c'], style: 'dashed', color: 'yellow', step: 1 },
  ],
  legend: [
    { style: 'solid', color: 'gray', label: '普通调用' },
    { style: 'dashed', color: 'gray', label: '跨线程交接' },
    { style: 'dotted', color: 'gray', label: '队列传递' },
    { style: 'dashed', color: 'red', label: '跨进程请求' },
    { style: 'dotted', color: 'red', label: '跨进程通知' },
    { style: 'dashed', color: 'violet', label: '线程' },
    { style: 'dotted', color: 'violet', label: '线程池' },
    { style: 'dashed', color: 'blue', label: '共用样式' },
    { style: 'dotted', color: 'green', label: '当前图未使用' },
  ], steps: [],
});
const original = JSON.stringify(styled), rawBefore = globalThis.__dlRawLines;
try {
  delete globalThis.__dlRawLines;
  assert.equal(SEMANTIC_LINES, true);
  assert.equal(semanticLinesEnabled(), true);
  let redraws = 0;
  const unwatch = watchRawLines(() => { redraws++; });
  assert.equal(redraws, 1);
  globalThis.__dlRawLines = true;
  assert.equal(redraws, 2); assert.equal(semanticLinesEnabled(), false);
  globalThis.__dlRawLines = true;
  assert.equal(redraws, 2, '没有切换时不重复重绘');
  globalThis.__dlRawLines = false;
  assert.equal(redraws, 3); assert.equal(semanticLinesEnabled(), true);
  unwatch();
  assert.equal(globalThis.__dlRawLines, false, '取消监听后保留开关值');
  globalThis.__dlRawLines = true;
  assert.equal(redraws, 3, '取消监听后不再重绘');
  delete globalThis.__dlRawLines;
  assert.equal(edgeStyle({ style: 'dashed', color: 'gray' }), 'solid');
  assert.equal(edgeStyle({ style: 'dotted', color: 'gray' }), 'solid');
  // 11-11：连线默认全部实线，跨进程红色虚线也画实线；语义线型只给演示动画。
  assert.equal(edgeStyle({ style: 'dashed', color: 'red' }), 'solid');
  assert.equal(edgeStyle({ style: 'dotted', color: 'red' }), 'solid');
  assert.equal(semanticEdgeStyle({ style: 'dashed', color: 'red' }), 'dashed');
  assert.equal(semanticEdgeStyle({ style: 'dotted', color: 'red' }), 'dashed');
  assert.equal(semanticEdgeStyle({ style: 'dashed', color: 'gray' }), 'solid');
  assert.equal(semanticEdgeStyle({ style: 'solid', color: 'red' }), 'solid');
  assert.equal(edgeStyle({ style: 'solid', color: 'red' }), 'solid');

  const violet = groupLook(styled.groups[0], 1);
  assert.equal(violet.strokeStyle, 'solid');
  assert.equal(violet.strokeWidth, 1);
  assert.equal(violet.strokeColor, 'transparent');
  assert.ok(violet.backgroundColor && violet.backgroundColor !== 'transparent');
  const nested = validateLesson({ title: '无色嵌套分组', nodes: ['n', 'm', 'k'].map(id => ({ id, label: id })), edges: [], steps: [],
    groups: [
      { id: 'outer', children: ['inner', 'k'], style: 'dashed' },
      { id: 'inner', children: ['n', 'm'], style: 'dashed' },
    ], legend: [{ style: 'dashed', label: '嵌套范围' }],
  });
  assert.notEqual(groupLook(nested.groups[0], 2, 1).backgroundColor, groupLook(nested.groups[1], 1, 2).backgroundColor, '画布上深一层底色更深');
  // 暗色画布与图例均使用 invert(93%) hue-rotate(180deg)。
  // 逐通道计算滤镜后对比度，防止相邻组底色在日夜间变成同色。
  const rgb = color => {
    assert.match(color, /^#[\da-f]{6}$/i);
    return [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);
  };
  const dark = color => {
    const [r, g, b] = rgb(color).map(v => .93 - .86 * v);
    return [
      -.574 * r + 1.430 * g + .144 * b,
      .426 * r + .430 * g + .144 * b,
      .426 * r + 1.430 * g - .856 * b,
    ].map(v => Math.min(1, Math.max(0, v)));
  };
  const luminance = cs => cs.map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  for (const background of [...Object.values(colors).map(([, fill]) => fill), '#ffffff']) {
    for (const transform of [rgb, dark]) assert.ok(contrast(transform(CODE_TEXT_COLOR), transform(background)) >= 4.5,
      `源码名在 ${background} 的日夜对比度应至少为 4.5`);
  }
  for (const color of ['blue', 'violet', 'green', 'yellow', 'red', 'gray']) {
    const weak = groupLook({ style: 'dashed', color }, 1, 1), inner = groupLook({ style: 'dashed', color }, 1, 2);
    const strong = groupLook({ style: 'solid', color }, 1, 1);
    assert.equal(weak.strokeColor, 'transparent');
    assert.notEqual(strong.strokeColor, 'transparent');
    assert.equal(strong.strokeWidth, 2);
    for (const transform of [rgb, dark]) {
      assert.ok(contrast(transform(weak.backgroundColor), transform(inner.backgroundColor)) > 1.05,
        `${color} 相邻组底色应可区分`);
    }
  }

  globalThis.__dlRawLines = true;
  assert.equal(semanticLinesEnabled(), false);
  assert.equal(edgeStyle({ style: 'dashed', color: 'gray' }), 'dashed');
  assert.equal(edgeStyle({ style: 'dotted', color: 'red' }), 'dotted');
  const rawViolet = groupLook(styled.groups[0], 1);
  assert.equal(rawViolet.strokeStyle, 'solid'); assert.equal(rawViolet.strokeWidth, 1);
  assert.equal(rawViolet.strokeColor, 'transparent');
  assert.equal(JSON.stringify(styled), original, '样式映射不能修改课程数据');
} finally {
  if (rawBefore === undefined) delete globalThis.__dlRawLines;
  else globalThis.__dlRawLines = rawBefore;
}
console.log('通过：语义线型、日夜分组底色对比、切换回原始连线');
