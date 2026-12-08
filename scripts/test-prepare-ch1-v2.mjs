import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prepare, verifyReadback } from './prepare-ch1-v2.mjs';
const [beforePath, draftPath] = process.argv.slice(2);
if (!!beforePath !== !!draftPath) throw Error('备份和改稿路径须同时提供');
let before, draft;
if (beforePath) {
  before = JSON.parse(await readFile(beforePath));
  draft = JSON.parse(await readFile(draftPath));
} else {
  // 合成公开测试数据，完整检查不依赖本机私有课程文件。
  before = JSON.parse(await readFile(new URL('./fixtures/e2e-lesson.json', import.meta.url)));
  const ids = ['point_01_02', 'point_01_03', 'point_01_04', 'point_01_05', 'point_01_06', 'point_01_07', 'point_01_08', 'point_01_09', 'point_01_10'];
  const text = '进程并行处理请求。结果交给下游。\n\n- 处理请求\n- 返回结果';
  const step = { ...before.lesson.steps[0], title: '处理请求', narration: text, gist: '处理请求',
    points: ids.map(id => ({ id, title: '处理请求', text, more: '处理过程见[出处](https://example.com/source)。', gist: '处理请求', focus: [] })) };
  before.lesson.steps[0] = step;
  before.steps = structuredClone(before.lesson.steps);
  before.lesson.glossary = {};
  draft = structuredClone(before);
  draft.lesson.steps[0].analysis = '处理过程见[出处](https://example.com/source)。';
  draft.lesson.steps[0].narration += '\n\n[TP](term:tp)、[PP](term:pp)、[DP](term:dp)。';
  draft.steps = structuredClone(draft.lesson.steps);
  draft.lesson.glossary = Object.fromEntries(['tp', 'pp', 'dp'].map(id => [id, { title: id.toUpperCase(), md: '并行方式。' }]));
}
const body = prepare(before, draft);
assert.deepEqual(Object.keys(body.glossary).sort(), Object.keys(draft.lesson.glossary).sort());
for (const id of ['tp', 'pp', 'dp']) assert.ok(body.glossary[id]?.title && body.glossary[id]?.md);
assert.equal(body.narration.analysis, draft.lesson.steps[0].analysis);
const old = before.lesson.steps;
const added = {id: old.length + 1, title: body.narration.title, narration: body.narration.text, analysis: body.narration.analysis, gist: body.narration.gist, points: body.narration.points, focus: body.focus, source: body.source, ...(body.kind ? {kind: body.kind} : {}), ...(body.diagram ? {diagram: body.diagram} : {})};
const after = structuredClone(before); after.lesson.steps.push(added); after.steps = structuredClone(after.lesson.steps); after.lesson.glossary = structuredClone(body.glossary);
assert.deepEqual(verifyReadback(before, body, after), []);
const corrupt = structuredClone(after); corrupt.lesson.steps[0].title = 'changed'; corrupt.steps = structuredClone(corrupt.lesson.steps);
assert.ok(verifyReadback(before, body, corrupt).includes('原有步骤发生变化'));
const altered = structuredClone(after); altered.lesson.title = 'changed'; assert.ok(verifyReadback(before, body, altered).includes('课程其他内容发生变化'));
delete after.lesson.glossary.tp; assert.ok(verifyReadback(before, body, after).includes('术语表不符'));
const bad = structuredClone(draft); delete bad.lesson.glossary.dp; assert.throws(() => prepare(before, bad));
console.log('prepare/readback 快测通过');
// Exercise the real push implementation in an isolated, test-marked session.
const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const dir = await mkdtemp(join(tmpdir(), 'ch1-v2-test-'));
try {
  process.env.RUN_DIR = dir;
  await mkdir(join(dir, 'sessions'));
  await writeFile(join(dir, 'current-session.json'), JSON.stringify({sessionId: before.sessionId}));
  await writeFile(join(dir, 'sessions', `${before.sessionId}.json`), JSON.stringify({sessionId: before.sessionId, title: before.title, updatedAt: before.updatedAt, lesson: before.lesson, test: true}));
  const { pushStep } = await import('../server/session.mjs');
  const result = await pushStep(body);
  const response = {ok: true, sessionId: result.session.sessionId, lesson: result.lesson, steps: result.lesson.steps};
  assert.deepEqual(verifyReadback(before, body, response), []);
  console.log('隔离测试会话真实 push 和读回字段通过');
} finally { await rm(dir, {recursive: true, force: true}); }
