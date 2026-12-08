import { randomUUID } from 'node:crypto';
// Import the pinned Agent module directly: Undici's barrel initializes process-wide dispatcher globals.
import Agent from 'undici/lib/dispatcher/agent.js';
import { STREAM_EVENT, STREAM_MAX_BYTES, assertStreamJSON, parseStreamPublish, streamCourseRevision,
  streamIdOK, streamObject } from '../../worker/stream-protocol.mjs';

const encoder = new TextEncoder();
const revisionOK = value => value === null || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const clone = value => JSON.parse(JSON.stringify(value));
export class CourseStreamPublisherError extends Error {
  constructor(code, status = 0) { super(code); this.name = 'CourseStreamPublisherError'; this.code = code; this.status = status; }
}
const error = (code, status) => new CourseStreamPublisherError(code, status);
const safeError = value => value instanceof CourseStreamPublisherError ? value : error('transport-error');
// Server diagnostics are untrusted: even a syntactically plausible code can be an echoed secret.
// Preserve only protocol-defined codes needed for recovery or a useful fixed diagnostic.
const serverErrorCodes = new Set(['unauthorized', 'forbidden', 'scope-mismatch', 'publisher-busy', 'snapshot-required',
  'epoch-mismatch', 'base-revision-mismatch', 'session-mismatch', 'event-id-conflict', 'action-dedupe-full',
  'action-expired-or-too-long', 'rate-limited', 'connection-limit', 'stream-limit', 'relay-unavailable',
  'stream-sequence-exhausted', 'stream-scope-not-configured', 'stream-publisher-not-configured',
  'stream-relay-not-configured', 'stream-not-found', 'not-found', 'cross-origin-forbidden', 'https-required',
  'invalid-stream-url', 'method-not-allowed', 'invalid-local-authority', 'loopback-required', 'local-stream-disabled',
  'invalid-local-owner', 'unexpected-body', 'request-aborted', 'request-timeout', 'payload-too-large',
  'invalid-lesson', 'revision-mismatch', 'invalid-json', 'invalid-lease', 'invalid-fields', 'payload-too-deep',
  'forbidden-field', 'invalid-course-json', 'invalid-envelope', 'invalid-session', 'invalid-patch',
  'session-title-mismatch', 'invalid-action', 'invalid-action-session', 'invalid-action-revision', 'invalid-kind',
  'json-required', 'body-required', 'invalid-utf8']);

const throwIfAborted = signal => { if (signal.aborted) throw error('publisher-stopped'); };

// Deliberately accept a stream endpoint, never a URL containing authentication or a source location.
export function validatePublisherEndpoint(value) {
  let url; try { url = new URL(value); } catch { throw error('invalid-endpoint'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password
    || url.search || url.hash || !/^\/api\/streams\/[A-Za-z0-9_-]{1,128}\/?$/.test(url.pathname)) throw error('invalid-endpoint');
  url.pathname = `${url.pathname.replace(/\/$/, '')}/`;
  return url;
}

function boundedJSON(value, max = STREAM_MAX_BYTES) {
  try { assertStreamJSON(value); } catch (cause) { throw error(cause.code || 'invalid-json'); }
  const raw = JSON.stringify(value);
  if (encoder.encode(raw).length > max) throw error('payload-too-large', 413);
  return raw;
}
function normalizedSession(session) {
  boundedJSON(session);
  try {
    const parsed = parseStreamPublish({ schemaVersion: 1, kind: 'snapshot', epoch: 'validation', publisherId: 'validation',
      baseRevision: null, courseRevision: '0'.repeat(64), session });
    boundedJSON(parsed); return parsed.session;
  } catch (cause) { throw error(cause.code || 'invalid-session', cause.status); }
}
function mergePatch(target, patch) {
  if (!streamObject(patch)) return clone(patch);
  const next = streamObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key]; else next[key] = mergePatch(next[key], value);
  }
  return next;
}
async function boundedResponse(response, max, signal) {
  const reader = response.body?.getReader();
  if (!reader) throw error('invalid-response');
  let size = 0; const chunks = [];
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      throwIfAborted(signal);
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > max) throw error('response-too-large');
      chunks.push(value);
    }
    throwIfAborted(signal);
    const joined = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(joined)); }
    catch { throw error('invalid-response'); }
  } finally {
    signal.removeEventListener('abort', cancel); await reader.cancel().catch(() => {}); reader.releaseLock();
  }
}
function abortable(promise, signal, onLateValue) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(error('request-cancelled'));
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(value => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) { onLateValue?.(value); return; }
      resolve(value);
    }, cause => { signal.removeEventListener('abort', abort); reject(cause); });
  });
}
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(error('publisher-stopped')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
}

/** A single in-memory authoritative source. It never discovers, reads, saves, or watches files. */
export class CourseStreamPublisher {
  constructor({ endpoint, session, publisherId = randomUUID(), fetch: fetcher,
    headers = () => ({}), signal, onStatus = () => {}, now = Date.now, leaseRenewMs = 10_000,
    requestTimeoutMs = 15_000, helloTimeoutMs = 15_000, controlIdleMs = 45_000,
    retryMinMs = 500, retryMaxMs = 10_000, maxReconnects = 6, maxQueued = 8,
    maxQueuedBytes = 2 * STREAM_MAX_BYTES } = {}) {
    this.endpoint = validatePublisherEndpoint(endpoint); this.streamId = this.endpoint.pathname.split('/')[3];
    if (!streamIdOK(publisherId) || (fetcher !== undefined && typeof fetcher !== 'function') || typeof headers !== 'function') throw error('invalid-options');
    for (const [name, value] of Object.entries({ leaseRenewMs, requestTimeoutMs, helloTimeoutMs, controlIdleMs,
      retryMinMs, retryMaxMs, maxQueued, maxQueuedBytes })) {
      if (!Number.isSafeInteger(value) || value < 1) throw error(`invalid-${name}`);
    }
    if (leaseRenewMs > 10_000 || !Number.isSafeInteger(maxReconnects) || maxReconnects < 0 || maxReconnects > 20) throw error('invalid-options');
    this.publisherId = publisherId; this.fetcher = fetcher ?? globalThis.fetch; this.headers = headers; this.onStatus = onStatus; this.now = now;
    this.options = { leaseRenewMs, requestTimeoutMs, helloTimeoutMs, controlIdleMs, retryMinMs, retryMaxMs, maxReconnects, maxQueued, maxQueuedBytes };
    this.source = normalizedSession(session); this.sourceRevision = null; this.controller = new AbortController();
    // Node's HTTP/2 fetch can queue a POST body behind an endless SSE (undici#5524).
    // Keep default transport local to this instance; never rewrite an injected fetch or the global dispatcher.
    this.defaultAgent = fetcher === undefined ? new Agent({ allowH2: false }) : null;
    this.tail = Promise.resolve(); this.queued = 0; this.queuedBytes = 0; this.state = 'idle'; this.ready = false;
    this.started = false; this.stopped = false; this.blocked = null; this.remote = null; this.confirmed = null;
    this.uncertain = null; this.snapshotWanted = false; this.snapshotPending = false; this.renewPending = false;
    this.firstReady = deferred(); this.firstReady.promise.catch(() => {}); this.helloWaiters = new Set();
    this.externalSignal = signal; this.externalAbort = () => this.stop();
    if (signal?.aborted) this.stop(); else signal?.addEventListener('abort', this.externalAbort, { once: true });
  }
  get status() {
    return Object.freeze({ state: this.state, reason: this.blocked, epoch: this.remote?.epoch ?? null,
      courseRevision: this.remote?.courseRevision ?? null, sourceRevision: this.sourceRevision,
      sessionId: this.source.sessionId, ready: this.ready });
  }
  notify(state, reason = this.blocked) {
    this.state = state;
    try { this.onStatus({ ...this.status, reason }); } catch { /* Observers cannot affect publication. */ }
  }
  async start() {
    if (this.stopped) throw error('publisher-stopped');
    if (this.started) return this.firstReady.promise;
    this.started = true; this.sourceRevision = await streamCourseRevision(this.source.lesson);
    throwIfAborted(this.controller.signal); this.notify('connecting');
    this.loop = this.controlLoop().catch(cause => { if (!this.stopped) this.fail(safeError(cause)); });
    this.leaseTimer = setInterval(() => this.scheduleRenew(), this.options.leaseRenewMs);
    this.leaseTimer.unref?.();
    return this.firstReady.promise;
  }
  stop() {
    if (this.stopped) return;
    this.stopped = true; this.ready = false; clearInterval(this.leaseTimer);
    this.controller.abort(); this.connection?.abort();
    this.transportClosed = this.defaultAgent?.destroy().catch(() => {}) ?? Promise.resolve();
    this.externalSignal?.removeEventListener('abort', this.externalAbort);
    this.firstReady.reject(error('publisher-stopped'));
    for (const waiter of this.helloWaiters) waiter.reject(error('publisher-stopped'));
    this.helloWaiters.clear(); this.notify('stopped');
  }
  fail(cause) { this.firstReady.reject(cause); this.stop(); this.notify('failed', cause.code); }
  enqueue(work, bytes = 0, system = false) {
    if (this.stopped || !this.started) return Promise.reject(error(this.stopped ? 'publisher-stopped' : 'publisher-not-started'));
    if (!system && (this.queued >= this.options.maxQueued || this.queuedBytes + bytes > this.options.maxQueuedBytes)) return Promise.reject(error('publish-queue-full', 429));
    if (!system) { this.queued++; this.queuedBytes += bytes; }
    const job = this.tail.then(async () => { throwIfAborted(this.controller.signal); return work(); });
    this.tail = job.catch(() => {}).finally(() => { if (!system) { this.queued--; this.queuedBytes -= bytes; } });
    return job;
  }
  async request(route, body, parentSignal = this.controller.signal, stream = false) {
    throwIfAborted(parentSignal);
    const controller = new AbortController();
    const abort = () => controller.abort(); parentSignal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, this.options.requestTimeoutMs);
    try {
      const supplied = await abortable(this.headers({ signal: controller.signal }), controller.signal);
      throwIfAborted(controller.signal);
      const headers = new Headers(supplied); headers.set('accept', stream ? 'text/event-stream' : 'application/json');
      if (body !== undefined) headers.set('content-type', 'application/json');
      const response = await abortable(this.fetcher(new URL(route, this.endpoint).href, { method: body === undefined ? 'GET' : 'POST',
        headers, ...(body === undefined ? {} : { body: boundedJSON(body) }), signal: controller.signal,
        redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        ...(this.defaultAgent ? { dispatcher: this.defaultAgent } : {}) }), controller.signal,
      late => { late.body?.cancel().catch(() => {}); });
      if (response.redirected) { await response.body?.cancel(); throw error('redirect-not-allowed'); }
      if (stream && response.ok) {
        if (!/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
          await response.body?.cancel(); throw error('invalid-control-stream');
        }
        // Keep the caller's cancellation wired for the lifetime of the stream.
        clearTimeout(timeout);
        return { response, release: () => { controller.abort(); parentSignal.removeEventListener('abort', abort); } };
      }
      const data = await boundedResponse(response, 16 * 1024, controller.signal);
      if (!response.ok) {
        const code = serverErrorCodes.has(data.error) ? data.error : `http-${response.status}`;
        const cause = error(code, response.status);
        const retry = response.headers.get('retry-after');
        if (response.status === 429 && /^\d{1,6}$/.test(retry || '')) cause.retryAfterMs = Math.min(60_000, Number(retry) * 1000);
        throw cause;
      }
      if (!streamObject(data) || data.ok !== true) throw error('invalid-response');
      return data;
    } catch (cause) {
      parentSignal.removeEventListener('abort', abort);
      if (parentSignal.aborted) throw error(this.stopped ? 'publisher-stopped' : 'control-reconnect');
      if (controller.signal.aborted) throw error('request-timeout');
      throw safeError(cause);
    } finally { clearTimeout(timeout); if (!stream) parentSignal.removeEventListener('abort', abort); }
  }
  async controlLoop() {
    let retries = 0;
    while (!this.stopped) {
      const connectedAt = this.now(); this.connection = new AbortController(); this.generation = (this.generation || 0) + 1; this.haveHello = false; this.ready = false;
      const stop = () => this.connection?.abort(); this.controller.signal.addEventListener('abort', stop, { once: true });
      let stream;
      try {
        const context = await this.request('context', undefined, this.connection.signal);
        if (context.schemaVersion !== 1 || !streamIdOK(context.ownerId) || context.streamId !== this.streamId || context.permissions?.publish !== true
          || (this.ownerId && context.ownerId !== this.ownerId)) throw error('invalid-context');
        this.ownerId = context.ownerId;
        stream = await this.request('publisher-events', undefined, this.connection.signal, true);
        this.notify(this.blocked ? 'conflict' : 'connected');
        await this.consumeControl(stream.response.body, this.connection.signal);
        if (!this.stopped) throw error('control-disconnected');
      } catch (cause) {
        if (this.stopped) return;
        const issue = safeError(cause); this.haveHello = false; this.ready = false;
        if ([401, 403].includes(issue.status) || ['invalid-context', 'invalid-control-event', 'invalid-control-stream', 'response-too-large'].includes(issue.code)) throw issue;
        // A long but never-ready connection is still a failed attempt, not proof of recovery.
        if (this.readyGeneration === this.generation && this.now() - connectedAt > 5000) retries = 0;
        if (retries++ >= this.options.maxReconnects) throw error('reconnect-limit');
        this.notify(this.blocked ? 'conflict' : 'reconnecting', this.blocked || issue.code);
        await pause(Math.max(this.retryAfterMs || 0, issue.retryAfterMs || 0,
          Math.min(this.options.retryMaxMs, this.options.retryMinMs * 2 ** (retries - 1))), this.controller.signal);
        this.retryAfterMs = 0;
      } finally {
        this.haveHello = false; this.ready = false; stream?.release(); this.connection.abort();
        this.controller.signal.removeEventListener('abort', stop);
      }
    }
  }
  async consumeControl(body, signal) {
    if (!body) throw error('invalid-control-stream');
    const reader = body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '', eventName = '', data = [], eventBytes = 0, first = true, timer;
    const cancel = () => { reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => this.connection.abort(), first ? this.options.helloTimeoutMs : this.options.controlIdleMs); };
    arm();
    try {
      for (;;) {
        const part = await reader.read(); if (part.done) break;
        if (signal.aborted) break;
        if (!first) arm(); buffer += decoder.decode(part.value, { stream: true });
        if (encoder.encode(buffer).length > 64 * 1024) throw error('response-too-large');
        let end;
        while ((end = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, end).replace(/\r$/, ''); buffer = buffer.slice(end + 1);
          if (line === '') {
            if (data.length) {
              if (eventName !== STREAM_EVENT) throw error('invalid-control-event');
              let value; try { value = JSON.parse(data.join('\n')); } catch { throw error('invalid-control-event'); }
              this.controlEvent(value, first); first = false; arm();
            }
            eventName = ''; data = []; eventBytes = 0;
          } else if (!line.startsWith(':')) {
            eventBytes += encoder.encode(line).length;
            if (eventBytes > 16 * 1024) throw error('response-too-large');
            const colon = line.indexOf(':'), field = colon < 0 ? line : line.slice(0, colon);
            const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
            if (field === 'event') eventName = value;
            else if (field === 'data') data.push(value);
          }
        }
      }
    } finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }
  controlEvent(value, first) {
    if (!streamObject(value) || value.schemaVersion !== 1 || value.ownerId !== this.ownerId || value.streamId !== this.streamId
      || !streamIdOK(value.epoch) || !Number.isSafeInteger(value.seq) || value.seq < 0 || !revisionOK(value.courseRevision)
      || !['hello', 'snapshot-required'].includes(value.kind) || (first && value.kind !== 'hello') || (!first && value.kind === 'hello')) throw error('invalid-control-event');
    if (first) {
      this.remote = { epoch: value.epoch, courseRevision: value.courseRevision, seq: value.seq };
      this.haveHello = true;
      for (const waiter of this.helloWaiters) waiter.resolve(); this.helloWaiters.clear();
    } else if (value.epoch !== this.remote.epoch) throw error('invalid-control-event');
    // Requests can precede our latest HTTP response. Never roll CAS metadata back to their revision.
    if (!this.blocked) this.scheduleSnapshot();
  }
  async waitHello() {
    if (this.haveHello) return;
    const waiter = deferred(); this.helloWaiters.add(waiter);
    const timer = setTimeout(() => waiter.reject(error('control-not-ready')), this.options.requestTimeoutMs);
    try { await waiter.promise; } finally { clearTimeout(timer); this.helloWaiters.delete(waiter); }
  }
  checkWritable() { if (this.blocked) throw error(this.blocked, 409); throwIfAborted(this.controller.signal); }
  async lease() {
    this.checkWritable(); await this.waitHello();
    const epoch = this.remote.epoch, previous = this.confirmed;
    const result = await this.request('lease', { schemaVersion: 1, epoch, publisherId: this.publisherId });
    if (result.epoch !== epoch || !revisionOK(result.courseRevision) || typeof result.needsSnapshot !== 'boolean'
      || !Number.isFinite(result.leaseExpiresAt)) throw error('invalid-response');
    // A prior successful/uncertain write is the only explanation we accept for a changed base.
    const allowed = previous?.epoch === epoch ? [previous.courseRevision, this.uncertain?.epoch === epoch ? this.uncertain.courseRevision : undefined]
      : previous ? [null, this.uncertain?.epoch === epoch ? this.uncertain.courseRevision : undefined] : [this.remote.courseRevision];
    if (!allowed.includes(result.courseRevision)) throw error('base-revision-mismatch', 409);
    this.remote = { ...this.remote, epoch, courseRevision: result.courseRevision };
    this.confirmed = { epoch, courseRevision: result.courseRevision }; this.uncertain = null;
    if (result.needsSnapshot) this.ready = false;
    return result;
  }
  envelope(kind, revision, extra) {
    return { schemaVersion: 1, kind, epoch: this.remote.epoch, publisherId: this.publisherId,
      baseRevision: this.remote.courseRevision, courseRevision: revision, ...extra };
  }
  async sendCourse(kind, extra) {
    this.checkWritable(); await this.lease();
    const generation = this.generation;
    if (!this.ready || kind === 'snapshot') { kind = 'snapshot'; extra = { session: this.source }; }
    const message = this.envelope(kind, this.sourceRevision, extra);
    try { parseStreamPublish(message); boundedJSON(message); }
    catch (cause) { throw error(cause.code || 'invalid-publish', cause.status); }
    this.uncertain = { epoch: message.epoch, courseRevision: message.courseRevision };
    const result = await this.request('publish', message);
    if (result.accepted !== true || result.epoch !== message.epoch || result.courseRevision !== message.courseRevision
      || !Number.isSafeInteger(result.seq) || result.seq < 1) throw error('invalid-response');
    this.confirmed = { epoch: result.epoch, courseRevision: result.courseRevision }; this.uncertain = null;
    // A newer control connection invalidates the old response's readiness, never its local source.
    if (this.haveHello && this.generation === generation && this.remote.epoch === message.epoch) {
      this.remote = { ...this.confirmed, seq: result.seq }; this.ready = true; this.readyGeneration = generation; this.notify('ready'); this.firstReady.resolve(this.status);
    }
    return result;
  }
  handlePublishError(cause, action = false) {
    const issue = safeError(cause);
    if (action && (issue.status === 400 || ['event-id-conflict', 'action-dedupe-full'].includes(issue.code))) return issue;
    this.ready = false;
    if (['base-revision-mismatch', 'publisher-busy', 'session-mismatch'].includes(issue.code)) {
      this.blocked = issue.code; this.firstReady.reject(issue); this.notify('conflict'); this.haveHello = false; this.connection?.abort();
    } else if ([401, 403].includes(issue.status)) this.fail(issue);
    else if (issue.status === 409 || issue.status === 429 || issue.status >= 500
      || ['transport-error', 'request-timeout', 'invalid-response', 'control-not-ready'].includes(issue.code)) {
      this.retryAfterMs = issue.retryAfterMs || 0; this.haveHello = false; this.connection?.abort();
    } else if (issue.code !== 'publisher-stopped') this.fail(issue);
    return issue;
  }
  scheduleSnapshot() {
    this.snapshotWanted = true;
    if (this.snapshotPending || this.stopped || this.blocked) return;
    this.snapshotPending = true;
    this.enqueue(async () => {
      // Coalesce hello + its immediately following snapshot-required before beginning an upload.
      await pause(0, this.controller.signal);
      this.snapshotWanted = false;
      try { await this.sendCourse('snapshot', { session: this.source }); }
      catch (cause) { this.handlePublishError(cause); }
    }, 0, true).finally(() => {
      this.snapshotPending = false;
      if (this.snapshotWanted && !this.blocked && !this.stopped && this.haveHello) this.scheduleSnapshot();
    }).catch(() => {});
  }
  scheduleRenew() {
    if (!this.ready || this.blocked || this.stopped || this.renewPending) return;
    this.renewPending = true;
    this.enqueue(async () => {
      try { const result = await this.lease(); if (result.needsSnapshot) this.scheduleSnapshot(); }
      catch (cause) { this.handlePublishError(cause); }
    }, 0, true).finally(() => { this.renewPending = false; }).catch(() => {});
  }
  publishSnapshot(session = this.source) {
    let next; try { next = normalizedSession(session); } catch (cause) { return Promise.reject(cause); }
    return this.enqueue(async () => {
      this.checkWritable(); this.source = next; this.sourceRevision = await streamCourseRevision(next.lesson);
      try { return await this.sendCourse('snapshot', { session: next }); }
      catch (cause) { throw this.handlePublishError(cause); }
    }, encoder.encode(JSON.stringify(next)).length);
  }
  publishPatch(patch) {
    let raw; try { raw = boundedJSON(patch, 256 * 1024); } catch (cause) { return Promise.reject(cause); }
    const captured = JSON.parse(raw);
    return this.enqueue(async () => {
      this.checkWritable();
      if (!streamObject(captured) || Object.keys(captured).some(key => !['title', 'lesson'].includes(key))) throw error('invalid-patch');
      const merged = mergePatch(this.source, captured);
      if (!Object.hasOwn(captured, 'title')) delete merged.title;
      const next = normalizedSession(merged), revision = await streamCourseRevision(next.lesson);
      // Validate the delta as well as its resulting full lesson before changing the local authority.
      try { parseStreamPublish({ schemaVersion: 1, kind: 'patch', epoch: 'validation', publisherId: this.publisherId,
        baseRevision: this.sourceRevision, courseRevision: revision, sessionId: next.sessionId, patch: captured }); }
      catch (cause) { throw error(cause.code || 'invalid-patch', cause.status); }
      this.source = next; this.sourceRevision = revision;
      try { return await this.sendCourse('patch', { sessionId: next.sessionId, patch: captured }); }
      catch (cause) { throw this.handlePublishError(cause); }
    }, encoder.encode(raw).length);
  }
  publishAction(action, { expiresAt = this.now() + 10_000 } = {}) {
    let raw; try { raw = boundedJSON(action, 64 * 1024); } catch (cause) { return Promise.reject(cause); }
    const captured = JSON.parse(raw), generation = this.generation;
    return this.enqueue(async () => {
      this.checkWritable();
      if (generation !== this.generation || !this.ready || !this.haveHello) throw error('snapshot-required', 409);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now() || expiresAt > this.now() + 30_000) throw error('action-expired-or-too-long', 400);
      if (captured.sessionId !== this.source.sessionId || captured.courseRevision !== this.sourceRevision
        || this.remote.courseRevision !== this.sourceRevision) throw error('invalid-action-revision', 400);
      const message = this.envelope('action', this.sourceRevision, { expiresAt, action: captured });
      try { parseStreamPublish(message); } catch (cause) { throw error(cause.code || 'invalid-action', cause.status); }
      try {
        const result = await this.request('publish', message);
        if (result.epoch !== message.epoch || !Number.isSafeInteger(result.seq) || result.seq < 1
          || !(result.accepted === true || result.duplicate === true)) throw error('invalid-response');
        return result;
      } catch (cause) { throw this.handlePublishError(cause, true); }
      // Intentionally no retry, including when a response was lost. A new intent needs a new eventId.
    }, encoder.encode(raw).length);
  }
  /** Explicit coordination after conflict: inspect status first, then agree to this exact refreshed base. */
  resume({ expectedRevision } = {}) {
    return this.enqueue(async () => {
      await this.waitHello();
      if (!this.blocked || !revisionOK(expectedRevision) || expectedRevision !== this.remote.courseRevision) throw error('conflict-resolution-required', 409);
      this.blocked = null; this.confirmed = { epoch: this.remote.epoch, courseRevision: expectedRevision }; this.uncertain = null;
      try { return await this.sendCourse('snapshot', { session: this.source }); }
      catch (cause) { throw this.handlePublishError(cause); }
    });
  }
}
