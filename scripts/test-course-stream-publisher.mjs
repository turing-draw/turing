import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLocalStreamRouter } from '../server/stream-local.mjs';
import { StreamRelayCore } from '../worker/stream-relay-core.mjs';
import { streamCourseRevision } from '../worker/stream-protocol.mjs';
import { CourseStreamPublisher, validatePublisherEndpoint } from './lib/course-stream-publisher.mjs';
import { parseArguments, readSessionFile, createPublisherHeaders, publisherCLIErrorCode, runPublisherCLI } from './publish-course-stream.mjs';

const lesson = { title: 'Synthetic publisher test', nodes: [{ id: 'n', label: 'Node' }], edges: [], steps: [] };
const session = { sessionId: 'synthetic-session', lesson };
const endpoint = 'http://127.0.0.1:9999/api/streams/synthetic/';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label = 'condition') {
  const deadline = Date.now() + 3000;
  while (!check()) { if (Date.now() > deadline) throw new Error(`Timed out: ${label}`); await delay(5); }
}
const wire = chunk => JSON.parse(new TextDecoder().decode(chunk.value).match(/^data: (.+)$/m)[1]);
function fixture(extra = {}) {
  let now = Date.now();
  const grant = { ownerId: 'synthetic-owner', streamId: 'synthetic', actorId: 'synthetic-actor', read: true, publish: true, expiresAt: now + 3_600_000 };
  let core = new StreamRelayCore({ epoch: 'epoch-1', now: () => now, requestBurst: 1000, ...extra });
  const cores = [core], clients = [], readers = [], calls = [], statuses = [];
  let intercept;
  const fetcher = async (url, init) => {
    assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit');
    assert.equal('dispatcher' in init, false, 'injected fetch must retain its own transport policy');
    const route = new URL(url).pathname.split('/').at(-1);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ route, body, headers: new Headers(init.headers) });
    if (intercept) { const response = await intercept(route, body, init); if (response) return response; }
    if (route === 'context') return Response.json({ ok: true, schemaVersion: 1, ownerId: grant.ownerId, streamId: grant.streamId, permissions: { read: true, publish: true } });
    return core.handle(new Request(url, init), grant);
  };
  return {
    get core() { return core; }, calls, statuses, grant, fetch: fetcher,
    set intercept(value) { intercept = value; },
    advance(ms) { now += ms; },
    replace() { core = new StreamRelayCore({ epoch: 'epoch-2', now: () => now, requestBurst: 1000 }); cores.push(core); },
    async viewer() {
      const response = await core.handle(new Request(`${endpoint}events`), grant);
      assert.equal(response.status, 200); const reader = response.body.getReader(); readers.push(reader);
      assert.equal(wire(await reader.read()).kind, 'hello'); return reader;
    },
    publisher(options = {}) {
      const client = new CourseStreamPublisher({ endpoint, session, fetch: fetcher, publisherId: `publisher-${clients.length + 1}`,
        now: () => now, retryMinMs: 5, retryMaxMs: 10, requestTimeoutMs: 1000, helloTimeoutMs: 500, controlIdleMs: 1000,
        onStatus: value => statuses.push(value), ...options });
      clients.push(client); return client;
    },
    async post(body) { return core.handle(new Request(`${endpoint}publish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), grant); },
    async close() { for (const client of clients) client.stop(); for (const item of cores) item.dispose(); await Promise.all(readers.map(reader => reader.cancel().catch(() => {}))); await Promise.all(clients.map(client => client.loop)); },
  };
}
function action(client, eventId = 'synthetic-action') {
  return { schemaVersion: 1, eventId, sessionId: session.sessionId, courseRevision: client.status.sourceRevision,
    diagramId: 'main', frames: [{ id: 'frame', title: 'Synthetic', text: 'A test', focus: ['n'], demo: [] }] };
}
const publishCalls = f => f.calls.filter(call => call.route === 'publish');

// Full, incremental, action, new viewers, reconnect and stable source ownership.
{
  const f = fixture();
  try {
    const publisher = f.publisher(); await publisher.start();
    assert.equal(publisher.status.ready, true); assert.equal(f.core.courseRevision, await streamCourseRevision(lesson));
    const before = publishCalls(f).length;
    f.advance(2001);
    const viewer = await f.viewer();
    assert.equal(wire(await viewer.read()).kind, 'snapshot', 'new viewer triggers an authoritative full upload');
    await until(() => publishCalls(f).length > before);
    await publisher.publishPatch({ lesson: { title: 'Changed locally' } });
    let event = wire(await viewer.read());
    while (event.kind === 'snapshot') event = wire(await viewer.read());
    assert.equal(event.kind, 'patch'); assert.equal(event.patch.lesson.title, 'Changed locally');
    await publisher.publishAction(action(publisher));
    assert.equal(wire(await viewer.read()).kind, 'action');
    f.advance(2001); await viewer.cancel();
    const second = await f.viewer(); assert.equal(wire(await second.read()).kind, 'snapshot');
    assert.equal(publishCalls(f).filter(call => call.body.kind === 'action').length, 1, 'reconnect never replays an action');
    assert.equal('session' in f.core, false); assert.equal('lesson' in f.core, false);
    await assert.rejects(publisher.publishAction(action(publisher, 'expired'), { expiresAt: 1 }), /action-expired/);
    await assert.rejects(publisher.publishAction(action(publisher, 'future'), { expiresAt: Date.now() + 300_000 }), /action-expired/);
    await assert.rejects(publisher.publishPatch({ lesson: { password: 'synthetic-only' } }), /forbidden-field/);
    await assert.rejects(publisher.publishPatch({ title: 'mismatched' }), /invalid-session|session-title-mismatch/);
  } finally { await f.close(); }
}

// Relay reset first discovered by an HTTP 409: refresh control metadata then send full, not the rejected patch/action.
{
  const f = fixture();
  try {
    const publisher = f.publisher(); await publisher.start(); f.replace();
    await assert.rejects(publisher.publishPatch({ lesson: { title: 'Survives relay restart' } }), /epoch-mismatch/);
    await until(() => publisher.status.ready && publisher.status.epoch === 'epoch-2', 'fresh epoch snapshot');
    assert.equal(f.core.courseRevision, await streamCourseRevision({ ...lesson, title: 'Survives relay restart' }));
    assert.equal(publishCalls(f).filter(call => call.body.epoch === 'epoch-2').every(call => call.body.kind === 'snapshot'), true);
  } finally { await f.close(); }
}

// Active competing publishers fail closed. No implicit wait-then-takeover or action replay.
{
  const f = fixture();
  try {
    const first = f.publisher(); await first.start(); const before = f.core.seq;
    const second = f.publisher(); await assert.rejects(second.start(), /publisher-busy/);
    await until(() => second.status.state === 'conflict');
    await delay(30); assert.equal(f.core.seq, before);
    assert.equal(second.status.reason, 'publisher-busy');
  } finally { await f.close(); }
}

// CAS disagreement refreshes status and blocks until the caller explicitly accepts the fresh base.
{
  const f = fixture();
  try {
    const publisher = f.publisher(); await publisher.start();
    const otherLesson = { ...lesson, title: 'Another writer' }, otherRevision = await streamCourseRevision(otherLesson);
    const response = await f.post({ schemaVersion: 1, epoch: 'epoch-1', publisherId: publisher.publisherId, kind: 'snapshot',
      baseRevision: f.core.courseRevision, courseRevision: otherRevision, session: { ...session, lesson: otherLesson } });
    assert.equal(response.status, 202); const seq = f.core.seq;
    await assert.rejects(publisher.publishSnapshot(session), /base-revision-mismatch/);
    await until(() => publisher.status.courseRevision === otherRevision && publisher.haveHello, 'refreshed conflict metadata');
    await delay(20); assert.equal(f.core.seq, seq, 'CAS conflict does not overwrite the course automatically');
    await assert.rejects(publisher.resume({ expectedRevision: '0'.repeat(64) }), /conflict-resolution-required/);
    await publisher.resume({ expectedRevision: otherRevision }); assert.equal(publisher.status.ready, true);
    assert.equal(f.core.courseRevision, await streamCourseRevision(lesson));
  } finally { await f.close(); }
}

// A lost content response is reconciled by lease metadata, then a full snapshot. Never resend a patch.
{
  const f = fixture();
  try {
    const publisher = f.publisher(); await publisher.start();
    let lose = true;
    f.intercept = async (route, body) => {
      if (route === 'publish' && body.kind === 'patch' && lose) {
        lose = false; assert.equal((await f.post(body)).status, 202); throw new Error('private transport URL must not escape');
      }
    };
    await assert.rejects(publisher.publishPatch({ lesson: { title: 'Response lost' } }), /transport-error/);
    await until(() => publisher.status.ready && f.core.courseRevision === publisher.status.sourceRevision, 'uncertain content recovery');
    assert.equal(publishCalls(f).filter(call => call.body.kind === 'patch').length, 1);
    assert.equal(publishCalls(f).at(-1).body.kind, 'snapshot');
  } finally { await f.close(); }
}

// A lost action response must not replay even after reauthentication and a fresh full snapshot.
{
  const f = fixture();
  try {
    const publisher = f.publisher(); await publisher.start();
    f.intercept = async (route, body) => {
      if (route === 'publish' && body.kind === 'action') { assert.equal((await f.post(body)).status, 202); throw new Error('secret details'); }
    };
    await assert.rejects(publisher.publishAction(action(publisher)), /transport-error/);
    await until(() => publisher.status.ready, 'action transport recovery');
    assert.equal(publishCalls(f).filter(call => call.body.kind === 'action').length, 1);
    assert.equal(publishCalls(f).at(-1).body.kind, 'snapshot');
  } finally { await f.close(); }
}

// Lease renewal is serialized, bounded, and preserves the same actor/publisher identity.
{
  const f = fixture();
  try {
    const publisher = f.publisher({ leaseRenewMs: 20 }); await publisher.start();
    const before = f.calls.filter(call => call.route === 'lease').length;
    f.advance(10_000); await until(() => f.calls.filter(call => call.route === 'lease').length > before);
    assert.equal(f.core.lease.publisherId, publisher.publisherId); assert.equal(f.core.lease.needsSnapshot, false);
  } finally { await f.close(); }
}

// Bounded queue and cancellation abort both an in-flight transport and the control SSE.
{
  const f = fixture();
  try {
    const external = new AbortController();
    const publisher = f.publisher({ signal: external.signal, maxQueued: 1 }); await publisher.start();
    await publisher.tail; let began = false, cancelled = false;
    f.intercept = async (route, body, init) => {
      if (route === 'publish') {
        began = true;
        return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => { cancelled = true; reject(new Error('private')); }, { once: true }));
      }
    };
    const pending = publisher.publishSnapshot(session); pending.catch(() => {});
    await until(() => began);
    await assert.rejects(publisher.publishSnapshot(session), /publish-queue-full/);
    external.abort(); await assert.rejects(pending, /publisher-stopped/);
    assert.equal(cancelled, true); await until(() => f.core.connections.size === 0);
    assert.equal(publisher.status.state, 'stopped');
  } finally { await f.close(); }
}

// Actions waiting behind course work are checked at send time, not merely when enqueued.
{
  const f = fixture();
  try {
    const publisher = f.publisher(); await publisher.start(); await publisher.tail;
    let began = false, release;
    f.intercept = async (route, body) => {
      if (route === 'publish' && body.kind === 'snapshot') {
        began = true; await new Promise(resolve => { release = resolve; });
      }
    };
    const full = publisher.publishSnapshot(session); await until(() => began);
    const pendingAction = publisher.publishAction(action(publisher)); pendingAction.catch(() => {});
    f.advance(11_000); release(); await full;
    await assert.rejects(pendingAction, /action-expired/);
    assert.equal(publishCalls(f).filter(call => call.body.kind === 'action').length, 0);
  } finally { await f.close(); }
}

// A queued action belongs to its original control connection and cannot cross a reconnect.
{
  const f = fixture();
  try {
    const publisher = f.publisher(); await publisher.start(); await publisher.tail;
    let began = false, release;
    f.intercept = async (route, body) => {
      if (route === 'publish' && body.kind === 'snapshot') {
        began = true; await new Promise(resolve => { release = resolve; });
      }
    };
    const full = publisher.publishSnapshot(session); await until(() => began);
    const pendingAction = publisher.publishAction(action(publisher)); pendingAction.catch(() => {});
    const generation = publisher.generation;
    for (const connection of f.core.connections) if (connection.role === 'publisher') f.core.close(connection);
    await until(() => publisher.generation > generation);
    f.intercept = undefined; release(); await full;
    await assert.rejects(pendingAction, /snapshot-required/);
    await until(() => publisher.status.ready);
    assert.equal(publishCalls(f).filter(call => call.body.kind === 'action').length, 0);
  } finally { await f.close(); }
}

// Uncooperative injected header/fetch providers cannot defeat timeout or AbortSignal shutdown.
{
  const f = fixture();
  try {
    const publisher = f.publisher({ headers: () => new Promise(() => {}), requestTimeoutMs: 15, maxReconnects: 0 });
    await assert.rejects(publisher.start(), /reconnect-limit/);
    assert.equal(publisher.status.state, 'failed'); assert.equal(f.calls.length, 0);
    const controller = new AbortController();
    const second = f.publisher({ signal: controller.signal, fetch: () => new Promise(() => {}) });
    const starting = second.start(); starting.catch(() => {}); await delay(1); controller.abort();
    await assert.rejects(starting, /publisher-stopped/); await second.loop;
  } finally { await f.close(); }
}

// A server-side expiry after network transit drops only that action; course publishing stays usable.
{
  const f = fixture();
  try {
    const publisher = f.publisher(); await publisher.start();
    f.intercept = async (route, body) => {
      if (route === 'publish' && body.kind === 'action') f.advance(11_000);
    };
    await assert.rejects(publisher.publishAction(action(publisher)), /action-expired/);
    assert.equal(publisher.status.ready, true);
    f.intercept = undefined; await publisher.publishPatch({ lesson: { title: 'Still usable' } });
  } finally { await f.close(); }
}

// A control generation older than five seconds is not a recovery unless a full snapshot succeeded.
{
  const f = fixture();
  try {
    let attempts = 0;
    f.intercept = async route => {
      if (route === 'context') { f.advance(6000); attempts++; }
      if (route === 'publisher-events') return new Response('', { headers: { 'content-type': 'text/event-stream' } });
    };
    const publisher = f.publisher({ maxReconnects: 1 });
    await assert.rejects(publisher.start(), /reconnect-limit/);
    assert.equal(attempts, 2, 'one initial attempt plus exactly one retry, even for slow failures');
    assert.equal(publisher.defaultAgent, null, 'custom fetch creates no owned dispatcher');
    assert.equal(publisher.status.state, 'failed');
  } finally { await f.close(); }
}

// Auth headers are supplied afresh for every request, in memory, and never appear in status data.
{
  const f = fixture();
  try {
    let supplied = 0;
    const publisher = f.publisher({ headers: async () => { supplied++; return { 'x-synthetic-auth': 'test-only' }; } });
    await publisher.start();
    assert.equal(supplied, f.calls.length); assert.equal(f.calls.every(call => call.headers.get('x-synthetic-auth') === 'test-only'), true);
    assert.equal(JSON.stringify(f.statuses).includes('test-only'), false);
  } finally { await f.close(); }
}

// Malformed or wrongly scoped control streams fail closed without any upload.
{
  const f = fixture();
  try {
    f.intercept = async route => route === 'publisher-events'
      ? new Response('event: turing-stream\ndata: {"kind":"hello","schemaVersion":1,"ownerId":"other","streamId":"synthetic","epoch":"e","seq":0,"courseRevision":null}\n\n', { headers: { 'content-type': 'text/event-stream' } }) : undefined;
    const publisher = f.publisher(); await assert.rejects(publisher.start(), /invalid-control-event/);
    assert.equal(publishCalls(f).length, 0);
  } finally { await f.close(); }
}

// Explicit environment-only credentials: one exact named read, no guessing, trimming, files or token argv.
const syntheticToken = 'synthetic-publisher-key-for-test-only-0123456789';
const tokenEnv = 'TURING_SYNTHETIC_PUBLISH_TOKEN';
const httpsEndpoint = 'https://publisher.invalid/api/streams/synthetic/';
{
  let reads = 0;
  const environment = new Proxy({}, { get(target, name) {
    assert.equal(name, tokenEnv); reads++; return syntheticToken;
  }, ownKeys() { throw new Error('Environment enumeration is forbidden'); } });
  const headers = createPublisherHeaders(tokenEnv, environment);
  assert.equal(reads, 1);
  assert.deepEqual(headers(), { authorization: `Bearer ${syntheticToken}` });
  assert.deepEqual(headers(), { authorization: `Bearer ${syntheticToken}` }); assert.equal(reads, 1);
  assert.deepEqual(createPublisherHeaders(undefined, environment)(), {}); assert.equal(reads, 1);
  for (const token of ['', ' ', syntheticToken + '\n', ' ' + syntheticToken, syntheticToken + ' ',
    'x'.repeat(31), 'x'.repeat(257), 'x'.repeat(32) + '=', 'x'.repeat(32) + '/', 'x'.repeat(32) + '+', null, 123]) {
    assert.throws(() => createPublisherHeaders(tokenEnv, { [tokenEnv]: token }), /invalid-publish-token/);
  }
  assert.throws(() => createPublisherHeaders(tokenEnv, {}), /token-env-missing/);
  for (const name of ['', 'KEY=secret', '../key', '1KEY', 'BAD-NAME', 'A'.repeat(129)]) {
    assert.throws(() => createPublisherHeaders(name, environment), /invalid-token-env-name/);
  }
  assert.equal(parseArguments(['--endpoint', httpsEndpoint, '--file', 'sample.json', '--token-env', tokenEnv]).tokenEnv, tokenEnv);
  assert.throws(() => parseArguments(['--endpoint', endpoint, '--file', 'sample.json', '--token', syntheticToken]), /unknown-option/);
  assert.throws(() => parseArguments(['--endpoint', httpsEndpoint, '--file', 'sample.json', '--token-env', tokenEnv, '--token-env', tokenEnv]), /invalid-arguments/);
  assert.throws(() => parseArguments(['--endpoint', httpsEndpoint, '--file', 'sample.json', '--token-env', 'BAD-NAME']), /invalid-token-env-name/);
  for (const bad of ['http://publisher.invalid/api/streams/synthetic/', `${httpsEndpoint}?token=${syntheticToken}`,
    `https://user:${syntheticToken}@publisher.invalid/api/streams/synthetic/`, `${httpsEndpoint}#${syntheticToken}`]) {
    assert.throws(() => parseArguments(['--endpoint', bad, '--file', 'sample.json', '--token-env', tokenEnv]), /invalid-endpoint/);
  }
  // Invalid auth fails before trying to read even the explicitly selected source or making any request.
  await assert.rejects(runPublisherCLI(['--endpoint', httpsEndpoint, '--file', '/not-read/session.json', '--token-env', tokenEnv],
    { environment: {}, fetch: () => { throw new Error('Must not make a request'); } }), /token-env-missing/);
}

// Unknown server errors cannot escape through SDK .code, .message, or onStatus.reason, even if code-shaped.
{
  const f = fixture();
  try {
    f.intercept = async () => Response.json({ ok: false, error: syntheticToken }, { status: 401 });
    const publisher = f.publisher({ endpoint: httpsEndpoint, headers: createPublisherHeaders(tokenEnv, { [tokenEnv]: syntheticToken }) });
    await assert.rejects(publisher.start(), cause => cause.code === 'http-401' && cause.message === 'http-401');
    assert.equal(JSON.stringify(f.statuses).includes(syntheticToken), false);
    assert.equal(publisherCLIErrorCode(syntheticToken), 'request-failed');
    assert.equal(publisherCLIErrorCode(`/private/${syntheticToken}.json`), 'request-failed');
  } finally { await f.close(); }
}

// Endpoint and source boundaries: no query credentials, public HTTP, source discovery, or .env reads.
for (const bad of ['http://example.com/api/streams/a', 'https://user:password@example.com/api/streams/a',
  'https://example.com/api/streams/a?token=synthetic', 'https://example.com/api/streams/a#x', 'file:///api/streams/a',
  'https://example.com/api/streams/a/../../other', 'https://example.com/api/streams/a/publish']) {
  assert.throws(() => validatePublisherEndpoint(bad), /invalid-endpoint/);
}
assert.equal(validatePublisherEndpoint('https://example.com/api/streams/a').pathname, '/api/streams/a/');
assert.equal(validatePublisherEndpoint('http://[::1]/api/streams/a').hostname, '[::1]');
assert.throws(() => parseArguments([]), /invalid-arguments/);
for (const file of ['.env.json', '.envprivate.json', '.ENVtest.JSON']) {
  assert.throws(() => parseArguments(['--endpoint', endpoint, '--file', file]), /session-json-file-required/);
}
assert.throws(() => parseArguments(['--endpoint', 'https://example.com/api/streams/a/', '--file', 'sample.json']), /token-env-required/);
assert.throws(() => parseArguments(['--endpoint', endpoint, '--file', 'sample.json', '--watch', '--once']), /invalid-arguments/);
assert.equal(parseArguments(['--endpoint', endpoint, '--file', 'sample.json']).watch, false);
assert.throws(() => new CourseStreamPublisher({ endpoint, session: { ...session, token: 'synthetic' } }), /forbidden-field/);
assert.throws(() => new CourseStreamPublisher({ endpoint, session: { ...session, lesson: { ...lesson, title: 'x'.repeat(1024 * 1024) } } }), /payload-too-large/);
const directory = await mkdtemp(join(tmpdir(), 'turing-publisher-synthetic-'));
try {
  const file = join(directory, 'session.json'); await writeFile(file, JSON.stringify(session));
  assert.deepEqual(await readSessionFile(file), session);
  // Real CLI logic against an HTTPS-shaped mock fetch + real core, without DNS/TLS or external traffic.
  for (const failure of [false, true]) {
    const f = fixture(), logged = [];
    const stdout = process.stdout.write, stderr = process.stderr.write, previousExitCode = process.exitCode;
    process.stdout.write = process.stderr.write = chunk => { logged.push(String(chunk)); return true; };
    try {
      if (failure) f.intercept = async () => Response.json({ ok: false, error: syntheticToken }, { status: 401 });
      const run = runPublisherCLI(['--endpoint', httpsEndpoint, '--file', file, '--token-env', tokenEnv, '--once'],
        { environment: { [tokenEnv]: syntheticToken }, fetch: f.fetch });
      if (failure) await assert.rejects(run, cause => cause.code === 'http-401'); else await run;
      assert.ok(f.calls.length > 0);
      assert.equal(f.calls.every(call => call.headers.get('authorization') === `Bearer ${syntheticToken}`), true);
      assert.equal(JSON.stringify(f.calls.map(call => call.body)).includes(syntheticToken), false);
      const output = logged.join('');
      assert.equal(output.includes(syntheticToken), false); assert.equal(output.includes(file), false);
      assert.equal(output.includes(httpsEndpoint), false); assert.equal(/authorization|Bearer/.test(output), false);
      if (!failure) assert.match(output, /Full snapshot accepted/);
    } finally {
      process.stdout.write = stdout; process.stderr.write = stderr; process.exitCode = previousExitCode; await f.close();
    }
  }
  // Real loopback HTTP + a separate CLI process, with an explicitly selected synthetic input.
  const router = createLocalStreamRouter({ enabled: true, ownerId: 'synthetic-cli-owner' });
  const server = createServer((req, res) => { router(req, res).then(handled => { if (!handled) { res.writeHead(404); res.end(); } }); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const localEndpoint = `http://127.0.0.1:${server.address().port}/api/streams/cli-test/`;
    const viewer = await fetch(`${localEndpoint}events`), reader = viewer.body.getReader();
    assert.equal(wire(await reader.read()).kind, 'hello');
    const result = await promisify(execFile)(process.execPath, ['scripts/publish-course-stream.mjs', '--endpoint', localEndpoint, '--file', file, '--once'], { timeout: 5000 });
    assert.match(result.stdout, /Full snapshot accepted/);
    const full = wire(await reader.read()); assert.equal(full.kind, 'snapshot'); assert.equal(full.session.sessionId, session.sessionId);
    assert.equal(result.stdout.includes(file), false); assert.equal(result.stderr.includes(file), false);
    await reader.cancel();
  } finally { router.dispose(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await writeFile(file, 'x'.repeat(1024 * 1024 + 1)); await assert.rejects(readSessionFile(file), /invalid-session-file/);
} finally { await rm(directory, { recursive: true, force: true }); }
console.log('course-stream publisher: full/patch/action, viewer recovery, epoch/CAS/lease conflicts, lost-response safety, cancellation, bounds, explicit Bearer auth and CLI passed');
