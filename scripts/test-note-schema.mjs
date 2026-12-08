import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyOps, checkEdgeSeq, checkNoteText, checkPoints, validateLesson } from '../src/lib/lesson.mjs';
import { noteViewFixture } from './fixtures/note-view.mjs';

const original = {
  title: '笔记', nodes: [{ id: 'a', label: 'A', takeaway: ' 节点结论 ' }, { id: 'b', label: 'B' }],
  edges: [{ id: 'ab', from: 'a', to: 'b', takeaway: '连线结论' }],
  groups: [{ id: 'g', label: '进程', children: ['a', 'b'], takeaway: '组的结论' }],
  steps: [{ id: 1, title: '第一章', narration: '', gist: ' 章节要点 ', focus: ['a'],
    points: [{ id: 'p', title: '子点', text: '', focus: ['a'], gist: '子点要点' }] }],
};
const lesson = validateLesson(original);
assert.equal(lesson.steps[0].gist, ' 章节要点 ', '读取时原样保留旧章节要点');
assert.equal(lesson.steps[0].points[0].gist, '子点要点');
const both = checkPoints([{ id: 'both', title: '子点', text: '主线', more: '**补充**', gist: '一句要点' }])[0];
assert.equal(both.gist, '一句要点');
assert.equal(both.more, '**补充**', '子点补充和笔记要点可同时保存');
assert.equal(lesson.nodes[0].takeaway, '节点结论');
assert.equal(lesson.edges[0].takeaway, '连线结论');
assert.equal(lesson.groups[0].takeaway, '组的结论');
assert.equal(original.nodes[0].takeaway, ' 节点结论 ', '清洗不能修改输入');
assert.equal(validateLesson(lesson).steps[0].points[0].gist, '子点要点', '重复读取不能丢要点');
assert.equal(applyOps(lesson, [{ op: 'update', id: 'a', patch: { label: '新名称' } }]).steps[0].gist, ' 章节要点 ');
assert.equal(applyOps(lesson, [{ op: 'update', id: 'g', patch: { takeaway: null } }]).groups[0].takeaway, undefined);
assert.throws(() => applyOps(lesson, [
  { op: 'update', id: 'a', patch: { takeaway: '字'.repeat(13) } },
  { op: 'update', id: 'a', patch: { takeaway: '修复' } },
]), /takeaway.*12/, '同批后续修正不能掩盖非法输入');
assert.throws(() => applyOps(lesson, [{ op: 'add', node: { id: 'c', takeaway: '字'.repeat(13) } }]), /takeaway.*12/);
assert.equal(checkNoteText('😀'.repeat(20), 20, 'gist'), '😀'.repeat(20), '按 Unicode 字符而非 UTF-16 单元计数');
for (const invalid of ['字'.repeat(21), '两行\n文本', 10, {}]) {
  assert.throws(() => checkPoints([{ id: 'p', title: '点', gist: invalid }]), /gist/);
}
const old = validateLesson({ ...original, nodes: [{ id: 'a', takeaway: '字'.repeat(13) }, { id: 'b' }],
  steps: [{ id: 1, gist: '字'.repeat(21), points: [{ id: 'p', title: '点', gist: '多行\n要点' }] }] });
assert.equal(old.nodes[0].takeaway, undefined, '旧磁盘数据的非法可选字段不阻止读取');
assert.equal(old.steps[0].gist, '字'.repeat(21), '读取时保留旧章节要点');
assert.equal(old.steps[0].points[0].gist, '多行\n要点', '读取时保留旧子点要点');
const seq = { n: 3, dir: '回程', label: ' نتيجة الطلب ' };
const withSeq = applyOps(lesson, [{ op: 'update', id: 'ab', patch: { seq } }]);
assert.deepEqual(withSeq.edges[0].seq, { n: 3, dir: '回程', label: 'نتيجة الطلب' });
assert.equal(seq.label, ' نتيجة الطلب ', '清洗序号不能修改调用方的数据');
assert.deepEqual(validateLesson(JSON.parse(JSON.stringify(withSeq))).edges[0].seq, withSeq.edges[0].seq, '序号可读写和重复读取');
assert.deepEqual(applyOps(withSeq, [{ op: 'update', id: 'ab', patch: { label: '其他标签' } }]).edges[0].seq, withSeq.edges[0].seq);
assert.equal(applyOps(withSeq, [{ op: 'update', id: 'ab', patch: { seq: null } }]).edges[0].seq, undefined, 'null 清除序号');
assert.equal(validateLesson(original).edges[0].seq, undefined, '旧课程无需序号');
for (const invalid of [0, [], {}, { n: 0, dir: '去程', label: '交接' }, { n: 1.5, dir: '去程', label: '交接' },
  { n: Number.MAX_SAFE_INTEGER + 1, dir: '去程', label: '交接' }, { n: '1', dir: '去程', label: '交接' },
  { n: 1, dir: 'return', label: '交接' }, { n: 1, dir: '回程', label: '' }, { n: 1, dir: '回程', label: '两行\n说明' },
  { n: 1, dir: '回程', label: '字'.repeat(121) }, { n: 1, dir: '回程', label: '说明', extra: true }]) {
  assert.throws(() => checkEdgeSeq(invalid), /seq/, '无效 seq 必须报错');
  assert.throws(() => applyOps(lesson, [{ op: 'update', id: 'ab', patch: { seq: invalid } },
    { op: 'update', id: 'ab', patch: { seq: { n: 1, dir: '去程', label: '修正' } } }]), /seq/, '后续修正不能掩盖非法操作');
  const legacy = structuredClone(original); legacy.edges[0].seq = invalid;
  assert.deepEqual(validateLesson(legacy).edges[0].seq, typeof invalid === 'number' ? invalid : undefined, '旧数字序号保留，其余无效序号不阻止读取');
}
assert.equal(checkEdgeSeq({ n: 1, dir: '去程', label: '😀'.repeat(120) }).label.length, 240, '按 Unicode 字符计数');
assert.throws(() => applyOps(lesson, [{ op: 'update', id: 'a', patch: { seq } }]), /seq.*边/);
assert.throws(() => applyOps(lesson, [{ op: 'add', group: { id: 'new', children: ['a'], seq } }]), /seq.*边/);
assert.throws(() => applyOps(lesson, [{ op: 'add', edge: { id: 'bad', from: 'a', to: 'b', seq: {} } },
  { op: 'remove', id: 'bad' }]), /seq/, '先增加非法边再删除仍应拒绝');
const noteContent = JSON.parse(await readFile(new URL('./fixtures/note-content.json', import.meta.url), 'utf8'));
const fixture = noteViewFixture(JSON.parse(await readFile(new URL('./fixtures/e2e-lesson.json', import.meta.url), 'utf8')));
const firstChapter = validateLesson(fixture.lesson);
assert.equal(firstChapter.steps.filter(step => step.gist).length, 17);
assert.equal(firstChapter.steps.flatMap(step => step.points || []).filter(point => point.gist).length, 90);
assert.equal(firstChapter.steps[0].points.length, 7);
assert.equal(firstChapter.steps[0].points[2].id, 'point_01_06', '重写稿的子点顺序不能混入旧稿');
assert.equal([...firstChapter.nodes, ...firstChapter.edges, ...firstChapter.groups].filter(item => item.takeaway).length, 11);
assert.equal(firstChapter.groups.find(group => group.id === 'zone_014').takeaway, noteContent.takeaways.find(item => item.id === 'zone_014').takeaway);
console.log('PASS note schema: round trip, Unicode length, strict push operations and old data');
