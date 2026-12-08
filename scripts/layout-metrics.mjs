// 只读测量 ELK 布局：node scripts/layout-metrics.mjs [/tmp/perf-session.json]
import { readFile } from 'node:fs/promises';
import { computeGroupLayout, textW } from '../src/lib/groupLayoutCore.ts';
import { diagramLesson, lessonDiagrams, validateLesson } from '../src/lib/lesson.mjs';
import { segHitsRect } from '../src/lib/routeFix.ts';
import { canvasLesson } from '../src/lib/noteRole.ts';

const input = JSON.parse(await readFile(process.argv[2] || '/tmp/perf-session.json', 'utf8'));
const lesson = validateLesson(input.lesson ?? input);
const round = (n, digits = 2) => Number(n.toFixed(digits));

for (const { id } of lessonDiagrams(lesson)) {
  const sub = canvasLesson(diagramLesson(lesson, id));
  const layout = await computeGroupLayout(sub);
  const parent = new Map();
  for (const group of sub.groups || []) for (const child of group.children) {
    if (!parent.has(child)) parent.set(child, group.id);
  }
  const ancestors = id => {
    const result = [];
    while (parent.has(id) && !result.includes(parent.get(id))) {
      id = parent.get(id);
      result.push(id);
    }
    return result;
  };
  const groups = Object.entries(layout.groups), nodes = Object.entries(layout.nodes);
  const boxes = [...nodes.map(([, box]) => box), ...groups.map(([, box]) => box)];
  const labels = [];
  const points = Object.values(layout.edges).flatMap(edge => edge.points);
  for (const edge of sub.edges) if (edge.label && layout.edges[edge.id]) {
    const { x, y } = layout.edges[edge.id], width = textW(edge.label);
    const box = { x: x - width / 2, y: y - 10, width, height: edge.label.split('\n').length * 20 };
    labels.push({ id: edge.id, ...box });
    boxes.push(box);
  }
  const xs = [...boxes.flatMap(b => [b.x, b.x + b.width]), ...points.map(p => p.x)];
  const ys = [...boxes.flatMap(b => [b.y, b.y + b.height]), ...points.map(p => p.y)];
  const width = xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
  const height = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
  const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width &&
    a.y < b.y + b.height && b.y < a.y + a.height;
  const contains = (outer, inner) => inner.x >= outer.x - 1e-6 && inner.y >= outer.y - 1e-6 &&
    inner.x + inner.width <= outer.x + outer.width + 1e-6 &&
    inner.y + inner.height <= outer.y + outer.height + 1e-6;
  const groupOverlaps = [];
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const [a, ab] = groups[i], [b, bb] = groups[j];
    if (!ancestors(a).includes(b) && !ancestors(b).includes(a) && overlaps(ab, bb)) groupOverlaps.push([a, b]);
  }
  let nodeOverlaps = 0;
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    if (overlaps(nodes[i][1], nodes[j][1])) nodeOverlaps++;
  }
  const labelBorderPairs = [];
  for (const label of labels) for (const [groupId, b] of groups) {
    const borders = [
      { x: b.x - 1, y: b.y - 1, width: b.width + 2, height: 2 },
      { x: b.x - 1, y: b.y + b.height - 1, width: b.width + 2, height: 2 },
      { x: b.x - 1, y: b.y - 1, width: 2, height: b.height + 2 },
      { x: b.x + b.width - 1, y: b.y - 1, width: 2, height: b.height + 2 },
    ];
    if (borders.some(border => overlaps(label, border))) labelBorderPairs.push([label.id, groupId]);
  }
  const nodesOutside = [], groupsOutside = [], groupIds = new Set((sub.groups || []).map(group => group.id));
  for (const group of sub.groups || []) for (const child of group.children) {
    const outer = layout.groups[group.id], inner = layout.nodes[child] || layout.groups[child];
    if (!outer || !inner || !contains(outer, inner)) {
      (groupIds.has(child) ? groupsOutside : nodesOutside).push([child, group.id]);
    }
  }
  const crossings = [];
  for (const edge of sub.edges) {
    const pts = layout.edges[edge.id]?.points || [];
    const allowed = new Set([...ancestors(edge.from), ...ancestors(edge.to)]);
    for (const [groupId, box] of groups) {
      if (allowed.has(groupId)) continue;
      const rect = { x0: box.x, y0: box.y, x1: box.x + box.width, y1: box.y + box.height };
      if (pts.some((point, i) => i > 0 && segHitsRect(pts[i - 1], point, rect, 2))) crossings.push([edge.id, groupId]);
    }
  }
  console.log(JSON.stringify({
    diagram: id, width: round(width), height: round(height), ratio: height ? round(width / height, 3) : null,
    maxGroupDepth: Math.max(0, ...groups.map(([groupId]) => ancestors(groupId).length + 1)),
    groupOverlaps: groupOverlaps.length, nodeOverlaps, nodesOutside: nodesOutside.length, groupsOutside: groupsOutside.length,
    groupCrossingEdges: new Set(crossings.map(([edgeId]) => edgeId)).size, groupCrossings: crossings.length,
    labelBorderEdges: new Set(labelBorderPairs.map(([edgeId]) => edgeId)).size, labelBorderPairs: labelBorderPairs.length,
    rerouted: layout.route?.rerouted.length ?? 0, routeFailed: layout.route?.failed.length ?? 0,
  }));
}
