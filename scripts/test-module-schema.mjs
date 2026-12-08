// 模块归属的整批校验与读取回落；只写临时测试会话，不监听端口。
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { applyOps, validateLesson } from '../src/lib/lesson.mjs';
import { sessionResponse } from '../server/session-response.mjs';

const diagrams = [{ id: 'module', title: '模块图', kind: 'module' }, { id: 'flow', title: '链路图', kind: 'detail' }];
const data = {
  title: '模块归属测试', diagrams,
  nodes: [
    { id: 'overview', label: '模块节点', diagram: 'module' },
    { id: 'overview2', label: '另一个模块', diagram: 'module' },
    { id: 'flow_node', label: '链路节点', diagram: 'flow' },
    { id: 'flow_other', label: '链路邻居', diagram: 'flow' },
    { id: 'flow_free', label: '链路独立节点', diagram: 'flow' },
  ],
  groups: [
    { id: 'overview_group', label: '模块组', children: ['overview'], diagram: 'module' },
    { id: 'flow_group', label: '链路组', children: ['flow_node', 'flow_other'], diagram: 'flow' },
  ],
  edges: [{ id: 'flow_edge', from: 'flow_node', to: 'flow_other' }], steps: [],
};
const find = (lesson, id) => [...lesson.nodes, ...(lesson.groups || [])].find(item => item.id === id);
const start = validateLesson(data);
const original = structuredClone(start);
const withModules = applyOps(start, [
  { op: 'update', id: 'flow_group', patch: { module: 'overview_group' } },
  { op: 'update', id: 'flow_node', patch: { module: 'overview' } },
  { op: 'update', id: 'flow_free', patch: { module: 'overview2' } },
]);
assert.equal(find(withModules, 'flow_group').module, 'overview_group');
assert.equal(find(withModules, 'flow_node').module, 'overview');
assert.deepEqual(start, original, '应用 op 不修改输入');
const inferredGroups = structuredClone(data);
delete find(inferredGroups, 'overview_group').diagram;
delete find(inferredGroups, 'flow_group').diagram;
const inferred = applyOps(inferredGroups, [{ op: 'update', id: 'flow_group', patch: { module: 'overview_group' } }]);
assert.equal(find(inferred, 'flow_group').module, 'overview_group', '未填写 diagram 的组按子节点推断图');

for (const [id, module, message] of [
  ['flow_node', 'missing', /节点 flow_node 的 module 指向不存在的 "missing"/],
  ['flow_group', 'missing', /分组 flow_group 的 module 指向不存在的 "missing"/],
  ['flow_node', 'flow_edge', /指向不存在的 "flow_edge"/],
  ['flow_node', 'flow_node', /节点 flow_node 的 module 不能指向自己/],
  ['flow_group', 'flow_group', /分组 flow_group 的 module 不能指向自己/],
  ['flow_node', 'flow_other', /节点 flow_node 的 module 不能指向同一张图.*flow_other/],
  ['flow_group', 'flow_node', /分组 flow_group 的 module 不能指向同一张图.*flow_node/],
  ['flow_node', 3, /节点 flow_node 的 module 必须是字符串/],
  ['flow_node', '', /节点 flow_node 的 module 指向不存在的 ""/],
]) {
  assert.throws(() => applyOps(start, [{ op: 'update', id, patch: { module } }]), message);
  assert.deepEqual(start, original, '失败不修改输入');
}

const cleared = applyOps(withModules, [
  { op: 'update', id: 'flow_node', patch: { module: null } },
  { op: 'update', id: 'flow_group', patch: { module: null } },
  { op: 'add', node: { id: 'null_module', diagram: 'flow', module: null } },
]);
for (const id of ['flow_node', 'flow_group', 'null_module']) assert.equal(Object.hasOwn(find(cleared, id), 'module'), false);
assert.equal(find(withModules, 'flow_node').module, 'overview');

const forward = applyOps({ title: '前向引用', nodes: [], edges: [], steps: [] }, [
  ...diagrams.map(diagram => ({ op: 'add', diagram })),
  { op: 'add', node: { id: 'forward_node', diagram: 'flow', module: 'future_node' } },
  { op: 'add', group: { id: 'forward_group', diagram: 'flow', children: ['forward_node'], module: 'future_group' } },
  { op: 'add', node: { id: 'future_node', diagram: 'module' } },
  { op: 'add', group: { id: 'future_group', diagram: 'module', children: ['future_node'] } },
]);
assert.equal(find(forward, 'forward_node').module, 'future_node');
assert.equal(find(forward, 'forward_group').module, 'future_group');
const temporaryInvalid = applyOps(withModules, [
  { op: 'update', id: 'flow_node', patch: { module: 'future' } },
  { op: 'add', node: { id: 'future', diagram: 'module' } },
]);
assert.equal(find(temporaryInvalid, 'flow_node').module, 'future');
assert.throws(() => applyOps(withModules, [{ op: 'remove', id: 'overview' }]), /module 指向不存在的 "overview"/);
const removeAndClear = applyOps(withModules, [
  { op: 'remove', id: 'overview' },
  { op: 'update', id: 'flow_node', patch: { module: null } },
]);
assert.equal(Object.hasOwn(find(removeAndClear, 'flow_node'), 'module'), false);
assert.throws(() => applyOps(withModules, [{ op: 'move', ids: ['flow_free'], diagram: 'module' }]), /不能指向同一张图/);
const movedAndCleared = applyOps(withModules, [
  { op: 'move', ids: ['flow_free'], diagram: 'module' },
  { op: 'update', id: 'flow_free', patch: { module: null } },
]);
assert.equal(find(movedAndCleared, 'flow_free').diagram, 'module');

const invalidDisk = structuredClone(data);
find(invalidDisk, 'flow_node').module = 'missing';
find(invalidDisk, 'flow_group').module = 'flow_node';
find(invalidDisk, 'flow_other').module = 'flow_other';
find(invalidDisk, 'flow_free').module = 12;
find(invalidDisk, 'overview').module = 'flow_node';
const diskCopy = structuredClone(invalidDisk);
const warnings = [], warn = console.warn;
let cleanDisk;
try { console.warn = (...args) => warnings.push(args); cleanDisk = validateLesson(invalidDisk); }
finally { console.warn = warn; }
assert.deepEqual(warnings, [], '非法 module 静默丢弃');
for (const id of ['flow_node', 'flow_group', 'flow_other', 'flow_free']) assert.equal(Object.hasOwn(find(cleanDisk, id), 'module'), false);
assert.equal(find(cleanDisk, 'overview').module, 'flow_node', '只清除非法条目');
assert.deepEqual(invalidDisk, diskCopy, '磁盘输入不写回');
const response = sessionResponse({ sessionId: 'test', title: '测试', lesson: invalidDisk });
assert.equal(response.lessonError, null);
assert.equal(Object.hasOwn(find(response.lesson, 'flow_node'), 'module'), false);
assert.deepEqual(invalidDisk, diskCopy, '会话响应不修改原始磁盘对象');
assert.equal(find(applyOps(invalidDisk, [{ op: 'update', id: 'flow_node', patch: { module: 'overview' } }]), 'flow_node').module, 'overview');

// 真实 push 路径只调用 session 层；HTTP 路由只发无效请求，避免触发截图浏览器。
const temp = await mkdtemp(join(tmpdir(), 'dl-module-schema-'));
process.env.RUN_DIR = temp;
process.env.LLM_PROVIDER = 'mock';
process.env.TURING_CLOUD_SYNC = '0';
const savedFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('测试禁止网络请求'); };
try {
  const { createSession, pushStep, getCurrentSession } = await import('../server/session.mjs');
  const { server } = await import('../server/index.mjs');
  await createSession('模块归属测试', { test: true });
  await pushStep({ narration: { title: '创建', text: '' }, ops: [
    ...diagrams.map(diagram => ({ op: 'add', diagram })),
    { op: 'add', node: { id: 'src', label: '链路', diagram: 'flow', module: 'dst' } },
    { op: 'add', node: { id: 'peer', label: '链路邻居', diagram: 'flow' } },
    { op: 'add', node: { id: 'dst', label: '模块', diagram: 'module' } },
  ] });
  const before = JSON.stringify(await getCurrentSession());
  const request = body => new Promise(resolve => {
    const req = Readable.from([JSON.stringify(body)]); req.method = 'POST'; req.url = '/api/session/push';
    const res = { status: 200, setHeader() {}, writeHead(code) { this.status = code; }, end(text) { resolve({ status: this.status, body: JSON.parse(text) }); } };
    server.emit('request', req, res);
  });
  for (const [module, message] of [
    ['missing', /节点 src 的 module 指向不存在的 "missing"/],
    ['src', /节点 src 的 module 不能指向自己/],
    ['peer', /节点 src 的 module 不能指向同一张图/],
    [3, /节点 src 的 module 必须是字符串/],
  ]) {
    const bad = await request({ narration: { title: '失败不写盘', text: '' }, ops: [{ op: 'update', id: 'src', patch: { module } }] });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, message);
    assert.equal(JSON.stringify(await getCurrentSession()), before, 'HTTP 400 不写盘');
  }
  const good = await pushStep({ narration: { title: '移除归属', text: '' }, ops: [{ op: 'update', id: 'src', patch: { module: null } }] });
  assert.equal(Object.hasOwn(find(good.lesson, 'src'), 'module'), false);
  assert.equal(server.listening, false);
} finally {
  globalThis.fetch = savedFetch;
  await rm(temp, { recursive: true, force: true });
}

console.log('test-module-schema OK：跨图引用、整批校验、null 删除、磁盘回落和 push 400 原子性');
