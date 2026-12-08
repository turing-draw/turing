import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPoints, nodeLinkErrors, pointContent, sanitizePoints, validateLesson } from '../src/lib/lesson.mjs';
import { splitLesson } from './split-diagrams.mjs';

const split = text => pointContent({ text });
assert.deepEqual(split('主线\n---补充---\n**原因**\n\n例外'), { text: '主线', more: '**原因**\n\n例外' });
assert.deepEqual(split('主线\r\n  ---补充--- \r\n说明'), { text: '主线', more: '说明' });
assert.deepEqual(split('---补充---\n说明'), { text: '', more: '说明' });
assert.deepEqual(split('主线\n---补充---\n  \n'), { text: '主线', more: undefined });
assert.deepEqual(split('主线\n---补充---\n一\n---补充---\n二'), { text: '主线', more: '一\n---补充---\n二' });
assert.deepEqual(split('正文里的 ---补充--- 不是分隔线'), { text: '正文里的 ---补充--- 不是分隔线', more: undefined });
assert.deepEqual(split('只有正文'), { text: '只有正文', more: undefined });

const original = { id: 'p', title: '要点', text: '主线\n---补充---\n旧说明', more: '**新说明**' };
assert.deepEqual(pointContent(original), { text: '主线', more: '**新说明**' });
assert.deepEqual(pointContent({ ...original, more: '' }), { text: '主线', more: undefined });
assert.deepEqual(pointContent({ ...original, more: ' \n' }), { text: '主线', more: undefined });
assert.equal(original.text, '主线\n---补充---\n旧说明', '展示解析不能改写课程原文');
assert.equal(checkPoints([original])[0].more, '**新说明**');
assert.equal(checkPoints([{ ...original, more: '' }])[0].more, '', '空字符串仍是显式字段');
assert.equal(checkPoints([{ ...original, more: null }])[0].more, undefined);
assert.throws(() => checkPoints([{ ...original, more: 12 }]), /points\[0\]\.more 必须是字符串/);
assert.equal(sanitizePoints([original])[0].more, '**新说明**');
assert.equal(sanitizePoints([{ ...original, more: 12 }])[0].more, undefined, '旧磁盘数据忽略非法字段');
const disk = validateLesson({ title: '旧课', nodes: [], edges: [], steps: [{ id: 1, analysis: '步骤分析', points: [original] }] });
assert.equal(disk.steps[0].analysis, '步骤分析');
assert.equal(disk.steps[0].points[0].more, '**新说明**');
assert.equal(disk.steps[0].points[0].text, original.text);

const linkLesson = { nodes: [{ id: 'known' }], edges: [], steps: [{ id: 1, points: [
  { id: 'p', text: '正文', more: '[坏链接](node:missing)' },
] }] };
assert.match(nodeLinkErrors(linkLesson)[0], /子点 1（p）more.*missing/);
const splitInput = {
  title: '拆图',
  nodes: [{ id: 'a', label: 'A', step: 1 }, { id: 'b', label: 'B', step: 2 }],
  edges: [{ id: 'cross', from: 'a', to: 'b', step: 2 }],
  steps: [{ id: 1, title: '模块', kind: 'module', points: [{ id: 'p', title: '位置', text: '正文', more: '[跨图](node:cross) [保留](node:a)' }] },
    { id: 2, title: '链路', kind: 'detail' }],
};
const divided = splitLesson(splitInput);
assert.equal(divided.lesson.steps[0].points[0].more, '跨图 [保留](node:a)', '拆图时补充里的失效链接也要降级');
assert.match(divided.report, /降级为纯文本的 node: 链接：1 处/);

const temp = await mkdtemp(join(tmpdir(), 'point-more-session-'));
try {
  process.env.RUN_DIR = temp;
  process.env.TURING_CLOUD_SYNC = '0';
  const { createSession, getCurrentSession, pushStep, saveSession } = await import('../server/session.mjs');
  await createSession('补充字段测试', { test: true });
  await pushStep({ narration: { title: '第一步', text: '导语', analysis: '步骤分析', points: [
    { id: 'explicit', title: '显式', text: '主线', more: '**说明** [节点](node:known)' },
    { id: 'legacy', title: '旧格式', text: '主线\n---补充---\n旧说明' },
    { id: 'plain', title: '无补充', text: '正文' },
  ] }, ops: [{ op: 'add', node: { id: 'known', label: '节点' } }] });
  const saved = await getCurrentSession();
  assert.equal(saved.test, true);
  assert.equal(saved.lesson.steps[0].analysis, '步骤分析');
  saved.lesson.steps[0].analysis = '原位更新后的分析';
  await saveSession(saved);
  const { sessionResponse } = await import('../server/session-response.mjs');
  const updated = sessionResponse(await getCurrentSession());
  assert.equal(updated.lesson.steps[0].analysis, '原位更新后的分析', '原位更新经会话响应保留分析');
  await pushStep({ narration: { title: '追加步骤', text: '', analysis: '追加分析' }, ops: [{ op: 'add', node: { id: 'next', label: '新节点' } }] });
  const appended = sessionResponse(await getCurrentSession());
  assert.equal(appended.lesson.steps[0].analysis, '原位更新后的分析', '追加不覆盖已有分析');
  assert.equal(appended.lesson.steps[1].analysis, '追加分析', '追加步骤保存分析');
  await assert.rejects(() => pushStep({ narration: { title: '非法分析', text: '', analysis: 12 }, ops: [] }), /narration.analysis/);
  assert.equal(saved.lesson.steps[0].points[0].more, '**说明** [节点](node:known)');
  assert.equal(saved.lesson.steps[0].points[1].text, '主线\n---补充---\n旧说明');
  assert.equal(saved.lesson.steps[0].points[2].more, undefined);
  await assert.rejects(() => pushStep({ narration: { title: '非法类型', text: '', points: [{ id: 'p', title: '点', more: {} }] }, ops: [] }), /points\[0\]\.more/);
  await assert.rejects(() => pushStep({ narration: { title: '非法链接', text: '', points: [{ id: 'p', title: '点', more: '[坏](node:missing)' }] }, ops: [] }), /子点 1（p）more.*missing/);
  assert.equal((await getCurrentSession()).lesson.steps.length, 2, '非法 push 不能写入');
} finally {
  await rm(temp, { recursive: true, force: true });
}
console.log('PASS point-more: 字段校验、解析、链接与隔离会话 push');
