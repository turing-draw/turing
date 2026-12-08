// 发布端写入的附加字段（gist、more、role、takeaway、seq、refs、术语）要从会话文件一路保留到 API / 云端 KV 响应。
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateLesson, checkPoints, sanitizePoints } from '../src/lib/lesson.mjs';
import { readCloudSession } from '../server/cloud-data.mjs';

const lesson = {
  title: '保留字段', layout: 'flow',
  glossary: { ipc: { title: 'IPC', md: '进程间通信' } },
  nodes: [
    { id: 'a', label: 'A', step: 1, takeaway: 'A 负责发送', refs: [{ code: 'send', side: '发送' }], role: 'note' },
    { id: 'b', label: 'B', step: 1, takeaway: 'B 负责接收' },
  ],
  edges: [{ id: 'ab', from: 'a', to: 'b', label: '消息', step: 1, seq: 1, takeaway: '一次请求', refs: [{ code: 'recv', side: '接收' }] }],
  groups: [{ id: 'g', label: '组', children: ['a', 'b'], takeaway: '同一进程' }],
  steps: [{ id: 1, title: '第一步', narration: '[IPC](term:ipc)', gist: '本步要点', focus: ['a'], source: '学习',
    points: [{ id: 'p1', title: '点一', text: '正文', more: '补充', gist: '子点要点', focus: ['a'], role: 'overview' }] }],
};

function counts(l) {
  const points = l.steps.flatMap(s => s.points || []);
  const all = [...l.nodes, ...l.edges, ...(l.groups || [])];
  return {
    stepGist: l.steps.filter(s => s.gist === '本步要点').length,
    pointGist: points.filter(p => p.gist === '子点要点').length,
    more: points.filter(p => p.more === '补充').length,
    pointRole: points.filter(p => p.role === 'overview').length,
    takeaway: all.filter(x => typeof x.takeaway === 'string').length,
    seq: l.edges.filter(e => e.seq === 1).length,
    refs: all.filter(x => x.refs?.length).length,
    glossary: Object.keys(l.glossary || {}).length,
  };
}
const expected = { stepGist: 1, pointGist: 1, more: 1, pointRole: 1, takeaway: 4, seq: 1, refs: 2, glossary: 1 };

assert.deepEqual(counts(validateLesson(structuredClone(lesson))), expected, 'validateLesson 必须保留全部附加字段');
assert.equal(sanitizePoints(lesson.steps[0].points)[0].gist, '子点要点', 'sanitizePoints 保留 gist');
assert.equal(checkPoints(lesson.steps[0].points)[0].gist, '子点要点', 'checkPoints（push）保留 gist');
assert.throws(() => checkPoints([{ id: 'p', title: 't', gist: 3 }]), /gist/, '非字符串 gist 应被拒绝');

// 云端同步和 /api/session/current 共用的读取路径。
const runDir = await mkdtemp(join(tmpdir(), 'turing-keep-'));
try {
  await mkdir(join(runDir, 'sessions'));
  const sessionId = 'keep-fields-session';
  await writeFile(join(runDir, 'sessions', `${sessionId}.json`), JSON.stringify({ sessionId, title: '保留字段', test: true, lesson }));
  const response = await readCloudSession(sessionId, runDir);
  assert.deepEqual(counts(response.lesson), expected, '会话读取（API / 云端 KV）必须保留全部附加字段');
} finally { await rm(runDir, { recursive: true, force: true }); }
console.log('test-keep-fields OK：gist / more / role / takeaway / seq / refs / 术语 从会话文件保留到读取响应');
