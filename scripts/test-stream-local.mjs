import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { createLocalStreamRouter, isLoopbackAddress, localStreamOrigin } from '../server/stream-local.mjs';
import { STREAM_MAX_BYTES, streamCourseRevision } from '../worker/stream-protocol.mjs';
import { createStreamServer } from '../server/stream-server.mjs';

const lesson = { title: 'Synthetic local stream', nodes: [{ id: 'n', label: 'One' }], edges: [], steps: [] };
const revision = await streamCourseRevision(lesson);
const nextLesson = { ...lesson, title: 'Updated synthetic course' };
const nextRevision = await streamCourseRevision(nextLesson);
const deadline = (promise, ms = 3000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Test timed out')), ms); })])
    .finally(() => clearTimeout(timer));
};
const eventually = async predicate => {
  const end = Date.now() + 2000;
  while (!await predicate()) {
    assert.ok(Date.now() < end, 'Expected asynchronous socket cleanup');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

async function setup(options = {}, hostname = '127.0.0.1') {
  const router = createLocalStreamRouter({ enabled: true, ...options });
  const server = http.createServer(async (req, res) => {
    if (await router(req, res)) return;
    res.writeHead(404); res.end('legacy-fallback');
  });
  server.listen(0, hostname); await once(server, 'listening');
  const port = server.address().port;
  const host = hostname === '::1' ? `[::1]:${port}` : `127.0.0.1:${port}`;
  return { router, server, port, origin: `http://${host}`, host,
    close: async () => { router.dispose(); server.close(); server.closeIdleConnections(); await deadline(once(server, 'close')); } };
}
const get = (app, route, init = {}) => fetch(`${app.origin}/api/streams/test/${route}`, init);
const post = (app, route, value, init = {}) => get(app, route, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value), ...init,
});
async function jsonStatus(response, expected, code) {
  assert.equal(response.status, expected);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  const value = await response.json();
  if (code) assert.equal(value.error, code);
  return value;
}
async function openEvents(app, route = 'events', headers = {}) {
  const response = await get(app, route, { headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  return {
    response,
    next: () => deadline((async () => {
      for (;;) {
        const split = buffer.indexOf('\n\n');
        if (split !== -1) {
          const wire = buffer.slice(0, split); buffer = buffer.slice(split + 2);
          const line = wire.match(/^data: (.+)$/m);
          if (line) {
            assert.match(wire, /^event: turing-stream$/m);
            return { ...JSON.parse(line[1]), wire };
          }
          continue;
        }
        const { done, value } = await reader.read();
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    })()),
    close: () => reader.cancel(),
  };
}
const full = (epoch, baseRevision = null, extra = {}) => ({ schemaVersion: 1, epoch, publisherId: 'author',
  kind: 'snapshot', baseRevision, courseRevision: revision, session: { sessionId: 'synthetic', lesson }, ...extra });

// Uses the real HTTP listener, Web Request bridge and SSE parser. No worker mock transport.
test('HTTP/SSE full, patch, action, controls, new viewer and no course replay', async () => {
  let now = Date.now();
  const app = await setup({ ownerId: 'trusted-local-owner', relayOptions: { now: () => now } });
  const clients = [];
  try {
    const context = await jsonStatus(await get(app, 'context', { headers: { origin: app.origin,
      'x-owner-id': 'forged', 'x-actor-id': 'forged', 'x-forwarded-host': 'attacker.invalid' } }), 200);
    assert.deepEqual(context, { ok: true, schemaVersion: 1, ownerId: 'trusted-local-owner', streamId: 'test', permissions: { read: true, publish: true } });
    const publisher = await openEvents(app, 'publisher-events'); clients.push(publisher);
    const hello = await publisher.next();
    assert.equal(hello.kind, 'hello'); assert.equal(hello.seq, 0); assert.equal(hello.courseRevision, null);
    assert.equal(hello.ownerId, 'trusted-local-owner'); assert.equal(hello.streamId, 'test');
    assert.equal((await publisher.next()).reason, 'publisher-connected');
    const viewer = await openEvents(app); clients.push(viewer);
    assert.equal((await viewer.next()).needsSnapshot, true);
    assert.equal((await publisher.next()).reason, 'viewer-connected');
    const epoch = hello.epoch;
    await jsonStatus(await post(app, 'publish', { ...full(epoch), ownerId: 'forged', grant: { publish: true } }), 400, 'invalid-fields');
    await jsonStatus(await post(app, 'publish', full(epoch, null, { courseRevision: 'wrong' })), 400, 'revision-mismatch');
    const accepted = await jsonStatus(await post(app, 'publish', full(epoch)), 202);
    assert.equal(accepted.seq, 1);
    const snapshot = await viewer.next();
    assert.equal(snapshot.kind, 'snapshot'); assert.equal(snapshot.session.lesson.title, lesson.title);
    assert.equal(snapshot.ownerId, 'trusted-local-owner'); assert.equal(snapshot.publisherId, undefined);
    assert.match(snapshot.wire, new RegExp(`^id: ${epoch}:1$`, 'm'));
    await jsonStatus(await post(app, 'publish', full(epoch, null)), 409, 'base-revision-mismatch');
    await jsonStatus(await post(app, 'lease', { schemaVersion: 1, epoch, publisherId: 'competitor' }), 409, 'publisher-busy');
    const lease = await jsonStatus(await post(app, 'lease', { schemaVersion: 1, epoch, publisherId: 'author' }), 200);
    assert.equal(lease.needsSnapshot, false);
    await jsonStatus(await post(app, 'publish', { schemaVersion: 1, epoch, publisherId: 'author', kind: 'patch',
      baseRevision: revision, courseRevision: nextRevision, sessionId: 'synthetic', patch: { lesson: { title: nextLesson.title } } }), 202);
    const patch = await viewer.next();
    assert.equal(patch.kind, 'patch'); assert.equal(patch.seq, 2); assert.equal(patch.baseRevision, revision);
    const action = { schemaVersion: 1, epoch, publisherId: 'author', kind: 'action', baseRevision: nextRevision,
      courseRevision: nextRevision, expiresAt: now + 10000, action: { schemaVersion: 1, eventId: 'beat', sessionId: 'synthetic',
        courseRevision: nextRevision, diagramId: 'main', frames: [{ id: 'frame', title: 'Explain', text: 'Synthetic detail', focus: ['n'], demo: [] }] } };
    await jsonStatus(await post(app, 'publish', action), 202);
    assert.equal((await viewer.next()).kind, 'action');
    assert.equal((await jsonStatus(await post(app, 'publish', action), 200)).duplicate, true);
    now += 2001;
    const second = await openEvents(app, 'events', { 'last-event-id': `${epoch}:1` }); clients.push(second);
    const newHello = await second.next();
    assert.equal(newHello.kind, 'hello'); assert.equal(newHello.seq, 3); assert.equal(newHello.needsSnapshot, true);
    assert.equal(newHello.courseRevision, nextRevision); assert.equal(newHello.session, undefined); assert.equal(newHello.action, undefined);
    assert.equal((await publisher.next()).reason, 'viewer-connected');
    // Repeated snapshot requests coalesce; a later request produces a publisher control, never a server-held lesson.
    assert.equal((await jsonStatus(await post(app, 'snapshot-request', {}), 202)).notified, false);
    now += 2001;
    const requested = await jsonStatus(await post(app, 'snapshot-request', { ownerId: 'forged' }), 202);
    assert.equal(requested.notified, true); assert.equal(requested.waitingForPublisher, false);
    assert.equal((await publisher.next()).reason, 'viewer-requested');
    await jsonStatus(await post(app, 'publish', full(epoch, nextRevision, {
      courseRevision: nextRevision, session: { sessionId: 'synthetic', lesson: nextLesson },
    })), 202);
    for (const client of [viewer, second]) {
      const event = await client.next();
      assert.equal(event.kind, 'snapshot', 'Neither duplicate actions nor history are replayed'); assert.equal(event.seq, 4);
    }
    await publisher.close();
    await eventually(async () => (await (await post(app, 'snapshot-request', {})).json()).waitingForPublisher);
    const another = await fetch(`${app.origin}/api/streams/other/context`);
    assert.equal((await another.json()).streamId, 'other');
    const unrelated = await fetch(`${app.origin}/api/streams/other/events`);
    const unrelatedReader = unrelated.body.getReader();
    assert.match(new TextDecoder().decode((await unrelatedReader.read()).value), /"courseRevision":null/);
    await unrelatedReader.cancel();
  } finally { await Promise.all(clients.map(client => client.close().catch(() => {}))); await app.close(); }
});

async function rawRequest(app, { method = 'GET', path = '/api/streams/test/context', headers = {}, body, chunks } = {}) {
  return deadline(new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: app.port, method, path, headers: { host: app.host, ...headers } }, res => {
      const parts = [];
      res.on('data', part => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (chunks) for (const part of chunks) req.write(part);
    req.end(body);
  }));
}

test('loopback, strict Host and Origin, methods and explicit opt-in fail closed', async () => {
  for (const address of ['127.0.0.1', '127.2.3.4', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopbackAddress(address), true);
  for (const address of ['192.168.1.2', '::', '0.0.0.0', 'localhost', undefined, '127.0.0.1.evil', '::ffff:192.168.1.1']) assert.equal(isLoopbackAddress(address), false);
  const fake = { socket: { remoteAddress: '192.168.1.2' }, rawHeaders: ['Host', 'localhost'], headers: { host: 'localhost', 'x-forwarded-for': '127.0.0.1' } };
  assert.throws(() => localStreamOrigin(fake), /loopback-required/);
  const app = await setup();
  try {
    for (const host of ['attacker.invalid', 'localhost.attacker.invalid', '127.1', '2130706433', '0x7f000001', 'localhost.',
      'localhost:0', 'localhost:65536', 'localhost:xyz', 'user@localhost', 'localhost/path', '[::]', '::1', '127.0.0.2']) {
      const result = await rawRequest(app, { headers: { host } });
      assert.equal(result.status, 403, host); assert.match(result.body, /invalid-local-authority/, host);
    }
    for (const origin of ['https://127.0.0.1', 'http://attacker.invalid', 'null', `${app.origin}/`, '']) {
      const result = await rawRequest(app, { headers: { origin } });
      assert.equal(result.status, 403, origin);
    }
    for (const host of [app.host, 'localhost', 'localhost:80', '[::1]:1234']) {
      const result = await rawRequest(app, { headers: { host, origin: new URL(`http://${host}`).origin } });
      assert.equal(result.status, 200, host);
    }
    await jsonStatus(await get(app, 'context', { method: 'POST' }), 405, 'method-not-allowed');
    await jsonStatus(await get(app, 'publish'), 405, 'method-not-allowed');
    await jsonStatus(await get(app, 'unknown'), 404, 'not-found');
    await jsonStatus(await fetch(`${app.origin}/api/streams/bad%2Fscope/context`), 404, 'not-found');
    await jsonStatus(await get(app, 'events', { method: 'OPTIONS' }), 405, 'method-not-allowed');
    const external = await get(app, 'context', { headers: { origin: 'http://attacker.invalid', 'x-forwarded-host': app.host } });
    await jsonStatus(external, 403, 'cross-origin-forbidden');
    const old = await fetch(`${app.origin}/api/events`); assert.equal(await old.text(), 'legacy-fallback');
    // Duplicate authorities are rejected rather than interpreted differently by HTTP/proxy layers.
    const socket = net.connect(app.port, '127.0.0.1');
    let raw = ''; socket.setEncoding('utf8'); socket.on('data', chunk => { raw += chunk; });
    socket.write(`GET /api/streams/test/context HTTP/1.1\r\nHost: ${app.host}\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    await deadline(once(socket, 'close')); assert.match(raw, /^HTTP\/1\.1 (400|403) /);
  } finally { await app.close(); }
  const disabled = await setup({ enabled: false });
  try { await jsonStatus(await get(disabled, 'context'), 404, 'local-stream-disabled'); }
  finally { await disabled.close(); }
  const invalid = await setup({ ownerId: 'not/a/local/owner' });
  try { await jsonStatus(await get(invalid, 'context'), 503, 'invalid-local-owner'); }
  finally { await invalid.close(); }
});

test('bounded body bridge, content type, malformed UTF-8 and unfinished upload timeout', async () => {
  const app = await setup({ bodyTimeoutMs: 80 });
  try {
    await jsonStatus(await post(app, 'publish', {}, { headers: { 'content-type': 'text/plain' } }), 415, 'json-required');
    await jsonStatus(await get(app, 'publish', { method: 'POST', headers: { 'content-type': 'application/json' } }), 400, 'body-required');
    const bad = await rawRequest(app, { method: 'POST', path: '/api/streams/test/publish', headers: { 'content-type': 'application/json' }, body: Buffer.from([0xff]) });
    assert.equal(bad.status, 400); assert.match(bad.body, /invalid-utf8/);
    for (const route of ['publish', 'lease', 'snapshot-request']) {
      const limit = route === 'publish' ? STREAM_MAX_BYTES : 4096;
      const declared = await rawRequest(app, { method: 'POST', path: `/api/streams/test/${route}`,
        headers: { 'content-type': 'application/json', 'content-length': String(limit + 1) } });
      assert.equal(declared.status, 413, route);
      const chunked = await rawRequest(app, { method: 'POST', path: `/api/streams/test/${route}`,
        headers: { 'content-type': 'application/json' }, chunks: [Buffer.alloc(limit, 'x'), Buffer.from('x')] });
      assert.equal(chunked.status, 413, route);
    }
    const socket = net.connect(app.port, '127.0.0.1');
    let raw = ''; socket.setEncoding('utf8'); socket.on('data', chunk => { raw += chunk; });
    socket.write(`POST /api/streams/test/publish HTTP/1.1\r\nHost: ${app.host}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`);
    await deadline(once(socket, 'close')); assert.match(raw, /^HTTP\/1\.1 408 /); assert.match(raw, /request-timeout/);
    await jsonStatus(await get(app, 'context'), 200);
  } finally { await app.close(); }
});

test('SSE cancellation releases capacity, scope limit and shutdown close real sockets', async () => {
  const app = await setup({ maxStreams: 1, relayOptions: { maxViewers: 1, maxPublishers: 1 } });
  try {
    const first = await openEvents(app); await first.next();
    await jsonStatus(await get(app, 'events'), 429, 'connection-limit');
    await first.close();
    let second;
    await eventually(async () => {
      const response = await get(app, 'events');
      if (response.status === 429) { await response.arrayBuffer(); return false; }
      assert.equal(response.status, 200); second = response.body.getReader(); await second.read(); return true;
    });
    const publisher = await openEvents(app, 'publisher-events'); await publisher.next(); await publisher.next();
    await jsonStatus(await get(app, 'publisher-events'), 429, 'connection-limit');
    await publisher.close();
    await eventually(async () => (await (await post(app, 'snapshot-request', {})).json()).waitingForPublisher);
    await jsonStatus(await fetch(`${app.origin}/api/streams/other/events`), 429, 'stream-limit');
    app.router.dispose();
    assert.equal((await deadline(second.read())).done, true);
    await jsonStatus(await get(app, 'context'), 503, 'relay-unavailable');
  } finally { await app.close(); }
});

test('IPv6 loopback is allowed with bracketed authority', async () => {
  const app = await setup({}, '::1');
  try { await jsonStatus(await get(app, 'context', { headers: { origin: app.origin } }), 200); }
  finally { await app.close(); }
});

test('server integration serves new streams without creating legacy course files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'turing-local-stream-'));
  // Reserve a per-test port only long enough to hand it to this isolated child.
  const reserve = net.createServer(); reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = reserve.address().port; reserve.close(); await once(reserve, 'close');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { server } = await import('./server/index.mjs');
    server.listen(${port}, '127.0.0.1', () => console.log('READY'));
    process.once('SIGTERM', () => { server.closeAllConnections(); server.close(() => process.exit(0)); });
  `], { cwd: new URL('..', import.meta.url), env: { ...process.env, RUN_DIR: directory, TURING_STREAM_LOCAL: '1',
    TURING_STREAM_LOCAL_OWNER: 'integration-owner', TURING_CLOUD_SYNC: '0', LLM_PROVIDER: 'mock' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; });
  try {
    await deadline(new Promise((resolve, reject) => {
      child.stdout.on('data', chunk => { if (chunk.toString().includes('READY')) resolve(); });
      child.once('exit', code => reject(new Error(`Integration server exited ${code}: ${stderr}`)));
    }));
    const app = { origin: `http://127.0.0.1:${port}` };
    const context = await jsonStatus(await get(app, 'context'), 200);
    assert.equal(context.ownerId, 'integration-owner');
    const viewer = await openEvents(app); const hello = await viewer.next();
    await jsonStatus(await post(app, 'publish', full(hello.epoch)), 202);
    assert.equal((await viewer.next()).kind, 'snapshot');
    await viewer.close();
    assert.deepEqual(await readdir(directory), [], 'Stream route must not create a legacy RUN_DIR session or course cache');
    const health = await fetch(`${app.origin}/api/health`); assert.equal(health.status, 200);
    assert.equal((await health.json()).provider, 'mock');
    const source = await readFile(new URL('../server/index.mjs', import.meta.url), 'utf8');
    assert.ok(source.indexOf('await localStreams(req, res)') < source.indexOf('const url = (req.url'));
  } finally {
    child.kill('SIGTERM'); await deadline(once(child, 'exit')); await rm(directory, { recursive: true, force: true });
  }
});


test('CLI SIGTERM gracefully closes stream SSE, with bounded cleanup for legacy SSE', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'turing-local-stream-cli-'));
  const reserve = net.createServer(); reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = reserve.address().port; reserve.close(); await once(reserve, 'close');
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: new URL('..', import.meta.url),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', RUN_DIR: directory, TURING_STREAM_LOCAL: '1',
      TURING_CLOUD_SYNC: '0', LLM_PROVIDER: 'mock' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; });
  let legacyReader;
  try {
    await deadline(new Promise((resolve, reject) => {
      child.stdout.on('data', chunk => { if (chunk.toString().includes('图灵后端已启动')) resolve(); });
      child.once('exit', code => reject(new Error(`CLI exited ${code}: ${stderr}`)));
    }));
    const app = { origin: `http://127.0.0.1:${port}` };
    const viewer = await openEvents(app); await viewer.next();
    legacyReader = (await fetch(`${app.origin}/api/events`)).body.getReader(); await legacyReader.read();
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    assert.equal(await viewer.next(), null, 'Abort closes relay and HTTP stream cleanly');
    const [code, signal] = await deadline(exited);
    assert.equal(code, 0); assert.equal(signal, null);
  } finally {
    await legacyReader?.cancel().catch(() => {});
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    await rm(directory, { recursive: true, force: true });
  }
});


test('standalone server factory binds only loopback, rejects legacy routes and closes active SSE', async () => {
  const app = createStreamServer({ enabled: true });
  try {
    const address = await app.listen(0);
    assert.equal(address.address, '127.0.0.1');
    const local = { origin: `http://127.0.0.1:${address.port}` };
    for (const path of ['/api/events', '/api/session/current', '/api/health', '/api/chat']) {
      await jsonStatus(await fetch(local.origin + path), 404, 'not-found');
    }
    const viewer = await openEvents(local); await viewer.next();
    await app.close();
    assert.equal(await viewer.next(), null);
    assert.equal(app.server.listening, false);
    await app.close();
    await assert.rejects(app.listen(0), /closed/);
  } finally { await app.close(); }
});

test('standalone CLI has no legacy or filesystem imports, publishes only live and handles both stop signals', async () => {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const directory = await mkdtemp(join(tmpdir(), 'turing-stream-only-'));
    const runDir = join(directory, 'unused-run-directory');
    const guard = join(directory, 'guard.mjs');
    // Fail on actual module loading, not a source-text assertion. CI uses Node 24.
    await writeFile(guard, `
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, nextResolve) {
        const result = nextResolve(specifier, context);
        if ((result.url.includes('/server/') && !['/stream-server.mjs', '/stream-local.mjs'].some(name => result.url.endsWith(name)))
          || ['node:fs', 'node:fs/promises'].includes(result.url)) throw new Error('Unexpected legacy or filesystem import');
        return result;
      } });
    `);
    const child = spawn(process.execPath, ['--import', guard, 'server/stream-server.mjs'], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: '0', HOST: '0.0.0.0', RUN_DIR: runDir,
        TURING_STREAM_LOCAL: '1', TURING_STREAM_LOCAL_OWNER: 'standalone-owner', TURING_CLOUD_SYNC: '0',
        LLM_PROVIDER: 'invalid-must-not-be-loaded' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '', stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    try {
      const port = await deadline(new Promise((resolve, reject) => {
        child.stdout.on('data', chunk => {
          output += chunk;
          const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
          if (match) resolve(Number(match[1]));
        });
        child.once('exit', code => reject(new Error(`Standalone CLI exited ${code}: ${stderr}`)));
      }));
      const app = { origin: `http://127.0.0.1:${port}` };
      assert.equal((await jsonStatus(await get(app, 'context'), 200)).ownerId, 'standalone-owner');
      await jsonStatus(await fetch(`${app.origin}/api/session/current`), 404, 'not-found');
      const viewer = await openEvents(app); const hello = await viewer.next();
      await jsonStatus(await post(app, 'publish', full(hello.epoch)), 202);
      assert.equal((await viewer.next()).session.lesson.title, lesson.title);
      const exited = once(child, 'exit'); child.kill(signal);
      assert.equal(await viewer.next(), null);
      assert.deepEqual(await deadline(exited), [0, null]);
      assert.equal(stderr, ''); assert.doesNotMatch(output, /session-watch|provider/);
      await assert.rejects(readdir(runDir), { code: 'ENOENT' });
      assert.deepEqual(await readdir(directory), ['guard.mjs'], 'No course files or legacy directories are created');
    } finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
      await rm(directory, { recursive: true, force: true });
    }
  }
});
