// 布线修正单测：node scripts/test-route.mjs
import assert from 'node:assert/strict';
import { fixRoutes, addBridges, segHitsRect } from '../src/lib/routeFix.ts';
const B = (x, y, w = 100, h = 60) => ({ x, y, width: w, height: h });
// A → C 直线穿过 B；组 G 与端点无关
const input = {
  nodes: { A: B(0, 0), B: B(300, 0), C: B(600, 0), D: B(300, 300) },
  groups: { G: { ...B(250, 250, 200, 160), depth: 1, pad: 10, titleH: 20, tsize: 14 } },
  edges: {
    e1: { points: [{ x: 100, y: 30 }, { x: 600, y: 30 }], x: 350, y: 30 },
    e2: { points: [{ x: 350, y: -200 }, { x: 350, y: 250 }], x: 350, y: 0 },
  },
};
const defs = [{ id: 'e1', from: 'A', to: 'C', label: '调用' }, { id: 'e2', from: 'X', to: 'Y' }];
const { edges, stats } = fixRoutes(input, defs, () => []);
assert.deepEqual(stats.rerouted, ['e1']);
const r = { x0: 300, y0: 0, x1: 400, y1: 60 };
for (let k = 1; k < edges.e1.points.length; k++) assert.ok(!segHitsRect(edges.e1.points[k - 1], edges.e1.points[k], r), 'e1 不再穿 B');
assert.ok(edges.e1.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
const square = { x0: 0, y0: 0, x1: 10, y1: 10 };
assert.ok(segHitsRect({ x: -5, y: 5 }, { x: 15, y: 5 }, square));
assert.ok(segHitsRect({ x: 5, y: -5 }, { x: 5, y: 15 }, square));
assert.ok(!segHitsRect({ x: -5, y: 0 }, { x: 15, y: 0 }, square), '沿外边界经过不穿入矩形');
assert.ok(!segHitsRect({ x: -5, y: 5 }, { x: 1, y: 5 }, square), '只接触内缩边界不算穿越');
assert.ok(segHitsRect({ x: 5, y: 5 }, { x: 5, y: 5 }, square), '位于内部的零长线段应命中');
const lab = { x0: edges.e1.x - 20, x1: edges.e1.x + 20, y0: edges.e1.y - 10, y1: edges.e1.y + 10 };
for (const n of Object.values(input.nodes)) assert.ok(!(lab.x0 < n.x + n.width && lab.x1 > n.x && lab.y0 < n.y + n.height && lab.y1 > n.y), '标签不压方块');
// 跳线：横线与竖线交叉 → 横线多出半圆点，端点不变
const br = addBridges(['h', 'v'], { h: { points: [{ x: 0, y: 100 }, { x: 200, y: 100 }] }, v: { points: [{ x: 100, y: 0 }, { x: 100, y: 200 }] } });
assert.equal(br.h.length, 2 + 7); assert.equal(br.v.length, 2);
assert.deepEqual(br.h[0], { x: 0, y: 100 }); assert.deepEqual(br.h.at(-1), { x: 200, y: 100 });
assert.ok(Math.min(...br.h.map(p => p.y)) < 100 - 6, '桥向上拱');

// A shifted endpoint initially points into its own node. The shortest path
// outside the group is invalid, even though there is room inside the group.
const enclosed = {
  nodes: { s: B(20, 20, 40, 30), t: B(240, 20, 40, 30), barrier: B(130, 10, 40, 135) },
  groups: { g: B(0, 0, 300, 200) },
  edges: { e: { points: [{ x: 40, y: 20 }, { x: 40, y: 160 }, { x: 260, y: 160 }, { x: 260, y: 50 }], x: 260, y: 160 } },
};
const confined = fixRoutes(enclosed, [{ id: 'e', from: 's', to: 't' }], () => ['g']);
assert.deepEqual(confined.stats.failed, []);
for (const p of confined.edges.e.points) assert.ok(p.x >= 0 && p.x <= 300 && p.y >= 0 && p.y <= 200, '连线必须留在共同父组');
for (const node of Object.values(enclosed.nodes)) {
  const rect = { x0: node.x, y0: node.y, x1: node.x + node.width, y1: node.y + node.height };
  for (let k = 1; k < confined.edges.e.points.length; k++)
    assert.ok(!segHitsRect(confined.edges.e.points[k - 1], confined.edges.e.points[k], rect), '连线不能穿起点、终点或障碍');
}
assert.deepEqual(fixRoutes(enclosed, [{ id: 'e', from: 's', to: 't' }], () => ['g']).edges, confined.edges, '重布必须确定');
console.log('test-route OK', JSON.stringify(stats));
