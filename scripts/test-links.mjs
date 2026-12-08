// 讲解内链接 [文字](node:id) 单测：node scripts/test-links.mjs（RUN_DIR 指到临时目录，不碰真实会话）
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.RUN_DIR = mkdtempSync(join(tmpdir(), 'dl-links-'));
const { parseNodeLinks, nodeLinkErrors, checkNodeLinks } = await import('../src/lib/lesson.mjs');
const { createSession, pushStep, getCurrentSession } = await import('../server/session.mjs');
// 解析：单 id / 多 id / 空格 / 普通链接不算
assert.deepEqual(parseNodeLinks('看 [A](node:a) 和 [AB](node:a,b) 以及 [有空格不算](node:a, b) [官网](https://x.com)'), [{ text: 'A', ids: ['a'] }, { text: 'AB', ids: ['a', 'b'] }]);
assert.deepEqual(parseNodeLinks('[空](node:)'), [{ text: '空', ids: [] }]);
const lesson = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ id: 'e1' }], groups: [{ id: 'g1' }],
  steps: [{ id: 1, narration: '[A](node:a) [边](node:e1) [组](node:g1,b)', points: [{ id: 'p1', text: '[坏](node:zz,a)' }] }, { id: 2, narration: '[空](node:)' }] };
const errs = nodeLinkErrors(lesson);
assert.equal(errs.length, 2);
assert.match(errs[0], /第 1 步子点 1（p1）text 的链接「坏」引用了不存在的 id：zz/);
assert.match(errs[1], /第 2 步 narration 的链接「空」node: 后没有 id/);
assert.deepEqual(nodeLinkErrors(lesson, [1]).length, 1);
assert.throws(() => checkNodeLinks(lesson), /讲解链接校验失败/);
// push：已知 id 通过；未知 id 拒绝且不写盘
await createSession('链接测试', { test: true });
const ops = [{ op: 'add', node: { id: 'n1', label: 'N1' } }, { op: 'add', node: { id: 'n2', label: 'N2' } }, { op: 'add', edge: { id: 'e_1', from: 'n1', to: 'n2' } }];
await pushStep({ narration: { title: '一', text: '从 [N1](node:n1) 到 [两端](node:n1,n2)，经 [边](node:e_1)' }, ops });
let s = await getCurrentSession(); assert.equal(s.lesson.steps.length, 1);
await assert.rejects(() => pushStep({ narration: { title: '二', text: '看 [不存在](node:ghost)' }, ops: [] }), /第 2 步 narration 的链接「不存在」引用了不存在的 id：ghost/);
await assert.rejects(() => pushStep({ narration: { title: '二', text: 'ok', points: [{ id: 'q1', title: 'q', text: '[x](node:n1,nope)' }] }, ops: [] }), /第 2 步子点 1（q1）text.*nope/);
s = await getCurrentSession(); assert.equal(s.lesson.steps.length, 1, '失败的 push 不写盘');
await pushStep({ narration: { title: '二', text: '普通链接 [文档](https://example.com) 不受影响' }, ops: [] });
s = await getCurrentSession(); assert.equal(s.lesson.steps.length, 2);
// —— kind / role ——
const L2 = await import('../src/lib/lesson.mjs');
assert.equal(L2.stepKind({ title: '总图 ① 两个进程' }), 'module');
assert.equal(L2.stepKind({ title: '细节 0 · 启动' }), 'detail');
assert.equal(L2.stepKind({ title: '随便' }), 'detail');
assert.equal(L2.stepKind({ title: '总图 ①', kind: 'detail' }), 'detail');
assert.equal(L2.stepKind({ title: 'API Server 模块图' }), 'module');
assert.equal(L2.isOverviewPoint({ title: '模块图位置' }), true);
assert.equal(L2.displayTitle('模块图 2 · 引擎'), '引擎');
assert.equal(L2.displayTitle('链路图 3：请求'), '请求');
assert.equal(L2.displayTitle('总图 ① 两个进程，一道 ZMQ 边界'), '两个进程，一道 ZMQ 边界');
assert.equal(L2.displayTitle('细节 0 · 启动：请求来之前'), '启动：请求来之前');
assert.equal(L2.displayTitle('模块 2：Renderer'), 'Renderer');
assert.equal(L2.displayTitle('HTTP 进来'), 'HTTP 进来');
assert.ok(L2.isOverviewPoint({ title: '在总图里的位置' }) && L2.isOverviewPoint({ title: 'x', role: 'overview' }) && !L2.isOverviewPoint({ title: '两个进程' }));
const v = L2.validateLesson({ title: 't', nodes: [{ id: 'a', label: 'A' }], edges: [], steps: [{ id: 1, title: 'x', narration: '', kind: 'module', points: [{ id: 'm', title: 'm', role: 'overview', focus: ['a'] }, { id: 'n', title: 'n', role: 'bogus' }] }, { id: 2, title: 'y', narration: '', kind: 'weird' }] });
assert.equal(v.steps[0].kind, 'module'); assert.equal(v.steps[0].points[0].role, 'overview'); assert.equal(v.steps[0].points[1].role, undefined); assert.equal(v.steps[1].kind, undefined);
assert.throws(() => L2.checkPoints([{ id: 'a', title: 'a', role: 'map' }]), /role 只能是 overview/);
await assert.rejects(() => pushStep({ narration: { title: '三', text: '', kind: 'chapter' }, ops: [] }), /kind 只能是 module \/ detail/);
await pushStep({ narration: { title: '四', text: '', kind: 'module', points: [{ id: 'w', title: '在总图里的位置', role: 'overview', focus: ['n1'] }] }, ops: [] });
s = await getCurrentSession(); const st4 = s.lesson.steps[2]; assert.equal(st4.kind, 'module'); assert.equal(st4.points[0].role, 'overview');
// —— legend ——
const base3 = { title: 't', nodes: [{ id: 'a', label: 'A' }], edges: [], steps: [] };
let l3 = L2.applyOps(base3, [{ op: 'set', lesson: { legend: [{ style: 'dashed', color: 'red', label: '跨进程 ZMQ' }, { label: '普通调用' }] } }]);
assert.deepEqual(l3.legend, [{ style: 'dashed', color: 'red', label: '跨进程 ZMQ' }, { style: 'solid', label: '普通调用' }]);
assert.throws(() => L2.applyOps(base3, [{ op: 'set', lesson: { legend: [{ style: 'wavy', label: 'x' }] } }]), /legend\[0\]\.style/);
assert.throws(() => L2.applyOps(base3, [{ op: 'set', lesson: { legend: [{ style: 'solid' }] } }]), /label 必填/);
l3 = L2.applyOps(l3, [{ op: 'set', lesson: { legend: null } }]); assert.equal(l3.legend, undefined);
assert.deepEqual(L2.validateLesson({ ...base3, legend: [{ style: 'bad', label: 'x' }, { style: 'dotted', label: 'ok' }] }).legend, [{ style: 'dotted', label: 'ok' }]);
console.log('test-links OK', readdirSync(join(process.env.RUN_DIR, 'sessions')).length, 'temp session');
