import { isIP } from 'node:net';
import { StreamRelayCore, streamJSON } from '../worker/stream-relay-core.mjs';
import { STREAM_MAX_BYTES, streamError, streamIdOK } from '../worker/stream-protocol.mjs';
import { STREAM_GET_ROUTES, STREAM_ROUTE_RE } from '../shared/constants.ts';

// Inspect the connected socket, never Forwarded/X-Forwarded-For or a caller-supplied grant.
export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  if (address === '::1' || address === '0:0:0:0:0:0:0:1') return true;
  const ipv4 = address.startsWith('::ffff:') ? address.slice(7) : address;
  return isIP(ipv4) === 4 && ipv4.startsWith('127.');
}

function singleHeader(req, name) {
  let count = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2) if (req.rawHeaders[i].toLowerCase() === name) count++;
  if (count > 1) throw streamError(403, 'invalid-local-authority');
  return req.headers[name];
}

export function localStreamOrigin(req) {
  if (!isLoopbackAddress(req.socket.remoteAddress)) throw streamError(403, 'loopback-required');
  const host = singleHeader(req, 'host');
  const match = typeof host === 'string' && /^(localhost|127\.0\.0\.1|\[::1\])(?::([0-9]{1,5}))?$/i.exec(host);
  if (!match || (match[2] !== undefined && (Number(match[2]) < 1 || Number(match[2]) > 65535))) throw streamError(403, 'invalid-local-authority');
  const origin = new URL(`http://${host}`).origin;
  const supplied = singleHeader(req, 'origin');
  if (supplied !== undefined && supplied !== origin) throw streamError(403, 'cross-origin-forbidden');
  return origin;
}

// Collect at most the wire limit. Do not destroy IncomingMessage before an error response can flush.
function readNodeBody(req, limit, signal, timeoutMs) {
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > limit)) {
    throw streamError(413, 'payload-too-large');
  }
  if (signal.aborted || req.aborted) throw streamError(400, 'request-aborted');
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    const cleanup = () => {
      clearTimeout(timer);
      req.off('data', data); req.off('end', end); req.off('error', error); req.off('aborted', aborted);
      signal.removeEventListener('abort', aborted);
    };
    const error = cause => { cleanup(); req.pause(); reject(cause); };
    const aborted = () => error(streamError(400, 'request-aborted'));
    const data = chunk => {
      size += chunk.byteLength;
      if (size > limit) return error(streamError(413, 'payload-too-large'));
      chunks.push(chunk);
    };
    const end = () => { cleanup(); resolve(Buffer.concat(chunks, size)); };
    const timer = setTimeout(() => error(streamError(408, 'request-timeout')), timeoutMs);
    timer.unref?.();
    req.on('data', data); req.once('end', end); req.once('error', error); req.once('aborted', aborted);
    signal.addEventListener('abort', aborted, { once: true });
  });
}

function waitForDrain(res) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { res.off('drain', drained); res.off('close', closed); res.off('error', closed); };
    const drained = () => { cleanup(); resolve(); };
    const closed = () => { cleanup(); reject(streamError(400, 'request-aborted')); };
    res.once('drain', drained); res.once('close', closed); res.once('error', closed);
    if (res.destroyed) closed();
  });
}

async function writeNodeResponse(response, res, signal) {
  if (res.destroyed || signal.aborted) { await response.body?.cancel(); return; }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.flushHeaders();
  if (!response.body) { res.end(); return; }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (!res.destroyed && !signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) await waitForDrain(res);
    }
    if (!res.destroyed) res.end();
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Explicit, same-origin loopback mode. Defaults to ephemeral (no store); pass createStore for CLI local retention. */
export function createLocalStreamRouter({
  enabled = process.env.TURING_STREAM_LOCAL === '1',
  ownerId = process.env.TURING_STREAM_LOCAL_OWNER || 'local-owner',
  maxStreams = 32,
  bodyTimeoutMs = 10_000,
  relayOptions = {},
  createStore = null,
} = {}) {
  const cores = new Map(), restoring = new Map(), needsRestore = new Set(), active = new Set();
  let disposed = false;
  const triggerRestore = (streamId, core) => {
    let failed = false;
    const rawStore = core.__rawStore;
    if (!rawStore) return;
    core.__restoreFailed = () => { failed = true; };
    const pending = Promise.resolve().then(() => core.restore()).finally(() => {
      if (restoring.get(streamId) === pending) restoring.delete(streamId);
      if (failed && !core.retained && core.seq === 0) needsRestore.add(streamId);
      else needsRestore.delete(streamId);
    });
    restoring.set(streamId, pending);
  };
  const getOrCreateCore = async streamId => {
    let core = cores.get(streamId);
    if (!core) {
      if (cores.size >= maxStreams) throw streamError(429, 'stream-limit');
      const rawStore = typeof createStore === 'function' ? createStore(ownerId, streamId) : null;
      let targetCore;
      const store = rawStore ? {
        ...rawStore,
        async load() {
          try { return await rawStore.load(); }
          catch (cause) { targetCore?.__restoreFailed?.(); throw cause; }
        },
      } : null;
      core = new StreamRelayCore(store ? { ...relayOptions, store } : relayOptions);
      targetCore = core;
      core.__rawStore = rawStore;
      cores.set(streamId, core);
      if (store) triggerRestore(streamId, core);
    } else if (needsRestore.has(streamId) && !restoring.has(streamId) && !core.retained && core.seq === 0) {
      needsRestore.delete(streamId);
      triggerRestore(streamId, core);
    }
    const pending = restoring.get(streamId);
    if (pending) await pending;
    if (disposed || cores.get(streamId) !== core) throw streamError(503, 'relay-unavailable');
    return core;
  };
  const handle = async (req, res) => {
    const path = (req.url || '').split('?')[0];
    if (path !== '/api/streams' && !path.startsWith('/api/streams/')) return false;
    const controller = new AbortController(); active.add(controller);
    const abort = () => controller.abort();
    // IncomingMessage.close also fires when a normal GET body ends. Response.close tracks the SSE socket.
    req.once('aborted', abort); res.once('close', abort);
    let response;
    try {
      if (!enabled) throw streamError(404, 'local-stream-disabled');
      if (disposed) throw streamError(503, 'relay-unavailable');
      const origin = localStreamOrigin(req);
      const match = STREAM_ROUTE_RE.exec(path);
      if (!match) throw streamError(404, 'not-found');
      if (!streamIdOK(ownerId)) throw streamError(503, 'invalid-local-owner');
      const [, streamId, route] = match;
      const expected = STREAM_GET_ROUTES.has(route) ? 'GET' : 'POST';
      if (req.method !== expected) throw streamError(405, 'method-not-allowed');
      if (req.method === 'GET' && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] || 0) > 0)) {
        throw streamError(400, 'unexpected-body');
      }
      const body = req.method === 'POST' ? await readNodeBody(req, route === 'publish' ? STREAM_MAX_BYTES : 4096, controller.signal, bodyTimeoutMs) : undefined;
      if (route === 'context') {
        response = streamJSON({ ok: true, schemaVersion: 1, ownerId, streamId, permissions: { read: true, publish: true } });
      } else {
        const core = await getOrCreateCore(streamId);
        const request = new Request(`${origin}${req.url}`, {
          method: req.method, headers: req.headers, signal: controller.signal,
          ...(body?.byteLength ? { body } : {}),
        });
        const grant = { ownerId, streamId, actorId: 'local-process', read: true, publish: true,
          expiresAt: core.now() + core.options.connectionMs };
        response = await core.handle(request, grant);
      }
    } catch (error) {
      if (!error?.code) {
        console.error(JSON.stringify({ event: 'local-stream-unexpected-error', path, errorName: error?.name ?? 'Error' }));
      }
      response = streamJSON({ ok: false, error: error?.code ?? 'relay-unavailable' }, error?.status ?? 503,
        error?.status === 429 ? { 'retry-after': '2' } : {});
    }
    // Rejected/unfinished uploads cannot be reused safely. Flush the error, then close that connection.
    if (!req.complete) response.headers.set('connection', 'close');
    try { await writeNodeResponse(response, res, controller.signal); }
    catch { if (!res.destroyed) res.destroy(); }
    finally {
      abort(); active.delete(controller);
      req.off('aborted', abort); res.off('close', abort);
    }
    return true;
  };
  handle.dispose = () => {
    disposed = true;
    for (const controller of active) controller.abort();
    for (const core of cores.values()) core.dispose();
    cores.clear();
    restoring.clear();
    needsRestore.clear();
  };
  return handle;
}
