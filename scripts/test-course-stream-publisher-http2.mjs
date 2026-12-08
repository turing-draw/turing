// Local TLS regression only. Trust an ephemeral test certificate in the child process, never system trust.
import assert from 'node:assert/strict';
import { createSecureServer } from 'node:http2';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { StreamRelayCore } from '../worker/stream-relay-core.mjs';

const execute = promisify(execFile);
const dispatcherSnapshot = () => new Map(Object.getOwnPropertySymbols(globalThis)
  .filter(symbol => /^undici\.globalDispatcher\./.test(symbol.description || ''))
  .map(symbol => [symbol, Object.getOwnPropertyDescriptor(globalThis, symbol)]));
const assertDispatchersUnchanged = before => {
  const after = dispatcherSnapshot();
  assert.deepEqual([...after.keys()], [...before.keys()], 'SDK must not create global dispatcher symbols');
  for (const [symbol, descriptor] of before) {
    const current = after.get(symbol);
    assert.equal(current.value, descriptor.value, 'SDK must not replace an existing global dispatcher');
    assert.equal(current.writable, descriptor.writable);
    assert.equal(current.enumerable, descriptor.enumerable);
    assert.equal(current.configurable, descriptor.configurable);
  }
};
async function freshImportCheck(sdkURL) {
  const before = dispatcherSnapshot(), nativeFetch = globalThis.fetch;
  assert.equal(before.size, 0, 'fresh child has never initialized native fetch or Undici');
  const { CourseStreamPublisher } = await import(sdkURL);
  assertDispatchersUnchanged(before); assert.equal(globalThis.fetch, nativeFetch);
  const require = createRequire(import.meta.url);
  assert.equal(Object.keys(require.cache).some(path => /[\\/]undici[\\/]lib[\\/]global\.js$/.test(path)), false,
    'the pinned Agent dependency chain must not initialize Undici globals');
  const session = { sessionId: 'fresh-import', lesson: { title: 'Synthetic', nodes: [], edges: [], steps: [] } };
  const publisher = new CourseStreamPublisher({ endpoint: 'http://127.0.0.1:1/api/streams/fresh/', session });
  assertDispatchersUnchanged(before);
  publisher.stop(); await publisher.transportClosed;
  assert.equal(publisher.defaultAgent.destroyed, true); assertDispatchersUnchanged(before);
  const custom = new CourseStreamPublisher({ endpoint: 'http://127.0.0.1:1/api/streams/fresh/', session, fetch: () => { throw new Error('No network expected'); } });
  assert.equal(custom.defaultAgent, null); custom.stop(); await custom.transportClosed; assertDispatchersUnchanged(before);
  console.log('PASS fresh SDK import/construct/stop leaves native fetch and absent dispatcher symbols unchanged');
}
async function checkFreshChild() {
  // No node:http/http2, native fetch, or SDK import may precede the child snapshot.
  const code = `import assert from 'node:assert/strict'; import { createRequire } from 'node:module';
    const dispatcherSnapshot = ${dispatcherSnapshot}; const assertDispatchersUnchanged = ${assertDispatchersUnchanged};
    const run = ${freshImportCheck}; await run(${JSON.stringify(new URL('./lib/course-stream-publisher.mjs', import.meta.url).href)});`;
  const { stdout } = await execute(process.execPath, ['--input-type=module', '-e', code], { env: {}, timeout: 5000 });
  process.stdout.write(stdout);
}
if (process.argv[2] === '--fresh-import') {
  await checkFreshChild();
} else if (process.argv[2] !== '--tls-fixture') {
  await checkFreshChild();
  const directory = await mkdtemp(join(tmpdir(), 'turing-publisher-tls-'));
  try {
    const key = join(directory, 'synthetic.key'), cert = join(directory, 'synthetic.crt'), config = join(directory, 'synthetic.cnf');
    await writeFile(config, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n');
    await execute('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', config, '-keyout', key, '-out', cert], { timeout: 10_000 });
    const { stdout } = await execute(process.execPath, [fileURLToPath(import.meta.url), '--tls-fixture', key, cert], {
      env: { NODE_EXTRA_CA_CERTS: cert }, timeout: 15_000,
    });
    process.stdout.write(stdout);
  } finally { await rm(directory, { recursive: true, force: true }); }
} else {
  const core = new StreamRelayCore(), requests = [], sockets = new Set(), sessions = new Set();
  const grant = { ownerId: 'tls-owner', streamId: 'tls', actorId: 'synthetic', read: true, publish: true, expiresAt: Date.now() + 60_000 };
  const server = createSecureServer({ key: await readFile(process.argv[3]), cert: await readFile(process.argv[4]), allowHTTP1: true });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.on('session', session => { sessions.add(session); session.on('close', () => sessions.delete(session)); });
  let origin, denyContext = false;
  server.on('request', async (req, res) => {
    const route = req.url.split('/').at(-1); requests.push({ route, version: req.httpVersion });
    const abort = new AbortController(); res.on('close', () => abort.abort());
    try {
      let body = ''; for await (const chunk of req) body += chunk;
      const response = route === 'context' && denyContext ? Response.json({ ok: false, error: 'unauthorized' }, { status: 401 })
        : route === 'context' ? Response.json({ ok: true, schemaVersion: 1, ownerId: grant.ownerId, streamId: grant.streamId, permissions: { read: true, publish: true } })
        : await core.handle(new Request(`${origin}${req.url}`, { method: req.method, signal: abort.signal,
          headers: body ? { 'content-type': 'application/json' } : {}, ...(body ? { body } : {}) }), grant);
      res.writeHead(response.status, Object.fromEntries(response.headers)); res.flushHeaders();
      const reader = response.body?.getReader();
      if (!reader) { res.end(); return; }
      try {
        for (;;) { const chunk = await reader.read(); if (chunk.done) break; if (res.destroyed) break; res.write(chunk.value); }
        if (!res.destroyed) res.end();
      } finally { await reader.cancel().catch(() => {}); }
    } catch { if (!res.destroyed) res.destroy(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `https://127.0.0.1:${server.address().port}`;
  const endpoint = `${origin}/api/streams/tls/`, stop = new AbortController();
  const deadline = setTimeout(() => stop.abort(), 7000);
  let baselineReader, publisher, viewerReader;
  try {
    // On affected Node/undici, the old shared HTTP/2 pool cannot dispatch a nonempty POST while SSE stays open.
    const baseline = await fetch(`${endpoint}events`, { signal: stop.signal }); baselineReader = baseline.body.getReader();
    await baselineReader.read();
    const h2 = requests.at(-1).version === '2.0', beforePosts = requests.filter(value => value.route === 'snapshot-request').length;
    let response, timedOut = false;
    try { response = await fetch(`${endpoint}snapshot-request`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' },
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(400)]) }); await response.body?.cancel(); }
    catch (cause) { if (cause.name !== 'TimeoutError') throw cause; timedOut = true; }
    if (h2 && timedOut) assert.equal(requests.filter(value => value.route === 'snapshot-request').length, beforePosts, 'blocked POST never reaches the server');
    else assert.equal(response?.status, 202, 'unaffected Node version may already multiplex correctly');
    console.log(h2 && timedOut ? 'PASS reproduced shared native HTTP/2 SSE/POST stall' : 'PASS native transport is unaffected; regression still verifies SDK isolation');
    await baselineReader.cancel(); baselineReader = null;

    // Load the SDK after the native baseline so its dependency cannot mask Node's bundled transport.
    const globalBefore = dispatcherSnapshot();
    const { CourseStreamPublisher } = await import('./lib/course-stream-publisher.mjs');
    const viewer = await fetch(`${endpoint}events`, { signal: stop.signal }); viewerReader = viewer.body.getReader(); await viewerReader.read();
    const lesson = { title: 'Synthetic TLS publisher', nodes: [{ id: 'n', label: 'N' }], edges: [], steps: [] };
    const startIndex = requests.length;
    publisher = new CourseStreamPublisher({ endpoint, session: { sessionId: 'tls-session', lesson }, signal: stop.signal, requestTimeoutMs: 1500 });
    await publisher.start();
    assert.equal(publisher.status.ready, true);
    await publisher.publishPatch({ lesson: { title: 'Concurrent POST while control SSE remains open' } });
    assert.equal(publisher.status.ready, true);
    const writes = requests.slice(startIndex).filter(value => ['publisher-events', 'lease', 'publish'].includes(value.route));
    assert.ok(writes.filter(value => value.route === 'publish').length >= 2);
    assert.equal(writes.every(value => value.version === '1.1'), true, 'default SDK uses its own verified HTTP/1.1 transport');
    assertDispatchersUnchanged(globalBefore);
    const control = [...core.connections].find(value => value.role === 'publisher'); assert.ok(control);
    const before = requests.length; core.requestSnapshot('synthetic-live-control', true);
    const until = Date.now() + 1500;
    while (!requests.slice(before).some(value => value.route === 'publish')) { assert.ok(Date.now() < until, 'control SSE is still readable after POST'); await new Promise(resolve => setTimeout(resolve, 5)); }
    publisher.stop(); await publisher.transportClosed; assert.equal(publisher.defaultAgent.destroyed, true);
    denyContext = true;
    const denied = new CourseStreamPublisher({ endpoint, session: { sessionId: 'tls-session', lesson }, signal: stop.signal });
    await assert.rejects(denied.start(), /unauthorized/); await denied.transportClosed;
    assert.equal(denied.defaultAgent.destroyed, true, 'failed startup also destroys its owned Agent');
    console.log('PASS SDK default TLS transport: concurrent full/patch/control, unchanged global dispatcher, stop/fail destroy owned Agent');
  } finally {
    clearTimeout(deadline); publisher?.stop(); stop.abort();
    await Promise.all([baselineReader, viewerReader].filter(Boolean).map(reader => reader.cancel().catch(() => {})));
    await publisher?.transportClosed; core.dispose();
    for (const session of sessions) session.destroy(); for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
}
