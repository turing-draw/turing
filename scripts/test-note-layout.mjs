import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateLesson, diagramLesson, lessonDiagrams } from '../src/lib/lesson.mjs';
import { computeGroupLayout, layoutKey, textW } from '../src/lib/groupLayoutCore.ts';
import { canvasLesson } from '../src/lib/noteRole.ts';
import { segHitsRect } from '../src/lib/routeFix.ts';
import { buildNoteLayout, currentTakeaways, noteEdgeDirection, noteDisplayText } from '../src/lib/noteLayout.ts';
import { noteViewFixture } from './fixtures/note-view.mjs';

const fixture = noteViewFixture(JSON.parse(await readFile(new URL('./fixtures/e2e-lesson.json', import.meta.url), 'utf8')));
const lesson = validateLesson(fixture.lesson);
const before = JSON.stringify(lesson);
const productNote = { kind: 'takeaway', direction: 'outbound', text: '作者短句' };
assert.equal(noteDisplayText(productNote), '去程：作者短句');
assert.equal(noteDisplayText(productNote, 'en'), 'Outbound: 作者短句');
assert.equal(noteDisplayText({ ...productNote, text: '去程：作者原文' }, 'en'), '去程：作者原文');
// Expected Chinese results captured from origin/main c718dda0. Author wording
// must keep the same direction inference and prefix handling in either locale.
const directionCases = [
  { text: '内容', gist: 'Outbound: 作者总结', direction: 'unknown', display: '内容' },
  { text: 'Outbound: 请求', back: true, direction: 'return', display: '回程：Outbound: 请求' },
  { text: 'Return: 响应', direction: 'unknown', display: 'Return: 响应' },
  { text: '内容', gist: 'Return: 作者总结', direction: 'unknown', display: '内容' },
  { text: '内容', gist: 'Both ways: 作者总结', direction: 'unknown', display: '内容' },
  { text: '内容', gist: '去程请求', direction: 'outbound', display: '去程：内容' },
  { text: '内容', gist: ' 回程响应', direction: 'return', display: '回程：内容' },
  { text: '内容', gist: '去程：请求', back: true, direction: 'both', display: '双向：内容' },
  { text: '去程：作者原文', direction: 'outbound', display: '去程：作者原文' },
  { text: '回程: author text', direction: 'return', display: '回程: author text' },
  { text: '去程请求', direction: 'outbound', display: '去程：去程请求' },
  { text: '双向：作者原文', gist: '去程：请求', direction: 'outbound', display: '去程：双向：作者原文' },
  { text: '内容', gist: '去程：无关点', focus: ['other'], direction: 'unknown', display: '内容' },
  { text: '内容', gist: '回程：响应', back: true, seq: { n: 1, dir: '去程', label: '请求' }, direction: 'outbound', display: '去程：内容' },
];
for (const item of directionCases) {
  const edge = { id: 'e', takeaway: item.text, back: item.back, seq: item.seq };
  const sample = { steps: [{ points: [{ gist: item.gist, focus: item.focus ?? ['e'] }] }] };
  const direction = noteEdgeDirection(sample, edge);
  assert.equal(direction, item.direction, `${item.text} / ${item.gist}: main direction`);
  const note = { kind: 'takeaway', direction, text: item.text };
  assert.equal(noteDisplayText(note), item.display, 'default locale matches main');
  assert.equal(noteDisplayText(note, 'zh'), item.display, 'Chinese locale matches main');
}
for (const [text, expected] of [
  ['Outbound: author text', '去程：Outbound: author text'],
  ['Return: author text', '去程：Return: author text'],
  ['Both ways: author text', '去程：Both ways: author text'],
  ['双向：作者原文', '去程：双向：作者原文'],
  ['去程：作者原文', '去程：作者原文'],
  ['回程: author text', '回程: author text'],
]) assert.equal(noteDisplayText({ ...productNote, text }, 'zh'), expected, 'main prefix matching');
const counts = { step: 0, point: 0, takeaway: 0 };
const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const rect = b => ({ x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height });
const shared = { angle: 0, strokeWidth: 2, isDeleted: false };

for (const { id } of lessonDiagrams(lesson)) {
  const sub = canvasLesson(diagramLesson(lesson, id));
  const geometry = await computeGroupLayout(sub);
  const scene = [];
  for (const node of sub.nodes) scene.push({ ...shared, ...geometry.nodes[node.id], id: node.id, type: node.shape });
  for (const group of sub.groups || []) {
    const box = geometry.groups[group.id];
    scene.push({ ...shared, ...box, id: group.id, type: 'rectangle', customData: { dlGroup: true } });
    const titleY = box.y + Math.max(4, Math.round((box.pad + box.tsize + 16 - box.tsize * 1.25) / 2));
    scene.push({ ...shared, id: `${group.id}_title`, type: 'text', x: box.x + box.pad, y: titleY,
      width: textW(group.label || group.id, box.tsize), height: box.tsize * 1.25, customData: { dlOwner: group.id } });
  }
  for (const edge of sub.edges) {
    const route = geometry.edges[edge.id], first = route.points[0];
    scene.push({ ...shared, id: edge.id, type: 'arrow', x: first.x, y: first.y,
      width: Math.max(...route.points.map(p => p.x)) - Math.min(...route.points.map(p => p.x)),
      height: Math.max(...route.points.map(p => p.y)) - Math.min(...route.points.map(p => p.y)),
      points: route.points.map(point => [point.x - first.x, point.y - first.y]) });
    if (edge.label) scene.push({ ...shared, id: `${edge.id}_label`, type: 'text', x: route.x - textW(edge.label) / 2,
      y: route.y - 10, width: textW(edge.label), height: 20, customData: { dlOwner: edge.id } });
  }
  const started = performance.now();
  const result = buildNoteLayout(lesson, id, scene);
  const english = buildNoteLayout(lesson, id, scene, [], 'en');
  assert.equal(english.missing.length, 0, `${id}: English notes fit without covering lines`);
  assert.deepEqual(english.notes.map(note => [note.key, note.text]), result.notes.map(note => [note.key, note.text]), 'localization preserves authored note text');
  for (const note of english.notes) {
    assert.ok(!note.number?.includes('总图'), 'English overview numbers use the dictionary');
    for (const other of english.notes) if (note !== other) assert.ok(!overlap(note, other), `${id}: English notes overlap`);
  }
  assert.equal(result.missing.length, 0, `${id} 的要点和结论都应找到位置`);
  for (const note of result.notes) {
    counts[note.kind]++;
    for (const node of sub.nodes) assert.ok(!overlap(note, geometry.nodes[node.id]), `${note.key} 压住节点 ${node.id}`);
    for (const edge of sub.edges) {
      const points = geometry.edges[edge.id].points;
      assert.ok(!points.some((p, i) => i > 0 && segHitsRect(points[i - 1], p, rect(note), 0)), `${note.key} 压住连线 ${edge.id}`);
    }
  }
  for (let i = 0; i < result.notes.length; i++) for (let j = i + 1; j < result.notes.length; j++)
    assert.ok(!overlap(result.notes[i], result.notes[j]), `${result.notes[i].key} 和 ${result.notes[j].key} 重叠`);
  const groupNote = result.notes.find(note => note.owner === 'zone_014');
  if (groupNote) {
    const title = scene.find(item => item.id === 'zone_014_title');
    assert.ok(groupNote.y >= title.y + title.height, '组结论位于标题下方');
    assert.ok(groupNote.y + groupNote.height <= geometry.groups.zone_014.y + geometry.groups.zone_014.pad + geometry.groups.zone_014.titleH,
      '组结论留在布局预留的标题区域');
  }
  const nodeDistances = result.notes.filter(note => geometry.nodes[note.owner]).map(note => {
    const box = geometry.nodes[note.owner];
    const dx = Math.max(0, box.x - note.x - note.width, note.x - box.x - box.width);
    const dy = Math.max(0, box.y - note.y - note.height, note.y - box.y - box.height);
    return Math.round(Math.hypot(dx, dy));
  });
  assert.ok(Math.max(0, ...nodeDistances) <= 160, `${id} 的短句应留在关联节点附近`);
  const requests = sub.edges.slice(0, 3).map((edge, i) => ({ key: `track-test-${i}`, edge: edge.id, number: `1.${i + 1}`, text: '去程', direction: 'outbound' }));
  const withTracks = buildNoteLayout(lesson, id, scene, requests);
  const markers = withTracks.notes.filter(note => note.kind === 'track');
  assert.equal(markers.length, requests.length);
  for (const marker of markers) {
    for (const note of withTracks.notes) if (note !== marker) assert.ok(!overlap(marker, note), `${marker.key} 与笔记重叠`);
    for (const edge of sub.edges) {
      const points = geometry.edges[edge.id].points;
      assert.ok(!points.some((p, i) => i > 0 && segHitsRect(points[i - 1], p, rect(marker), 0)), `${marker.key} 压住连线`);
    }
  }
  console.log(`${id}: 节点旁短句最远间距 ${Math.max(0, ...nodeDistances)}`);
  console.log(`${id}: ${result.notes.length} 条笔记，避线计算 ${Math.round(performance.now() - started)}ms`);
}
assert.deepEqual(counts, { step: 17, point: 90, takeaway: 11 });
assert.equal(noteEdgeDirection(lesson, lesson.edges.find(edge => edge.id === 'link_001')), 'outbound');
assert.equal(noteEdgeDirection(lesson, lesson.edges.find(edge => edge.id === 'link_007')), 'return');
const focused = structuredClone(lesson);
focused.steps[0].focus = ['zone_014', 'link_007'];
focused.steps[0].points = [{ id: 'p', title: '点', text: '', focus: ['link_001'] }];
assert.deepEqual(currentTakeaways(focused, 'module', 1, null).map(item => item.id).sort(), ['link_007', 'zone_014']);
assert.deepEqual(currentTakeaways(focused, 'module', 1, 'p').map(item => item.id), ['link_001']);
const withoutGroupNote = structuredClone(lesson);
delete withoutGroupNote.groups.find(group => group.id === 'zone_014').takeaway;
assert.notEqual(layoutKey(withoutGroupNote, 'module'), layoutKey(lesson, 'module'), '组标题区改变必须更新布局缓存');
assert.equal(JSON.stringify(lesson), before, '布局不能改写课程');
console.log('PASS note layout: 17 chapter gists, 90 point gists, 11 takeaways; no note overlaps or covered lines');
