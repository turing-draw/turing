// 仅构造内存课程：不访问网络、浏览器或会话文件。
import assert from 'node:assert/strict';
import { applyOps, diagramLesson, validateLesson } from '../src/lib/lesson.mjs';
import { computeGroupLayout, layoutKey } from '../src/lib/groupLayout.ts';
import { segHitsRect } from '../src/lib/routeFix.ts';

const makeNodes = (prefix, diagram, count = 3) => Array.from({ length: count }, (_, i) => ({
  id: `${prefix}${i}`, label: `${prefix}${i}`, step: i + 1, ...(diagram ? { diagram } : {}),
}));
const makeEdges = (prefix, nodes) => nodes.slice(1).map((node, i) => ({
  id: `${prefix}e${i}`, from: nodes[i].id, to: node.id, step: i + 2,
}));
const before = (a, b, direction, message) => {
  const epsilon = 1e-6;
  const ordered = direction === 'TB' ? a.y + a.height <= b.y + epsilon
    : direction === 'BT' ? b.y + b.height <= a.y + epsilon
      : direction === 'LR' ? a.x + a.width <= b.x + epsilon
        : b.x + b.width <= a.x + epsilon;
  assert.ok(ordered, `${message}: ${direction} ${JSON.stringify({ a, b })}`);
};
const intersect = (a, b) => a.x < b.x + b.width - 1e-6 && b.x < a.x + a.width - 1e-6 &&
  a.y < b.y + b.height - 1e-6 && b.y < a.y + a.height - 1e-6;
const onBorder = (point, box) => {
  const e = 0.5;
  return point.x >= box.x - e && point.x <= box.x + box.width + e && point.y >= box.y - e && point.y <= box.y + box.height + e &&
    (Math.abs(point.x - box.x) <= e || Math.abs(point.x - box.x - box.width) <= e ||
      Math.abs(point.y - box.y) <= e || Math.abs(point.y - box.y - box.height) <= e);
};
function checkGroups(lesson, layout) {
  const parents = new Map();
  for (const group of lesson.groups || []) for (const id of group.children) parents.set(id, group.id);
  const ancestorOf = (ancestor, child) => {
    for (let p = parents.get(child); p; p = parents.get(p)) if (p === ancestor) return true;
    return false;
  };
  for (const group of lesson.groups || []) {
    const outer = layout.groups[group.id];
    assert.ok(outer, `缺少组 ${group.id}`);
    for (const id of group.children) {
      const inner = layout.groups[id] || layout.nodes[id];
      assert.ok(inner, `缺少子元素 ${id}`);
      assert.ok(inner.x >= outer.x - 1e-6 && inner.y >= outer.y - 1e-6 &&
        inner.x + inner.width <= outer.x + outer.width + 1e-6 &&
        inner.y + inner.height <= outer.y + outer.height + 1e-6, `${id} 超出组 ${group.id}`);
    }
  }
  const groups = lesson.groups || [];
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const a = groups[i].id, b = groups[j].id;
    if (!ancestorOf(a, b) && !ancestorOf(b, a)) assert.ok(!intersect(layout.groups[a], layout.groups[b]), `无关组 ${a} 和 ${b} 重叠`);
  }
}
function directionError(fn, name, value) {
  assert.throws(fn, (error) => {
    assert.match(error.message, /direction.*只能是/);
    assert.ok(error.message.includes(name), error.message);
    for (const dir of ['TB', 'LR', 'BT', 'RL']) assert.ok(error.message.includes(dir), error.message);
    assert.ok(error.message.includes(JSON.stringify(value)), error.message);
    return true;
  });
}

// 省略 lesson.direction / rootDirection 时，入口在后续节点上方。
const simpleNodes = makeNodes('s');
const simple = { title: '入口', nodes: simpleNodes, edges: makeEdges('s', simpleNodes), steps: [] };
const defaults = validateLesson(simple);
assert.equal(defaults.direction, 'TB');
const defaultLayout = await computeGroupLayout(defaults);
before(defaultLayout.nodes.s0, defaultLayout.nodes.s1, 'TB', '默认入口在上');
before(defaultLayout.nodes.s1, defaultLayout.nodes.s2, 'TB', '默认链路从上到下');
const isolated = validateLesson({ title: '孤立入口', nodes: [
  { id: 'z_later', step: 3 }, { id: 'a_earliest', step: 1 }, { id: 'm_middle', step: 2 },
], edges: [], steps: [] });
const isolatedLayout = await computeGroupLayout(isolated);
assert.equal(isolatedLayout.nodes.a_earliest.y, Math.min(...Object.values(isolatedLayout.nodes).map(node => node.y)), '没有边时最早 step 的入口应在最上层');
const isolatedBesideChain = validateLesson({ ...isolated, edges: [{ id: 'middle_to_later', from: 'm_middle', to: 'z_later', step: 3 }] });
const isolatedBesideChainLayout = await computeGroupLayout(isolatedBesideChain);
assert.equal(isolatedBesideChainLayout.nodes.a_earliest.y, Math.min(...Object.values(isolatedBesideChainLayout.nodes).map(node => node.y)), '孤立的最早入口应在链路上方或同层');
const tallSibling = { title: '短入口和长孤立节点', nodes: [
  { id: 'entry', label: '入口', step: 1 }, { id: 'next', label: '下一步', step: 2 },
  { id: 'later', label: '较晚的独立节点'.repeat(25), step: 3 },
], edges: [{ id: 'entry_next', from: 'entry', to: 'next', step: 2 }], steps: [] };
for (const grouped of [false, true]) {
  const lesson = validateLesson({ ...tallSibling, ...(grouped ? { groups: [{ id: 'g', children: ['entry', 'next', 'later'], step: 1 }] } : {}) });
  const layout = await computeGroupLayout(lesson);
  assert.equal(layout.nodes.entry.y, Math.min(...Object.values(layout.nodes).map(node => node.y)), `最早入口要在较高的孤立节点上方（${grouped ? '组内' : '根层'}）`);
  const chain = validateLesson({ ...tallSibling, nodes: tallSibling.nodes.slice(0, 2),
    ...(grouped ? { groups: [{ id: 'g', children: ['entry', 'next'], step: 1 }] } : {}) });
  const chainLayout = await computeGroupLayout(chain);
  assert.equal(layout.nodes.next.y - layout.nodes.entry.y, chainLayout.nodes.next.y - chainLayout.nodes.entry.y,
    '较高的无依赖节点不应拉长已有链路');
  before(layout.nodes.next, layout.nodes.later, 'LR', '较晚的无依赖节点排在连通部分右侧');
  checkGroups(lesson, layout);
}

// 独立节点带自环时，给自环留出空间，避免它穿过后续节点。
for (const grouped of [false, true]) {
  const lesson = validateLesson({ title: '独立自环', nodes: [
    { id: 'a', step: 1 }, { id: 'b', step: 2 }, { id: 'loop', step: 3 }, { id: 'later', step: 4 },
  ], edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'self', from: 'loop', to: 'loop' }],
  ...(grouped ? { groups: [{ id: 'g', step: 1, children: ['a', 'b', 'loop', 'later'] }] } : {}) });
  const layout = await computeGroupLayout(lesson), target = layout.nodes.later;
  const rect = { x0: target.x, y0: target.y, x1: target.x + target.width, y1: target.y + target.height };
  const points = layout.edges.self.points;
  assert.ok(points.every((point, i) => !i || !segHitsRect(points[i - 1], point, rect)), '自环不能穿过后续节点');
  before(layout.nodes.loop, target, 'LR', '无依赖节点按 step 排序');
  checkGroups(lesson, layout);
}

// 单图、无组时，图方向覆盖课程方向；四个方向都检查。
for (const direction of ['TB', 'LR', 'BT', 'RL']) {
  const lesson = validateLesson({ ...simple, direction: direction === 'TB' ? 'LR' : 'TB', diagrams: [{ id: 'one', title: '图', direction }] });
  const layout = await computeGroupLayout(lesson);
  before(layout.nodes.s0, layout.nodes.s1, direction, `单图 direction=${direction}`);
  before(layout.nodes.s1, layout.nodes.s2, direction, `单图 direction=${direction}`);
}
const inherited = validateLesson({ ...simple, direction: 'LR', diagrams: [{ id: 'one', title: '图' }] });
const inheritedLayout = await computeGroupLayout(inherited);
before(inheritedLayout.nodes.s0, inheritedLayout.nodes.s1, 'LR', '未写图方向时继承课程方向');
const legacyRight = validateLesson({ ...simple, direction: 'TB', rootDirection: 'right' });
const legacyRightLayout = await computeGroupLayout(legacyRight);
before(legacyRightLayout.nodes.s0, legacyRightLayout.nodes.s1, 'LR', '无组旧课显式 rootDirection=right 时横排');
before(legacyRightLayout.nodes.s1, legacyRightLayout.nodes.s2, 'LR', '无组旧课的后续节点也横排');

// 图里同时有顶层节点和顶层组时，顶层节点的连接仍跟随图方向。
const mixed = validateLesson({ title: '混合', direction: 'TB', diagrams: [{ id: 'only', title: '图', direction: 'LR' }],
  nodes: [{ id: 'outside0', step: 1 }, { id: 'outside1', step: 2 }, { id: 'inside', step: 3 }],
  edges: [{ id: 'o01', from: 'outside0', to: 'outside1', step: 2 }, { id: 'o1i', from: 'outside1', to: 'inside', step: 3 }],
  groups: [{ id: 'box', children: ['inside'], step: 3 }], steps: [] });
const mixedLayout = await computeGroupLayout(mixed);
before(mixedLayout.nodes.outside0, mixedLayout.nodes.outside1, 'LR', '混合图顶层节点');
before(mixedLayout.nodes.outside1, mixedLayout.groups.box, 'LR', '混合图顶层节点连接到组');
checkGroups(mixed, mixedLayout);
const mixedTwo = validateLesson({ ...mixed, nodes: [...mixed.nodes, { id: 'insideLater', step: 4 }],
  groups: [...mixed.groups, { id: 'boxLater', children: ['insideLater'], step: 4 }] });
const mixedTwoLayout = await computeGroupLayout(mixedTwo);
before(mixedTwoLayout.nodes.outside0, mixedTwoLayout.nodes.outside1, 'LR', '混合多组时顶层节点依图方向排列');
before(mixedTwoLayout.nodes.outside1, mixedTwoLayout.groups.box, 'LR', '混合多组时顶层连接依图方向排列');
before(mixedTwoLayout.groups.box, mixedTwoLayout.groups.boxLater, 'TB', '混合多组时默认根方向仍纵向');
checkGroups(mixedTwo, mixedTwoLayout);

// 游离节点经过组内节点后再回到游离节点，不应被折叠成伪环。
const crossGroup = validateLesson({ title: '进出组', direction: 'TB', diagrams: [{ id: 'only', title: '图', direction: 'LR' }],
  nodes: [{ id: 'a', step: 1 }, { id: 'b', step: 2 }, { id: 'c', step: 3 }],
  edges: [{ id: 'ab', from: 'a', to: 'b', step: 2 }, { id: 'bc', from: 'b', to: 'c', step: 3 }],
  groups: [{ id: 'box', children: ['b'], step: 2 }], steps: [] });
const crossLayout = await computeGroupLayout(crossGroup);
before(crossLayout.nodes.a, crossLayout.nodes.b, 'LR', '进组链路方向');
before(crossLayout.nodes.b, crossLayout.nodes.c, 'LR', '出组链路方向');
assert.deepEqual(Object.keys(crossLayout.edges).sort(), ['ab', 'bc']);
for (const definition of crossGroup.edges) {
  const edge = crossLayout.edges[definition.id];
  assert.ok(edge.points.length >= 2 && edge.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)), '进出组的边应完整');
  assert.ok(onBorder(edge.points[0], crossLayout.nodes[definition.from]), `${definition.id} 起点应接在源节点边缘`);
  assert.ok(onBorder(edge.points.at(-1), crossLayout.nodes[definition.to]), `${definition.id} 终点应接在目标节点边缘`);
}
checkGroups(crossGroup, crossLayout);

// 进出深层分组和后续顶层分组：维持根层纵排、图方向、端点和正交布线。
for (const direction of ['LR', 'RL']) {
  const sequence = validateLesson({ title: `多次进出组 ${direction}`, direction: 'TB', diagrams: [{ id: 'only', title: '图', direction }],
    nodes: [{ id: 'a', step: 1 }, { id: 'b', step: 2 }, { id: 'c', step: 3 }, { id: 'd', step: 4 }],
    edges: [{ id: 'ab', from: 'a', to: 'b', label: '进入', step: 2 }, { id: 'bc', from: 'b', to: 'c', label: '离开', step: 3 },
      { id: 'cd', from: 'c', to: 'd', label: '继续', step: 4 }],
    groups: [{ id: 'g1', children: ['inner'], step: 1 }, { id: 'inner', children: ['b'], step: 2 },
      { id: 'g2', children: ['d'], step: 4 }], steps: [] });
  const layout = await computeGroupLayout(sequence);
  before(layout.groups.g1, layout.groups.g2, 'TB', `${direction} 图的顶层组纵排`);
  for (const [a, b] of [['a', 'b'], ['b', 'c'], ['c', 'd']]) before(layout.nodes[a], layout.nodes[b], direction, `${direction} 进出组链路`);
  checkGroups(sequence, layout);
  const parents = new Map();
  for (const group of sequence.groups) for (const child of group.children) parents.set(child, group.id);
  for (const definition of sequence.edges) {
    const edge = layout.edges[definition.id];
    assert.ok(edge && edge.points.length >= 2 && Number.isFinite(edge.x) && Number.isFinite(edge.y), `${definition.id} 边和标签坐标完整`);
    assert.ok(onBorder(edge.points[0], layout.nodes[definition.from]), `${definition.id} 起点应贴源节点`);
    assert.ok(onBorder(edge.points.at(-1), layout.nodes[definition.to]), `${definition.id} 终点应贴目标节点`);
    const related = new Set();
    for (const id of [definition.from, definition.to]) for (let p = parents.get(id); p; p = parents.get(p)) related.add(p);
    for (let i = 1; i < edge.points.length; i++) {
      const a = edge.points[i - 1], b = edge.points[i];
      assert.ok([a.x, a.y, b.x, b.y].every(Number.isFinite), `${definition.id} 的线段坐标有限`);
      assert.ok(Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01, `${definition.id} 的线段应正交`);
      for (const group of sequence.groups) if (!related.has(group.id)) {
        const box = layout.groups[group.id];
        const rect = { x0: box.x, y0: box.y, x1: box.x + box.width, y1: box.y + box.height };
        assert.ok(!segHitsRect(a, b, rect, 2), `${definition.id} 穿过无关组 ${group.id}`);
      }
    }
  }
}

// 显式 BT 时保留真实边方向；没有依赖的顶层组仍按 band 从上到下。
const bottomMix = validateLesson({ title: 'BT 混合', direction: 'TB', rootDirection: 'down',
  diagrams: [{ id: 'only', title: '图', direction: 'BT' }],
  nodes: [{ id: 'a', step: 1 }, { id: 'b', step: 2 }, { id: 'd', step: 3 }],
  edges: [{ id: 'ab', from: 'a', to: 'b', step: 2 }],
  groups: [{ id: 'g1', children: ['b'], step: 2, band: 0 }, { id: 'g2', children: ['d'], step: 3, band: 1 }], steps: [] });
const bottomMixLayout = await computeGroupLayout(bottomMix);
before(bottomMixLayout.groups.g1, bottomMixLayout.groups.g2, 'TB', 'BT 图无依赖组按 band 纵排');
before(bottomMixLayout.nodes.a, bottomMixLayout.nodes.b, 'BT', 'BT 图顶层节点到组内节点');
checkComplete(bottomMix, bottomMixLayout);
const bottomCross = validateLesson({ title: 'BT 跨组', direction: 'TB', rootDirection: 'down',
  diagrams: [{ id: 'only', title: '图', direction: 'BT' }],
  nodes: [{ id: 'source', step: 1 }, { id: 'target', step: 2 }],
  edges: [{ id: 'actual', from: 'source', to: 'target', step: 2 }],
  groups: [{ id: 'g1', children: ['source'], step: 1, band: 0 }, { id: 'g2', children: ['target'], step: 2, band: 1 }], steps: [] });
const bottomCrossLayout = await computeGroupLayout(bottomCross);
before(bottomCrossLayout.groups.g1, bottomCrossLayout.groups.g2, 'BT', 'BT 真实跨组边优先于 band 顺序');
before(bottomCrossLayout.nodes.source, bottomCrossLayout.nodes.target, 'BT', 'BT 真实跨组边的节点顺序');
checkComplete(bottomCross, bottomCrossLayout);
for (const layout of [bottomMixLayout, bottomCrossLayout]) for (const edge of Object.values(layout.edges)) for (let i = 1; i < edge.points.length; i++) {
  const a = edge.points[i - 1], b = edge.points[i];
  assert.ok(Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01, 'BT 跨组边线段应正交');
}

// 历史课程 id 不再强制方向：g_api 用默认 TB，g_core 可显式 LR。
const api = makeNodes('api', 'module'), core = makeNodes('core', 'module'), flow = makeNodes('flow', 'flow');
const multi = validateLesson({ title: '多图', direction: 'TB',
  diagrams: [{ id: 'module', title: '模块图' }, { id: 'flow', title: '链路图', direction: 'LR' }],
  nodes: [...api, ...core, ...flow], edges: [...makeEdges('api', api), ...makeEdges('core', core), ...makeEdges('flow', flow)],
  groups: [{ id: 'g_api', diagram: 'module', children: api.map(n => n.id), step: 1 },
    { id: 'g_core', diagram: 'module', children: core.map(n => n.id), direction: 'LR', step: 1 },
    { id: 'g_flow', diagram: 'flow', children: flow.map(n => n.id), step: 1 }], steps: [] });
const moduleLesson = diagramLesson(multi, 'module'), flowLesson = diagramLesson(multi, 'flow');
assert.equal(diagramLesson(flowLesson, 'flow').direction, 'LR', '重复截取单图保持有效方向');
const moduleLayout = await computeGroupLayout(moduleLesson), flowLayout = await computeGroupLayout(flowLesson);
before(moduleLayout.nodes.api0, moduleLayout.nodes.api1, 'TB', 'g_api 无课程 id 特判');
before(moduleLayout.nodes.core0, moduleLayout.nodes.core1, 'LR', 'g_core 显式组方向');
before(flowLayout.nodes.flow0, flowLayout.nodes.flow1, 'LR', '链路图覆盖课程方向');
checkGroups(moduleLesson, moduleLayout);
checkGroups(flowLesson, flowLayout);
for (const direction of ['TB', 'LR', 'BT', 'RL']) {
  const changed = applyOps(multi, [{ op: 'update', id: 'g_flow', patch: { direction } }]);
  const sub = diagramLesson(changed, 'flow'), layout = await computeGroupLayout(sub);
  before(layout.nodes.flow0, layout.nodes.flow1, direction, `组方向 ${direction} 覆盖图方向`);
  checkGroups(sub, layout);
  assert.notEqual(layoutKey(multi, 'flow'), layoutKey(changed, 'flow'), '修改组方向应使该图布局缓存失效');
  assert.equal(layoutKey(multi, 'module'), layoutKey(changed, 'module'), '其他图方向不使本图布局缓存失效');
}
const changedDiagram = applyOps(multi, [{ op: 'update', diagram: 'flow', patch: { direction: 'BT' } }]);
assert.notEqual(layoutKey(multi, 'flow'), layoutKey(changedDiagram, 'flow'), '修改图方向应使该图布局缓存失效');
assert.equal(layoutKey(multi, 'module'), layoutKey(changedDiagram, 'module'), '修改其他图不使本图布局缓存失效');
const explicitDefault = applyOps(multi, [{ op: 'update', diagram: 'module', patch: { direction: 'TB' } }]);
assert.notEqual(layoutKey(multi, 'module'), layoutKey(explicitDefault, 'module'), '图方向字段应计入布局缓存键');

// 同层先按 step，再按数组顺序，不能用 id 字母顺序代替请求顺序。
const branch = validateLesson({ title: '同层顺序', nodes: [
  { id: 'entry', step: 1 }, { id: 'b_late', step: 3 }, { id: 'z_first', step: 2 }, { id: 'a_second', step: 2 }, { id: 'exit', step: 4 },
], edges: [
  { id: 'to_z', from: 'entry', to: 'z_first', step: 2 }, { id: 'to_a', from: 'entry', to: 'a_second', step: 2 },
  { id: 'to_b', from: 'entry', to: 'b_late', step: 3 }, { id: 'z_out', from: 'z_first', to: 'exit', step: 4 },
  { id: 'a_out', from: 'a_second', to: 'exit', step: 4 }, { id: 'b_out', from: 'b_late', to: 'exit', step: 4 },
], groups: [{ id: 'branch', children: ['entry', 'b_late', 'a_second', 'z_first', 'exit'], step: 1 }], steps: [] });
const branchLayout = await computeGroupLayout(branch), bs = branchLayout.nodes;
for (const id of ['z_first', 'a_second', 'b_late', 'exit']) assert.ok(bs.entry.y < bs[id].y, `入口应在 ${id} 上方`);
assert.ok(Math.abs(bs.z_first.y - bs.a_second.y) < 1e-6 && Math.abs(bs.z_first.y - bs.b_late.y) < 1e-6, '三个分支同层');
before(bs.z_first, bs.a_second, 'LR', '同 step 按 nodes 数组顺序');
before(bs.a_second, bs.b_late, 'LR', '较晚 step 排在后面');
checkGroups(branch, branchLayout);

// 无 band 的顶层组先按内部最早 step，再按 groups 数组顺序。
const rootGroups = validateLesson({ title: '顶层顺序', nodes: [
  { id: 'late', step: 3 }, { id: 'first', step: 1 }, { id: 'second', step: 1 },
], edges: [], groups: [
  { id: 'm_later', children: ['late'], step: 3 }, { id: 'z_first', children: ['first'], step: 1 }, { id: 'a_second', children: ['second'], step: 1 },
], steps: [] });
const rootsDown = await computeGroupLayout(rootGroups);
before(rootsDown.groups.z_first, rootsDown.groups.a_second, 'TB', '顶层默认按 groups 数组顺序');
before(rootsDown.groups.a_second, rootsDown.groups.m_later, 'TB', '顶层按最早 step');
checkGroups(rootGroups, rootsDown);
const rootsRight = await computeGroupLayout(validateLesson({ ...rootGroups, rootDirection: 'right' }));
before(rootsRight.groups.z_first, rootsRight.groups.a_second, 'LR', '显式 right 仍横排');
before(rootsRight.groups.a_second, rootsRight.groups.m_later, 'LR', '显式 right 按最早 step');
checkGroups(rootGroups, rootsRight);
const shiftedRoot = applyOps(rootGroups, [{ op: 'update', id: 'm_later', patch: { step: 1 } }]);
assert.notEqual(layoutKey(rootGroups), layoutKey(shiftedRoot), '改变顶层排序的组 step 应使缓存失效');

// 实际边方向优先：晚 step 的组指向早 step 的组时，不能用默认分行制造反向环。
const reversedSteps = validateLesson({ title: '反向依赖', nodes: [{ id: 'target', step: 1 }, { id: 'source', step: 3 }],
  edges: [{ id: 'actual', from: 'source', to: 'target', step: 3 }], groups: [
    { id: 'early_group', children: ['target'], step: 1 }, { id: 'late_group', children: ['source'], step: 3 },
  ], steps: [] });
const reversedLayout = await computeGroupLayout(reversedSteps);
before(reversedLayout.groups.late_group, reversedLayout.groups.early_group, 'TB', '无入边的源组应位于目标组上方');
before(reversedLayout.nodes.source, reversedLayout.nodes.target, 'TB', '真实边方向优先于默认分行');
checkGroups(reversedSteps, reversedLayout);

// 独立节点不应被排成极高的一列；子组和节点始终完整留在父组内。
const looseNodes = makeNodes('loose', undefined, 12).map(node => ({ ...node, step: 1 }));
const nested = validateLesson({ title: '嵌套', nodes: looseNodes, edges: [], groups: [
  { id: 'outer', children: ['left', 'right'], step: 1 },
  { id: 'left', children: looseNodes.slice(0, 6).map(n => n.id), step: 1 },
  { id: 'right', children: looseNodes.slice(6).map(n => n.id), step: 1 },
], steps: [] });
const nestedLayout = await computeGroupLayout(nested);
checkGroups(nested, nestedLayout);
const xPositions = new Set(looseNodes.map(n => nestedLayout.nodes[n.id].x));
assert.ok(xPositions.size > 1, '独立节点不能全部挤成一列');

// 校验和 push op：新增、修改、非法值都走同一规则。
let ops = applyOps({ title: '操作', nodes: [], edges: [], steps: [] }, [
  { op: 'add', diagram: { id: 'module', title: '模块图', direction: 'LR' } },
  { op: 'add', group: { id: 'g', diagram: 'module', children: [], direction: 'BT', step: 1 } },
]);
assert.equal(ops.diagrams[0].direction, 'LR');
assert.equal(ops.groups[0].direction, 'BT');
ops = applyOps(ops, [{ op: 'update', diagram: 'module', patch: { direction: 'RL' } }, { op: 'update', id: 'g', patch: { direction: 'TB' } }]);
assert.equal(ops.diagrams[0].direction, 'RL');
assert.equal(ops.groups[0].direction, 'TB');
directionError(() => validateLesson({ ...ops, diagrams: [{ id: 'module', title: '模块图', direction: 'up' }] }), 'module', 'up');
directionError(() => validateLesson({ ...ops, groups: [{ ...ops.groups[0], direction: null }] }), 'g', null);
directionError(() => applyOps(ops, [{ op: 'update', diagram: 'module', patch: { direction: 'sideways' } }]), 'module', 'sideways');
directionError(() => applyOps(ops, [{ op: 'update', id: 'g', patch: { direction: 17 } }]), 'g', 17);
directionError(() => applyOps(ops, [{ op: 'add', diagram: { id: 'bad', title: '坏图', direction: 'down' } }]), 'bad', 'down');
directionError(() => applyOps(ops, [{ op: 'add', group: { id: 'bad_group', children: [], direction: 'right' } }]), 'bad_group', 'right');

// 用户 id 可以与内部虚拟节点前缀相同，真实节点、组和边不能因此丢失。
function checkComplete(lesson, layout) {
  assert.deepEqual(Object.keys(layout.nodes).sort(), lesson.nodes.map(n => n.id).sort(), '所有真实节点均应保留');
  assert.deepEqual(Object.keys(layout.groups).sort(), (lesson.groups || []).map(g => g.id).sort(), '所有真实组均应保留');
  assert.deepEqual(Object.keys(layout.edges).sort(), lesson.edges.map(e => e.id).sort(), '所有真实边均应保留');
  for (const definition of lesson.edges) {
    const edge = layout.edges[definition.id];
    assert.ok(edge.points.length >= 2, `${definition.id} 边应完整`);
    assert.ok(onBorder(edge.points[0], layout.nodes[definition.from]), `${definition.id} 起点应贴源节点`);
    assert.ok(onBorder(edge.points.at(-1), layout.nodes[definition.to]), `${definition.id} 终点应贴目标节点`);
  }
  checkGroups(lesson, layout);
}
const reservedNodes = validateLesson({ title: '特殊节点名', nodes: [
  { id: '__root', step: 1 }, { id: '__example', step: 2 }, { id: '__layout:root', step: 3 }, { id: '__proto__', step: 4 }, { id: 'tail', step: 5 },
], edges: [{ id: 'first', from: '__root', to: '__example', step: 2 }, { id: 'next', from: '__example', to: '__layout:root', step: 3 },
  { id: 'third', from: '__layout:root', to: '__proto__', step: 4 }, { id: 'last', from: '__proto__', to: 'tail', step: 5 }], steps: [] });
checkComplete(reservedNodes, await computeGroupLayout(reservedNodes));
const reservedGroups = validateLesson({ title: '特殊组名', nodes: [{ id: 'n1', step: 1 }, { id: 'n2', step: 2 }],
  edges: [{ id: 'n1n2', from: 'n1', to: 'n2', step: 2 }], groups: [
    { id: '__root', children: ['__example'], step: 1 }, { id: '__example', children: ['__layout:root'], step: 1 },
    { id: '__layout:root', children: ['__proto__'], step: 1 }, { id: '__proto__', children: ['__i:e'], step: 1 },
    { id: '__i:e', children: ['n1', 'n2'], step: 1 },
  ], steps: [] });
checkComplete(reservedGroups, await computeGroupLayout(reservedGroups));
const reservedDummies = validateLesson({ title: '特殊哑节点名', nodes: [
  { id: 'source', step: 1 }, { id: '__o:edge', step: 1 }, { id: 'target', step: 2 }, { id: '__i:edge', step: 2 },
  { id: '__rootOrder:0', step: 1 },
], edges: [{ id: 'edge', from: 'source', to: 'target', step: 2 }, { id: '__proto__', from: 'source', to: 'target', step: 2 }], groups: [
  { id: 'from', children: ['source', '__o:edge'], step: 1 }, { id: 'to', children: ['target', '__i:edge'], step: 2 },
], steps: [] });
checkComplete(reservedDummies, await computeGroupLayout(reservedDummies));
// 回程边：c→a 不标 back 时 a 会被压到 c 下面；标了后 a 在上、c 在下，箭头仍从 c 出发指向 a。
{
  const mk = (back) => validateLesson({ title: '回程边', nodes: [{ id: 'a', step: 1 }, { id: 'b', step: 1 }, { id: 'c', step: 1 }],
    edges: [{ id: 'ab', from: 'a', to: 'b', step: 1 }, { id: 'ca', from: 'c', to: 'a', step: 1, ...(back === undefined ? {} : { back }) }],
    groups: [{ id: 'g', children: ['c', 'b', 'a'], step: 1 }], steps: [] });
  const plain = mk(), backed = mk(true);
  assert.equal(mk(false).edges[1].back, undefined, 'back:false 归一化为缺省');
  assert.notEqual(layoutKey(plain), layoutKey(backed), 'back 进缓存键');
  const L = await computeGroupLayout(backed);
  before(L.nodes.a, L.nodes.b, 'TB', '回程边不改前向顺序');
  before(L.nodes.a, L.nodes.c, 'TB', '回程边终点排在起点上方');
  const pts = L.edges.ca.points;
  assert.ok(onBorder(pts[0], L.nodes.c) && onBorder(pts.at(-1), L.nodes.a), `回程边折线从 from 到 to: ${JSON.stringify(pts)}`);
  checkComplete(backed, L);
  assert.throws(() => applyOps(plain, [{ op: 'update', id: 'ca', patch: { back: 'yes' } }]), /back 必须是 true\/false/);
}
console.log('通过：默认和按图/组方向、push 校验、缓存键、同层与顶层顺序、嵌套组边界');
