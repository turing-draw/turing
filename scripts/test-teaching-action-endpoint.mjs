// Real loopback HTTP/SSE contract. Synthetic sessions only; no cloud or credentials.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const lessonFixture = (title = 'Synthetic live teaching') => ({
  title, layout: 'flow', direction: 'LR',
  diagrams: [{ id: 'main', title: '主图' }, { id: 'other', title: '另一张图' }],
  nodes: [
    { id: 'sender', label: '发送者', step: 1, diagram: 'main' },
    { id: 'receiver', label: '接收者', step: 1, diagram: 'main' },
    { id: 'result', label: '处理结果', step: 1, diagram: 'main' },
    { id: 'foreign', label: '其他图节点', step: 1, diagram: 'other' },
  ],
  edges: [{ id: 'send', from: 'sender', to: 'receiver', label: '交接', step: 1, diagram: 'main' },
    { id: 'finish', from: 'receiver', to: 'result', label: '输出', step: 1, diagram: 'main' }],
  groups: [],
  steps: Array.from({ length: 22 }, (_, i) => ({ id: i + 1, title: `阅读章节 ${i + 1}`,
    narration: '这是保留阅读位置的合成课程。'.repeat(3), focus: ['sender'], diagram: 'main',
    ...(i === 1 ? { points: [{ id: 'detail', title: '保留的阅读子点', text: '当前子点正文。'.repeat(150), focus: ['sender'] }] } : {}) })),
});
export const teachingEvent = (session, eventId = 'action-1') => ({
  schemaVersion: 1, eventId, sessionId: session.sessionId, courseRevision: session.courseRevision, diagramId: 'main',
  frames: [
    { id: 'first', title: '第一景：交接', text: '从发送者到接收者。', focus: ['sender', 'receiver', 'send'], anchor: 'sender', demo: [{ edge: 'send', direction: 'outbound' }] },
    { id: 'second', title: '第二景：结果', text: '这一景没有箭头。', focus: ['result'], anchor: 'result', demo: [] },
    { id: 'third', title: '第三景：收束', text: '只有点击下一步才到达本景。', focus: ['receiver', 'result', 'finish'], anchor: 'receiver', demo: [{ edge: 'finish', direction: 'outbound' }] },
  ],
});
export const waitFor = async (predicate, label, timeout = 8000) => {
  const end = Date.now() + timeout;
  while (!await predicate()) {
    assert.ok(Date.now() < end, `Timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
export async function createLocalTeachingServer() {
  const runDir = await mkdtemp(join(tmpdir(), 'turing-teaching-test-'));
  process.env.RUN_DIR = runDir;
  process.env.TURING_CLOUD_SYNC = '0';
  process.env.LLM_PROVIDER = 'mock';
  const sessionApi = await import('../server/session.mjs');
  const { server } = await import('../server/index.mjs');
  const streams = new Set();
  server.on('request', (req, res) => {
    if (req.url?.split('?')[0] === '/api/events') {
      streams.add(res); res.on('close', () => streams.delete(res));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, base = `http://127.0.0.1:${port}`;
  const post = async (path, body) => {
    assert.ok(path.startsWith('/api/'), 'only local API requests');
    const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    return { status: response.status, data: await response.json() };
  };
  const refreshRevision = async session => {
    const response = await fetch(`${base}/api/session/current?session=${encodeURIComponent(session.sessionId)}`, { signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.equal(snapshot.sessionId, session.sessionId);
    assert.equal(typeof snapshot.courseRevision, 'string', 'GET exposes the teaching content revision');
    assert.ok(snapshot.courseRevision.length > 0);
    assert.notEqual(snapshot.courseRevision, snapshot.updatedAt, 'teaching revision is content-based, not updatedAt');
    // Keep the response-only token out of synthetic persisted session bytes too.
    Object.defineProperty(session, 'courseRevision', { value: snapshot.courseRevision, writable: true, configurable: true, enumerable: false });
    return snapshot;
  };
  const create = async title => {
    const created = await post('/api/session/new', { title, test: true });
    assert.equal(created.status, 200);
    const session = await sessionApi.getSessionById(created.data.sessionId);
    assert.equal(session.test, true);
    session.lesson = lessonFixture(title); await sessionApi.saveSession(session); await refreshRevision(session);
    return session;
  };
  const stop = async () => {
    for (const stream of streams) stream.destroy();
    if (server.listening) { const closed = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await closed; }
  };
  return { base, port, server, streams, sessionApi, runDir, create, post, stop, refreshRevision,
    writeBodyOnly: session => writeFile(join(runDir, 'sessions', session.sessionId + '.json'), JSON.stringify(session)),
    restart: () => new Promise(resolve => server.listen(port, '127.0.0.1', resolve)),
    bytes: async session => ({ session: await readFile(join(runDir, 'sessions', session.sessionId + '.json'), 'utf8'), current: await readFile(join(runDir, 'current-session.json'), 'utf8') }),
    close: async () => { await stop(); await rm(runDir, { recursive: true, force: true }); },
  };
}
async function endpointTest() {
  const h = await createLocalTeachingServer();
  const sockets = [];
  const subscribe = async () => {
    const events = [];
    await new Promise((resolve, reject) => {
      const req = http.get(h.base + '/api/events', res => {
        assert.equal(res.statusCode, 200); assert.match(res.headers['content-type'], /text\/event-stream/);
        res.setEncoding('utf8'); let buffer = '';
        res.on('data', chunk => { buffer += chunk; let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            if (block.startsWith(':')) { resolve(); continue; }
            const type = /^event: (.+)$/m.exec(block)?.[1];
            if (type && type !== 'ping') events.push({ type, data: JSON.parse(/^data: (.+)$/m.exec(block)[1]) });
          }
        });
      });
      req.on('error', reject); sockets.push(req);
    });
    return events;
  };
  try {
    const session = await h.create('Endpoint synthetic course');
    const before = await h.bytes(session), events = await subscribe();
    const valid = teachingEvent(session);
    const accepted = await h.post('/api/teaching-action', valid);
    assert.deepEqual(accepted, { status: 202, data: { ok: true, eventId: valid.eventId, delivery: 'transient', replay: false } });
    await waitFor(() => events.length === 1, 'real teaching-action SSE');
    assert.deepEqual(events[0], { type: 'teaching-action', data: valid });
    assert.deepEqual(events[0].data.frames[1].demo, [], 'explicit empty demo survives HTTP and SSE');
    assert.deepEqual(await h.bytes(session), before, 'accepted action must not mutate current/session bytes');
    const invalid = [
      ['stale revision', { ...valid, courseRevision: 'older-revision' }, 409],
      ['future revision', { ...valid, courseRevision: 'future-revision' }, 409],
      ['unknown session', { ...valid, sessionId: 'missing-session' }, 409],
      ['unknown diagram', { ...valid, diagramId: 'missing' }, 400],
      ['other diagram focus', { ...valid, frames: [{ ...valid.frames[0], focus: ['foreign'], anchor: 'foreign' }] }, 400],
      ['unknown focus', { ...valid, frames: [{ ...valid.frames[0], focus: ['missing'], anchor: 'missing' }] }, 400],
      ['unknown edge', { ...valid, frames: [{ ...valid.frames[0], demo: [{ edge: 'missing' }] }] }, 400],
      ['edge anchor', { ...valid, frames: [{ ...valid.frames[0], anchor: 'send' }] }, 400],
      ['omitted demo', { ...valid, frames: [{ ...valid.frames[0], demo: undefined }] }, 400],
      ['mutation', { ...valid, ops: [{ op: 'remove', id: 'sender' }] }, 400],
      ['camera geometry', { ...valid, frames: [{ ...valid.frames[0], camera: { x: 1 } }] }, 400],
      ['unknown frame field', { ...valid, frames: [{ ...valid.frames[0], script: 'alert(1)' }] }, 400],
      ['schema version', { ...valid, schemaVersion: 2 }, 400],
      ['oversized', { ...valid, frames: [{ ...valid.frames[0], text: '字'.repeat(65536) }] }, 400],
      ['invalid JSON', '{', 400],
    ];
    for (const [name, body, status] of invalid) {
      const result = await h.post('/api/teaching-action', body);
      assert.equal(result.status, status, name); assert.equal(result.data.ok, false, name);
      assert.deepEqual(await h.bytes(session), before, `${name} must not mutate bytes`);
    }
    // An ordered marker proves no rejected frame slipped into the stream.
    const marker = teachingEvent(session, 'marker');
    await h.post('/api/teaching-action', marker);
    await waitFor(() => events.some(e => e.data.eventId === 'marker'), 'marker SSE');
    assert.deepEqual(events.map(e => e.data.eventId), ['action-1', 'marker']);
    const fresh = await subscribe();
    await h.post('/api/teaching-action', teachingEvent(session, 'fresh-only'));
    await waitFor(() => fresh.length > 0, 'new live-only subscriber');
    assert.deepEqual(fresh.map(e => e.data.eventId), ['fresh-only'], 'new connection never replays old actions');
    assert.deepEqual(await h.bytes(session), before);
    const previousRevision = session.courseRevision, updatedAt = session.updatedAt;
    session.lesson.steps[1].points[0].text += ' Body-only disk edit.';
    await h.writeBodyOnly(session);
    const bodyOnly = await h.bytes(session), snapshot = await h.refreshRevision(session);
    assert.equal(snapshot.updatedAt, updatedAt, 'fixture keeps updatedAt unchanged');
    assert.notEqual(snapshot.courseRevision, previousRevision, 'body-only changes get a new content token');
    assert.equal((await h.post('/api/teaching-action', valid)).status, 409, 'old content token is rejected despite identical updatedAt');
    const afterEdit = teachingEvent(session, 'body-only-current');
    assert.equal((await h.post('/api/teaching-action', afterEdit)).status, 202, 'token read from GET accepts edited content');
    await waitFor(() => fresh.some(e => e.data.eventId === afterEdit.eventId), 'body-only current action SSE');
    assert.deepEqual(await h.bytes(session), bodyOnly, 'revision calculation and valid/invalid actions leave edited bytes untouched');
    assert.equal(JSON.parse(bodyOnly.session).courseRevision, undefined, 'content token is not persisted into the session');
    console.log(`PASS teaching-action endpoint: real HTTP/SSE, 202 transient acceptance, ${invalid.length} rejection cases, byte immutability, empty demo, no replay, body-only content revision`);
  } finally { sockets.forEach(req => req.destroy()); await h.close(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await endpointTest();
