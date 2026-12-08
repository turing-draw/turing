// Local-only platform test. Point TURING_MINIFLARE_MODULE at an already installed miniflare module.
// No installation, Wrangler config, .env, account API, remote binding, or external network is used.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'rolldown';
import { STREAM_GRANT_HEADER, streamCourseRevision } from '../worker/stream-protocol.mjs';

const modulePath = process.env.TURING_MINIFLARE_MODULE;
if (!modulePath) {
  assert.ok(!process.env.CI, 'CI must provide TURING_MINIFLARE_MODULE; the real Workers runtime test cannot be skipped');
  console.log('SKIP stream relay workerd: set TURING_MINIFLARE_MODULE to an already installed local miniflare entrypoint');
  process.exit(0);
}
const { Miniflare, Log, LogLevel } = await import(pathToFileURL(modulePath));
const temp = await mkdtemp(join(tmpdir(), 'turing-stream-runtime-'));
const source = fileURLToPath(new URL('../worker/', import.meta.url));
const publisherToken = 'synthetic-test-publisher-key-not-real-00000000';
const readers = [];
let mf, origin, externalRequests = 0;
const within = async (promise, ms, label) => {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); })]); }
  finally { clearTimeout(timer); }
};
const eventually = async (read, expected, ms, label) => {
  const deadline = Date.now() + ms;
  let actual;
  do {
    actual = await read();
    if (expected(actual)) return actual;
    await new Promise(resolve => setTimeout(resolve, 40));
  } while (Date.now() < deadline);
  assert.fail(`${label}: ${JSON.stringify(actual)}`);
};
const workerdChildren = async () => {
  const { stdout } = await promisify(execFile)('ps', ['-A', '-o', 'pid=,ppid=,comm=']);
  const rows = stdout.trim().split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)).filter(Boolean);
  const descendants = new Set([process.pid]);
  for (let before = -1; before !== descendants.size;) {
    before = descendants.size;
    for (const [, pid, parent] of rows) if (descendants.has(Number(parent))) descendants.add(Number(pid));
  }
  return rows.filter(([, pid, , command]) => descendants.has(Number(pid)) && /(?:^|\/)workerd$/.test(command)).map(([, pid]) => Number(pid));
};
const processAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } };
const stopRuntime = async () => {
  if (!mf) return;
  const children = await workerdChildren();
  assert.equal(children.length, 1, 'one local workerd child belongs to this test');
  await within(mf.dispose(), 5000, 'runtime disposal'); mf = undefined;
  await eventually(() => children.filter(processAlive), value => value.length === 0, 2000, 'workerd exits after disposal');
};
try {
  const entry = join(temp, 'test-entry.mjs'), bundled = join(temp, 'bundle.mjs');
  // Introspection exists only in this temporary fixture, never in the production entrypoint or DO.
  // Do not override core timing: cancellation must pass with the real 15-second heartbeat.
  await writeFile(entry, `
    import { CourseStreamRelay as Relay } from ${JSON.stringify(join(source, 'stream-durable-object.mjs'))};
    import { createStreamRelayRouter } from ${JSON.stringify(join(source, 'stream-auth.mjs'))};
    export class CourseStreamRelay extends Relay {
      inspect() { return { connections: this.core.connections.size,
        viewers: [...this.core.connections].filter(c => c.role === 'viewer').length,
        publishers: [...this.core.connections].filter(c => c.role === 'publisher').length,
        snapshotTimerPending: this.core.snapshotTimer !== null,
        heartbeatMs: this.core.options.heartbeatMs, maxViewers: this.core.options.maxViewers }; }
    }
    const router = createStreamRelayRouter();
    export default { async fetch(request, env) {
      if (new URL(request.url).pathname === '/__test/state') return Response.json(await env.STREAM_RELAYS.getByName('owner/test').inspect());
      return await router(request, env) ?? new Response('Not found', { status: 404 });
    } };
  `);
  await build({ input: entry, platform: 'neutral', external: ['cloudflare:workers'], output: { file: bundled, format: 'es' } });
  // The bundle lives outside cwd. An explicit root avoids workerd rejecting ../ module paths.
  // Match the preview's explicit flag: DO request.signal is otherwise inert on this runtime.
  // On Linux, source.cancel alone needs another write; the signal releases slots on the first heartbeat.
  const settings = { modules: true, modulesRoot: temp, scriptPath: bundled, compatibilityDate: '2026-01-28', cf: false,
    compatibilityFlags: ['enable_request_signal'],
    host: '127.0.0.1', port: 0, log: new Log(LogLevel.ERROR), durableObjectsPersist: false,
    durableObjects: { STREAM_RELAYS: { className: 'CourseStreamRelay', useSQLite: true } },
    bindings: { STREAM_OWNER_ID: 'owner', STREAM_IDS_JSON: JSON.stringify(['test']), STREAM_PUBLISH_KEY: publisherToken },
    outboundService: async () => { externalRequests++; return new Response('External networking disabled', { status: 503 }); },
  };
  const startRuntime = async () => { mf = new Miniflare(settings); origin = (await mf.ready).origin; };
  await startRuntime();
  const call = (route, body, token, extraHeaders = {}) => fetch(`${origin}/api/streams/test/${route}`, {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extraHeaders,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const state = async () => (await fetch(`${origin}/__test/state`, { signal: AbortSignal.timeout(3000) })).json();
  const subscribe = async (route = 'events', token, extraHeaders) => {
    const response = await within(call(route, undefined, token, extraHeaders), 5000, `${route} response`);
    assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const reader = response.body.getReader(); readers.push(reader);
    const decoder = new TextDecoder(); let buffer = '';
    return { reader, async next() {
      return within((async () => {
        for (;;) {
          const split = buffer.indexOf('\n\n');
          if (split !== -1) {
            const frame = buffer.slice(0, split); buffer = buffer.slice(split + 2);
            const data = frame.match(/^data: (.*)$/m); if (data) return JSON.parse(data[1]);
          } else {
            const chunk = await reader.read(); assert.equal(chunk.done, false, 'stream remains open');
            buffer += decoder.decode(chunk.value, { stream: true });
          }
        }
      })(), 5000, `${route} event`);
    } };
  };
  assert.deepEqual((await (await call('context')).json()).permissions, { read: true, publish: false });
  assert.deepEqual((await (await call('context', undefined, publisherToken)).json()).permissions, { read: true, publish: true });
  assert.equal((await call('context', undefined, 'synthetic-wrong-publisher-key-0000000')).status, 401);
  assert.equal((await call('publish', {})).status, 401);
  assert.equal((await call('publisher-events')).status, 401);
  const forgedGrant = JSON.stringify({ ownerId: 'attacker', streamId: 'test', actorId: 'shared-publisher',
    publish: true, read: true, expiresAt: Date.now() + 300000 });
  assert.equal((await call('publish', {}, undefined, { [STREAM_GRANT_HEADER]: forgedGrant })).status, 401);
  const forgedViewer = await subscribe('events', undefined, { [STREAM_GRANT_HEADER]: forgedGrant });
  assert.equal((await forgedViewer.next()).ownerId, 'owner', 'public internal header cannot select the DO owner');
  await forgedViewer.reader.cancel();

  const pub = await subscribe('publisher-events', publisherToken);
  const hello = await pub.next(); assert.equal(hello.kind, 'hello');
  assert.equal((await pub.next()).kind, 'snapshot-required');
  const viewer = await subscribe(); assert.equal((await viewer.next()).epoch, hello.epoch);
  const request = await pub.next(); assert.equal(request.kind, 'snapshot-required');
  const lesson = { title: 'Runtime fixture', nodes: [{ id: 'a', label: 'A' }], edges: [], steps: [] };
  const revision = await streamCourseRevision(lesson);
  const snapshot = { schemaVersion: 1, epoch: hello.epoch, publisherId: 'synthetic-process', kind: 'snapshot',
    baseRevision: null, courseRevision: revision, session: { sessionId: 'synthetic-session', lesson } };
  const accepted = await call('publish', snapshot, publisherToken, { [STREAM_GRANT_HEADER]: forgedGrant });
  assert.equal(accepted.status, 202, await accepted.text());
  const received = await viewer.next(); assert.equal(received.kind, 'snapshot'); assert.equal(received.seq, 1);
  assert.equal(await streamCourseRevision(received.session.lesson), revision);
  const live = { schemaVersion: 1, epoch: hello.epoch, publisherId: 'synthetic-process', kind: 'action', baseRevision: revision,
    courseRevision: revision, expiresAt: Date.now() + 10000, action: { schemaVersion: 1, eventId: 'runtime-action', sessionId: 'synthetic-session',
      courseRevision: revision, diagramId: 'main', frames: [{ id: 'frame', title: 'Focus', text: 'Synthetic', focus: ['a'], demo: [] }] } };
  assert.equal((await call('publish', live, publisherToken)).status, 202);
  assert.equal((await viewer.next()).kind, 'action');
  await viewer.reader.cancel();
  // This prompt reconnect triggers the trailing snapshot timer, including its native Workers receiver.
  const reconnect = await subscribe();
  // 2026-11-10 批次 1：DO 保留最后一份完整课程，新读者先收到 hello（seq 比回放小 1）和保留课程的快照。
  assert.deepEqual(await reconnect.next(), { schemaVersion: 1, ownerId: 'owner', streamId: 'test', epoch: hello.epoch, seq: 1,
    kind: 'hello', courseRevision: revision, needsSnapshot: true });
  const replayed = await reconnect.next();
  assert.equal(replayed.kind, 'snapshot', 'reconnect replays the retained course first'); assert.equal(replayed.seq, 2);
  assert.equal(await streamCourseRevision(replayed.session.lesson), revision, 'retained replay is the published course, not the action');
  assert.equal((await pub.next()).reason, 'coalesced-viewer-request');
  assert.equal((await call('publish', { ...snapshot, baseRevision: revision }, publisherToken)).status, 202);
  assert.equal((await reconnect.next()).kind, 'snapshot', 'reconnect receives no old action');
  await reconnect.reader.cancel(); await pub.reader.cancel();
  const options = await state(); assert.equal(options.heartbeatMs, 15000);
  const cancelBoundMs = options.heartbeatMs + 2000;
  await eventually(state, value => value.connections === 0 && !value.snapshotTimerPending, cancelBoundMs,
    'HTTP cancellation releases all viewers, publisher and coalesced snapshot timer within one heartbeat');

  // Fill every real connection slot, then cancel the burst. A stale RPC stream used to retain all slots.
  const burst = [];
  for (let index = 0; index < options.maxViewers; index++) {
    const connection = await subscribe(); assert.equal((await connection.next()).kind, 'hello'); burst.push(connection);
  }
  assert.equal((await state()).viewers, options.maxViewers);
  assert.equal((await call('events')).status, 429, 'live connection cap remains enforced');
  await Promise.all(burst.map(connection => connection.reader.cancel()));
  await eventually(state, value => value.connections === 0 && !value.snapshotTimerPending, cancelBoundMs,
    'a full burst of cancelled streams returns every connection slot within one heartbeat');
  const recovered = [];
  for (let index = 0; index < options.maxViewers; index++) {
    const connection = await subscribe(); assert.equal((await connection.next()).kind, 'hello'); recovered.push(connection);
  }
  assert.equal((await state()).viewers, options.maxViewers, 'all slots can be reused after more than one full cap of lifetime connections');
  await Promise.all(recovered.map(connection => connection.reader.cancel()));
  await stopRuntime();
  await startRuntime();
  const restarted = await subscribe(), fresh = await restarted.next();
  assert.notEqual(fresh.epoch, hello.epoch); assert.equal(fresh.courseRevision, null);
  assert.equal((await call('publish', snapshot, publisherToken)).status, 409);
  await restarted.reader.cancel(); await stopRuntime();
  assert.equal(externalRequests, 0, 'all work stays local');
  console.log('PASS local workerd DO: public reads/Bearer writes, forged-grant isolation, HTTP streaming fanout, prompt reconnect/coalesced snapshot, no action replay, heartbeat-bounded cancellation and full slot reuse, fresh process epoch, no workerd child leaks');
} finally {
  await Promise.all(readers.map(reader => reader.cancel().catch(() => {})));
  await mf?.dispose(); await rm(temp, { recursive: true, force: true });
}
