import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOps, checkGlossary, checkTermLinks, parseTermLinks, termLinkErrors, validateLesson } from '../src/lib/lesson.mjs';
import { sessionResponse } from '../server/session-response.mjs';

const fixture = JSON.parse(await readFile(new URL('./fixtures/glossary.json', import.meta.url), 'utf8'));
const glossary = fixture.glossary;
const base = { title: '术语测试', nodes: [], edges: [], steps: [] };

assert.deepEqual(parseTermLinks('[A](term:spawn) [B][ref] <term:event_loop> `例子 [x](term:bad)`\n\n[ref]: term:constructor\n\n```\n[x](term:bad)\n```'), [
  { text: 'A', id: 'spawn' }, { text: 'B', id: 'constructor' }, { text: 'term:event_loop', id: 'event_loop' },
]);
assert.deepEqual(parseTermLinks('[空](term:) [编码](term:event%5Floop) [错误](term:%ZZ) [外链](https://example.com)'), [
  { text: '空', id: '' }, { text: '编码', id: 'event_loop' }, { text: '错误', id: '%ZZ' },
]);
assert.deepEqual(checkGlossary(glossary), glossary);
for (const bad of [null, [], 'x']) assert.throws(() => checkGlossary(bad), /glossary 必须是对象/);
for (const id of ['', 'Spawn', 'a.b', 'a b', '汉字']) {
  assert.throws(() => checkGlossary({ [id]: glossary.spawn }), /术语 id 不合法/);
}
for (const bad of [null, [], 'x', {}, { title: ' ', md: '正文' }, { title: '标题', md: '\n ' }, { title: 1, md: '正文' }]) {
  assert.throws(() => checkGlossary({ bad }), /glossary\.bad/);
}
assert.deepEqual(validateLesson({ ...base, glossary }).glossary, glossary);
assert.throws(() => validateLesson({ ...base, glossary: { Bad: glossary.spawn } }), /术语 id 不合法/);
assert.deepEqual(applyOps(base, [{ op: 'set', lesson: { glossary } }]).glossary, glossary);
assert.throws(() => applyOps(base, [{ op: 'set', lesson: { glossary: { bad: { title: 'x', md: '' } } } }]), /glossary\.bad\.md/);

const lesson = { ...base, glossary, steps: [
  { id: 1, narration: fixture.narration, points: [{ id: 'p1', text: fixture.pointText }] },
  { id: 2, narration: '[缺失](term:missing) [原型](term:toString)', points: [{ id: 'p2', text: '[空](term:)' }] },
] };
assert.deepEqual(termLinkErrors(lesson, [1]), []);
const errors = termLinkErrors(lesson);
assert.equal(errors.length, 3, '未知和空的术语引用都要报错');
assert.match(errors[0], /第 2 步 narration.*missing/);
assert.match(errors[1], /第 2 步 narration.*toString/);
assert.match(errors[2], /第 2 步子点 1（p2）text.*term: 后没有 id/);
assert.throws(() => checkTermLinks(lesson), /术语链接校验失败.*missing/);
assert.throws(() => checkTermLinks({ ...base, glossary, steps: [{ id: 1, narration: '[不存在][ref]\n\n[ref]: term:unlisted' }] }), /unlisted/);
assert.match(termLinkErrors({ ...lesson, steps: [], glossary: { spawn: { ...glossary.spawn, md: '[缺失](term:nope)' } } })[0], /术语 spawn 的 md.*nope/);
const response = sessionResponse({ sessionId: 'test', title: '测试', lesson });
assert.ok(response.linkErrors.some(error => error.includes('missing')), '磁盘直写的未知术语应出现在 linkErrors');
const protoKey = JSON.parse('{"__proto__":{"title":"原型名称","md":"解释"}}');
assert.deepEqual(termLinkErrors({ ...base, glossary: checkGlossary(protoKey), steps: [{ id: 1, narration: '[原型名称](term:__proto__)' }] }), []);

const dir = await mkdtemp(join(tmpdir(), 'turing-glossary-'));
process.env.RUN_DIR = dir;
process.env.TURING_CLOUD_SYNC = '0';
try {
  const { createSession, getCurrentSession, pushStep } = await import('../server/session.mjs');
  const created = await createSession('术语测试', { test: true });
  const path = join(dir, 'sessions', `${created.sessionId}.json`);
  const ops = [{ op: 'add', node: { id: 'station_002', label: '入口' } }];
  await pushStep({ narration: { title: '一', text: fixture.narration, points: [{ id: 'p1', title: '子点', text: fixture.pointText }] }, ops, glossary });
  let saved = await getCurrentSession();
  assert.equal(saved.test, true);
  assert.deepEqual(saved.lesson.glossary, glossary);
  const before = await readFile(path, 'utf8');
  await assert.rejects(() => pushStep({ narration: { title: '二', text: '[丢失](term:missing)' } }), /第 2 步 narration.*missing/);
  await assert.rejects(() => pushStep({ narration: { title: '二', text: '', points: [{ id: 'p', title: 'p', text: '[丢失](term:missing)' }] } }), /第 2 步子点 1（p）text.*missing/);
  await assert.rejects(() => pushStep({ narration: { title: '二', text: '' }, glossary: {} }), /第 1 步 narration.*spawn/);
  await assert.rejects(() => pushStep({ narration: { title: '二', text: '' }, glossary: { bad: { title: 'x', md: '' } } }), /glossary\.bad\.md/);
  await assert.rejects(() => pushStep({ narration: { title: '二', text: '' }, ops: [{ op: 'set', lesson: { glossary: {} } }] }), /第 1 步 narration.*spawn/);
  assert.equal(await readFile(path, 'utf8'), before, '无效的 push 不能写入会话');
  await pushStep({ narration: { title: '二', text: '[构造器](term:constructor)' }, ops: [{ op: 'set', lesson: { glossary } }] });
  saved = await getCurrentSession();
  assert.equal(saved.lesson.steps.length, 2);
  assert.deepEqual(saved.lesson.glossary, glossary);
  console.log('test-glossary OK：Markdown 解析、术语表结构、引用和 push 原子校验');
} finally {
  await rm(dir, { recursive: true, force: true });
}
