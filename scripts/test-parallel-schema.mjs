// Strict push operations, tolerant disk reads, and the read-only cloud worker.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { applyOps, validateLesson } from '../src/lib/lesson.mjs';
import { sessionResponse } from '../server/session-response.mjs';
import worker from '../worker/index.mjs';

const data = { title: '字段校验', nodes: [{ id: 'node', label: '工作' }], edges: [],
  groups: [{ id: 'group', label: '分组', children: ['node'] }], steps: [] };
const base = validateLesson(data);
const find = (lesson, id) => [...lesson.nodes, ...(lesson.groups || [])].find(item => item.id === id);
const variants = [
  [null, /parallel\.kind/], [[], /parallel\.kind/], [{}, /parallel\.kind/],
  [{ kind: 'bad' }, /parallel\.kind/], [{ kind: 'pool', n: 0 }, /parallel\.n/],
  [{ kind: 'pool', n: -1 }, /parallel\.n/], [{ kind: 'pool', n: 1.5 }, /parallel\.n/],
  [{ kind: 'pool', n: '8' }, /parallel\.n/], [{ kind: 'pool', n: null }, /parallel\.n/],
  [{ kind: 'pool', label: '' }, /parallel\.label/], [{ kind: 'thread', label: '  ' }, /parallel\.label/],
  [{ kind: 'loop', label: 8 }, /parallel\.label/], [{ kind: 'pool', label: '字'.repeat(81) }, /parallel\.label/],
];
const ops = value => [
  { op: 'add', node: { id: 'new_node', label: '节点', parallel: value } },
  { op: 'add', group: { id: 'new_group', label: '分组', children: ['node'], parallel: value } },
  { op: 'update', id: 'node', patch: { parallel: value } },
  { op: 'update', id: 'group', patch: { parallel: value } },
];
for (const [value, error] of variants) {
  for (const op of ops(value)) assert.throws(() => applyOps(base, [op]), error, `${op.op} ${op.id || op.node?.id || op.group?.id}`);
  for (const id of ['node', 'group']) {
    const disk = structuredClone(data); find(disk, id).parallel = value;
    const copy = structuredClone(disk), clean = validateLesson(disk);
    assert.equal(Object.hasOwn(find(clean, id), 'parallel'), false, '磁盘非法字段丢弃');
    assert.deepEqual(disk, copy, '不改写磁盘对象');
    const response = sessionResponse({ sessionId: 'test', title: '测试', lesson: disk });
    assert.equal(response.lessonError, null);
    assert.equal(Object.hasOwn(find(response.lesson, id), 'parallel'), false);
  }
}
assert.throws(() => applyOps(base, [ops({ kind: 'pool', n: 0 })[2], ops({ kind: 'pool', n: 8 })[2]]), /parallel\.n/, '每个 op 都严格校验');
const longLabel = '😀'.repeat(80);
const good = applyOps(base, [
  { op: 'update', id: 'node', patch: { parallel: { kind: 'pool', n: 8, label: longLabel } } },
  { op: 'update', id: 'group', patch: { parallel: { kind: 'loop' } } },
]);
assert.equal(find(good, 'node').parallel.label, longLabel, '标签按 Unicode 字符计数');
assert.equal(find(good, 'group').parallel.kind, 'loop');
assert.throws(() => applyOps(base, [ops({ kind: 'pool', label: '😀'.repeat(81) })[2]]), /parallel\.label/);

// Exercise the actual local HTTP handler without listening on a port.
const temp = await mkdtemp(join(tmpdir(), 'dl-parallel-schema-'));
process.env.RUN_DIR = temp;
process.env.LLM_PROVIDER = 'mock';
process.env.TURING_CLOUD_SYNC = '0';
delete process.env.CLOUDFLARE_KV_TOKEN;
delete process.env.CLOUDFLARE_API_TOKEN;
const savedFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('测试禁止网络请求'); };
try {
  const { createSession, pushStep, getCurrentSession } = await import('../server/session.mjs');
  const { server } = await import('../server/index.mjs');
  await createSession('并行字段测试', { test: true });
  await pushStep({ narration: { title: '创建', text: '' }, ops: [
    { op: 'add', node: { id: 'node', label: '工作' } },
    { op: 'add', group: { id: 'group', label: '分组', children: ['node'] } },
  ] });
  const before = JSON.stringify(await getCurrentSession());
  const request = body => new Promise(resolve => {
    const req = Readable.from([JSON.stringify(body)]); req.method = 'POST'; req.url = '/api/session/push';
    const res = { status: 200, setHeader() {}, writeHead(code) { this.status = code; },
      end(text) { resolve({ status: this.status, body: JSON.parse(text) }); } };
    server.emit('request', req, res);
  });
  for (const [value, error] of variants) for (const op of ops(value)) {
    const res = await request({ narration: { title: '失败不写盘', text: '' }, ops: [op] });
    assert.equal(res.status, 400);
    assert.match(res.body.error, error);
    assert.equal(JSON.stringify(await getCurrentSession()), before, '400 不写入课程或新步骤');
  }
  assert.equal(server.listening, false);
  const cloud = await worker.fetch(new Request('https://turing.example/api/session/push', {
    method: 'POST', body: JSON.stringify({ narration: { title: '测试', text: '' }, ops: [ops({ kind: 'pool', n: 0 })[2]] }),
  }), {});
  assert.equal(cloud.status, 405, '云端 Worker 没有写接口');
} finally {
  globalThis.fetch = savedFetch;
  await rm(temp, { recursive: true, force: true });
}
console.log('test-parallel-schema OK：节点/分组 add/update 的 400 与原子性、磁盘回退、云端只读');
