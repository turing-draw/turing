import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { auditCopy, auditCompletion, countQuestions } from './verify-ch1-copy.mjs';

const ids = ['point_01_02', 'point_01_03', 'point_01_04', 'point_01_05', 'point_01_06',
  'point_01_07', 'point_01_08', 'point_01_09', 'point_01_10'];
const facts = '请求进入队列。线程接收请求。\n\n- **输入**：接收请求。\n- **交接**：放入队列。';
const points = ids.map(id => ({
  id, title: '请求进入队列', text: facts, gist: '队列接收请求。', focus: ['node-a'],
  more: '拆分让工作重叠。[源码](https://github.com/example-org/workshop/blob/a1b2c3d/examples/workshop/desk.ts#L12-L16)。',
}));
points[0].text = facts.replace('线程接收请求。', '拆分进程使工作重叠。');
points[1].text += '\n\n[入口](node:node-a)。';
const step = { id: 1, title: '请求进入队列', narration: facts, gist: '队列接收请求。', points };
const source = { lesson: { glossary: {}, steps: [step], nodes: [{ id: 'node-a', refs: ['example'] }] }, steps: [structuredClone(step)] };
const result = structuredClone(source);
for (const s of [result.lesson.steps[0], result.steps[0]]) {
  s.narration += '\n\n[TP](term:tp)、[PP](term:pp)、[DP](term:dp)。';
}
assert.deepEqual(auditCopy(source, result).errors, []);
assert.deepEqual(auditCopy(source, result).missingTerms, ['dp', 'pp', 'tp']);
const completed = structuredClone(result);
for (const id of ['tp', 'pp', 'dp']) completed.lesson.glossary[id] = { title: id, md: '释义' };
for (const s of [completed.lesson.steps[0], completed.steps[0]]) s.analysis = '进程分工有交接成本。[来源](https://example.com/source)。';
assert.deepEqual(auditCopy(source, completed).errors, []);
assert.deepEqual(auditCopy(source, completed).missingTerms, []);
assert.deepEqual(auditCompletion(source, completed).errors, []);
const noAnalysis = structuredClone(completed);
for (const s of [noAnalysis.lesson.steps[0], noAnalysis.steps[0]]) delete s.analysis;
assert(auditCompletion(source, noAnalysis).errors.some(x => x.includes('缺少 analysis')));
for (const id of ['tp', 'pp', 'dp']) {
  const missing = structuredClone(completed);
  delete missing.lesson.glossary[id];
  assert(auditCompletion(source, missing).errors.some(x => x.includes(`缺少术语 ${id}`)));
}
for (const invalid of ['', 42, '缺少出处。', '有出处。[来源](https://example.com)\n\n第二段。']) {
  const broken = structuredClone(completed);
  for (const s of [broken.lesson.steps[0], broken.steps[0]]) s.analysis = invalid;
  assert(auditCopy(source, broken).errors.some(x => x.includes('导语分析')));
}

function mutateBoth(change) {
  const copy = structuredClone(result);
  change(copy.lesson.steps[0]);
  change(copy.steps[0]);
  return copy;
}
assert(auditCopy(source, mutateBoth(s => { s.points[1].focus = ['other']; })).errors.some(x => x.includes('文字以外')));
assert(auditCopy(source, mutateBoth(s => { s.points[1].text = s.points[1].text.replace('(node:node-a)', '(node:other)'); })).errors.some(x => x.includes('链接')));
assert(auditCopy(source, mutateBoth(s => { s.points[1].more = ''; })).errors.some(x => x.includes('分析')));
assert(auditCopy(source, mutateBoth(s => { s.points[1].text += '\n\n这里怎么处理？'; })).errors.some(x => x.includes('设问')));
assert(auditCopy(source, mutateBoth(s => { s.points[1].text += '\n\n使用 UnknownClass。'; })).errors.some(x => x.includes('英文名')));
assert(auditCopy(source, mutateBoth(s => { s.points[1].gist = '这个过长的要点将超过接口规定的二十个字符上限'; })).errors.some(x => x.includes('20 字')));
assert(auditCopy(source, mutateBoth(s => { s.points[1].text += '\n\n[缺失术语](term:missing)。'; })).errors.some(x => x.includes('内部引用')));
assert(auditCopy(source, mutateBoth(s => { s.narration += '\n\n[多余节点](node:tp)。'; })).errors.some(x => x.includes('内部引用')));
const mismatched = structuredClone(result);
mismatched.steps[0].points[0].focus = [];
assert(auditCopy(source, mismatched).errors.some(x => x.includes('两份步骤')));
const example = structuredClone(step);
example.points[1].text += '示例请求是「图里有什么？」。';
assert.equal(countQuestions(example), 0);
example.points[1].text += '为什么拆开？';
assert.equal(countQuestions(example), 1);

// Exercise the actual merge entry point with synthetic data, including rejection
// before any output is written when a shard changes a protected reference.
const temp = await mkdtemp(join(tmpdir(), 'turing-ch1-copy-'));
try {
  const input = join(temp, 'source.json');
  const shards = [join(temp, 'w1.json'), join(temp, 'w2.json')];
  const out = join(temp, 'out');
  const rewrittenStep = result.lesson.steps[0];
  const cards = [{ id: '1', title: rewrittenStep.title, narration: rewrittenStep.narration, gist: rewrittenStep.gist },
    ...rewrittenStep.points.map(({ id, title, text, more, gist }) => ({ id, title, text, more, gist }))];
  await writeFile(input, JSON.stringify(source));
  await writeFile(shards[0], JSON.stringify({ status: 'PASS', cards: cards.slice(0, 5) }));
  await writeFile(shards[1], JSON.stringify({ status: 'PASS', cards: cards.slice(5) }));
  const assembler = fileURLToPath(new URL('./assemble-ch1-copy.mjs', import.meta.url));
  const run = destination => spawnSync(process.execPath, [assembler, input, destination, ...shards], { encoding: 'utf8' });
  const ok = run(out);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(out, 'ch1-copy-rewrite-v2.json'), 'utf8')), result);
  assert.match(await readFile(join(out, 'ch1-copy-missing-terms.md'), 'utf8'), /term|导语引用/);
  const broken = structuredClone(cards.slice(0, 5));
  broken[2].text = broken[2].text.replace('(node:node-a)', '(node:other)');
  await writeFile(shards[0], JSON.stringify({ status: 'PASS', cards: broken }));
  const badOut = join(temp, 'invalid');
  assert.notEqual(run(badOut).status, 0, '错误链接必须阻止生成');
  await assert.rejects(readFile(join(badOut, 'ch1-copy-rewrite-v2.json')));
} finally {
  await rm(temp, { recursive: true, force: true });
}
console.log('PASS 第一章文案结构、链接、分析和坏稿拦截');
