// Nested groups, changed directions and dense cross-group edges exercise group ports.
import assert from 'node:assert/strict';
import { computeGroupLayout } from '../src/lib/groupLayoutCore.ts';
import { validateLesson } from '../src/lib/lesson.mjs';
import { segHitsRect } from '../src/lib/routeFix.ts';

let state = 87113;
const random = n => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return (state >>> 8) % n; };
const dirs = ['TB', 'LR', 'BT', 'RL'];
function lessonForTrial(trial) {
  const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, label: '节点' + '长'.repeat(random(16)), step: i + 1 }));
  const groups = [
    { id: 'g0', children: ['h0', 'n3'], step: 1, band: random(2), direction: dirs[random(4)] },
    { id: 'h0', children: ['n0', 'n1', 'n2'], step: 1, direction: dirs[random(4)] },
    { id: 'g1', children: ['n4', 'n5', 'n6'], step: 4, band: 1 + random(2), direction: dirs[random(4)] },
    { id: 'g2', children: ['n7', 'n8', 'n9'], step: 7, band: 2 + random(2), direction: dirs[random(4)] },
  ];
  const edges = [
    { from: 'n10', to: 'n0' }, { from: 'n1', to: 'n4' }, { from: 'n5', to: 'n7' },
    { from: 'n8', to: 'n11' }, { from: 'n2', to: 'n3' }, { from: 'n0', to: 'n1' },
    { from: 'n4', to: 'n5' }, { from: 'n7', to: 'n8' },
  ].map((edge, i) => ({ ...edge, id: `e${i}`, step: i + 1 }));
  for (let i = 8; i < 44; i++) {
    const from = random(12), to = random(11);
    edges.push({ id: `extra${i}`, from: `n${from}`, to: `n${to >= from ? to + 1 : to}`, step: 12 });
  }
  return validateLesson({ title: `ports-${trial}`, direction: dirs[random(4)], rootDirection: random(2) ? 'right' : 'down', nodes, groups, edges, steps: [] });
}
const inside = (p, b) => p.x >= b.x - 0.5 && p.x <= b.x + b.width + 0.5 && p.y >= b.y - 0.5 && p.y <= b.y + b.height + 0.5;
const onBorder = (p, b) => inside(p, b) && (Math.abs(p.x - b.x) < 0.5 || Math.abs(p.x - b.x - b.width) < 0.5 || Math.abs(p.y - b.y) < 0.5 || Math.abs(p.y - b.y - b.height) < 0.5);
const rect = b => ({ x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height });
const overlap = (a, b) => a.x < b.x + b.width - 0.01 && a.x + a.width > b.x + 0.01 && a.y < b.y + b.height - 0.01 && a.y + a.height > b.y + 0.01;

function check(lesson, layout) {
  const parents = new Map();
  for (const g of lesson.groups) for (const child of g.children) parents.set(child, g.id);
  const ancestors = id => { const out = []; while (parents.has(id)) { id = parents.get(id); out.push(id); } return out; };
  for (const group of lesson.groups) {
    const outer = layout.groups[group.id];
    for (const child of group.children) {
      const inner = layout.groups[child] || layout.nodes[child];
      assert.ok(inside({ x: inner.x, y: inner.y }, outer) && inside({ x: inner.x + inner.width, y: inner.y + inner.height }, outer), `${child} must stay inside ${group.id}`);
    }
  }
  const boxes = Object.entries(layout.nodes);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++)
    assert.ok(!overlap(boxes[i][1], boxes[j][1]), `${boxes[i][0]} and ${boxes[j][0]} overlap`);
  for (const e of lesson.edges) {
    const pts = layout.edges[e.id].points, from = layout.nodes[e.from], to = layout.nodes[e.to];
    assert.ok(onBorder(pts[0], from) && onBorder(pts.at(-1), to), `${e.id} must connect to its nodes`);
    const af = ancestors(e.from), at = ancestors(e.to);
    for (const group of af.filter(id => at.includes(id))) assert.ok(pts.every(p => inside(p, layout.groups[group])), `${e.id} left shared group ${group}`);
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      assert.ok(Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5, `${e.id} is not orthogonal`);
      for (const [id, node] of boxes) assert.ok(!segHitsRect(a, b, rect(node)), `${e.id} crosses node ${id}`);
      for (const [id, group] of Object.entries(layout.groups)) if (!af.includes(id) && !at.includes(id))
        assert.ok(!segHitsRect(a, b, rect(group), 2), `${e.id} crosses unrelated group ${id}`);
    }
  }
  assert.deepEqual(layout.route.failed, []);
}

for (let trial = 0; trial <= 19; trial++) {
  const lesson = lessonForTrial(trial);
  if (![6, 7, 19].includes(trial)) continue;
  const layout = await computeGroupLayout(lesson);
  check(lesson, layout);
  if (trial === 19) assert.deepEqual(await computeGroupLayout(lesson), layout, 'same input must produce identical geometry');
}
console.log('PASS layout ports: dense cross-group edges, endpoint attachment, orthogonality, obstacles and group containment');
