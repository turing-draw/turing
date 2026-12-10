import { STREAM_MAX_BYTES, encodeStreamEvent, parseStreamPublish, readStreamBody, streamCourseRevision,
  streamError, streamIdOK, streamObject } from './stream-protocol.mjs';
import { COURSE_CACHE_FORMAT, verifyCourseCacheRecord } from '../src/lib/course-cache-schema.mjs';
import { mergeCourseSessionPatch } from '../src/lib/course-stream-state.mjs';
import { ACTION_TTL_MS, STREAM_PUBLISH_ROUTES } from '../shared/constants.ts';

const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
export const streamJSON = (body, status = 200, extra = {}) => Response.json(body, { status, headers: { ...headers, ...extra } });
const replyError = (error, streamId = '') => {
  if (!error?.code) {
    console.error(JSON.stringify({ event: 'stream-relay-unexpected-error', streamId, errorName: error?.name ?? 'Error' }));
  }
  return streamJSON({ ok: false, error: error?.code ?? 'relay-unavailable' }, error?.status ?? 503,
    error?.status === 429 ? { 'retry-after': '2' } : {});
};
const defaults = { leaseMs: 30_000, actionTtlMs: ACTION_TTL_MS, connectionMs: 300_000, heartbeatMs: 15_000,
  maxViewers: 16, maxPublishers: 2, queueBytes: 2 * STREAM_MAX_BYTES + 8192, maxActions: 256,
  requestBurst: 80, requestsPerSecond: 20, byteBurst: 4 * STREAM_MAX_BYTES, bytesPerSecond: 2 * STREAM_MAX_BYTES };

// Coordination (epoch, seq, lease, revision) stays ephemeral. With a `store`, the relay also keeps exactly one
// verified full course (the last accepted state) so a reader can open it while no publisher is online.
// No patch history, actions, durable cursor or credentials are stored. Without a store nothing is retained.
export class StreamRelayCore {
  // Workers timers require their global receiver; do not call a stored builtin as this.setTimer().
  constructor({ now = Date.now, epoch = crypto.randomUUID(), setTimeoutImpl = (...args) => setTimeout(...args), clearTimeoutImpl = timer => clearTimeout(timer), store = null, ...options } = {}) {
    this.store = store; this.retained = null; this.retainedSaved = false;
    this.snapshotTimer = null; this.disposed = false; this.setTimer = setTimeoutImpl; this.clearTimer = clearTimeoutImpl;
    this.now = now; this.epoch = epoch; this.options = { ...defaults, ...options };
    this.seq = 0; this.courseRevision = null; this.sessionId = null; this.scope = null; this.lease = null;
    this.connections = new Set(); this.actions = new Map(); this.lastSnapshotRequest = -Infinity;
    this.bucketAt = now(); this.requests = this.options.requestBurst; this.bytes = this.options.byteBurst;
  }
  /** Load the stored course once, before the first request. Invalid or foreign records are ignored. */
  async restore() {
    if (!this.store) return null;
    let record = null;
    try {
      const raw = await this.store.load();
      if (raw) record = await verifyCourseCacheRecord(typeof raw === 'string' ? JSON.parse(raw) : raw);
    } catch { record = null; }
    if (record && !this.retained) {
      this.retained = record;
      this.retainedSaved = true;
      // The retained course occupies seq 1 of a fresh epoch, so a reader can receive it as an ordinary snapshot.
      if (this.seq === 0) this.seq = 1;
    }
    return record;
  }
  // Called synchronously at the state transition, so storage writes keep publish order.
  persist(record) {
    const previous = this.retained;
    const wasSaved = this.retainedSaved;
    this.retained = record;
    if (!this.store) return null;
    if (record && previous && wasSaved && record.courseRevision === previous.courseRevision && record.session.sessionId === previous.session.sessionId) return null;
    this.retainedSaved = false;
    try {
      return Promise.resolve(record ? this.store.save(JSON.stringify(record)) : this.store.clear())
        .then(result => {
          if (result !== false && this.retained === record) this.retainedSaved = true;
          return result !== false;
        })
        .catch(() => false);
    }
    catch { return null; }
  }
  replayable() {
    const record = this.retained;
    return !!record && this.seq > 0 && !!this.scope && record.scope.ownerId === this.scope.ownerId && record.scope.streamId === this.scope.streamId;
  }
  async nextRetained(message) {
    if (!this.store) return null;
    const scope = this.scope;
    try {
      if (message.kind === 'snapshot') {
        return { base: this.retained, record: await verifyCourseCacheRecord({ format: COURSE_CACHE_FORMAT, scope, courseRevision: message.courseRevision, session: message.session }) };
      }
      if (message.kind === 'patch') {
        const base = this.retained;
        if (!base || base.session.sessionId !== message.sessionId || base.courseRevision !== message.baseRevision) return { base, record: null };
        const session = mergeCourseSessionPatch(base.session, message.patch);
        return { base, record: await verifyCourseCacheRecord({ format: COURSE_CACHE_FORMAT, scope, courseRevision: message.courseRevision, session }) };
      }
    } catch { return { base: this.retained, record: null }; }
    return null;
  }
  envelope(kind, data = {}) { return { schemaVersion: 1, ...this.scope, epoch: this.epoch, seq: this.seq, kind, ...data }; }
  budget(bytes = 0, request = false) {
    const elapsed = Math.max(0, this.now() - this.bucketAt) / 1000; this.bucketAt = this.now();
    this.requests = Math.min(this.options.requestBurst, this.requests + elapsed * this.options.requestsPerSecond);
    this.bytes = Math.min(this.options.byteBurst, this.bytes + elapsed * this.options.bytesPerSecond);
    if ((request && this.requests < 1) || this.bytes < bytes) throw streamError(429, 'rate-limited');
    if (request) this.requests--; this.bytes -= bytes;
  }
  checkGrant(grant) {
    if (this.disposed) throw streamError(503, 'relay-unavailable');
    if (!grant || !streamIdOK(grant.ownerId) || !streamIdOK(grant.streamId) || typeof grant.actorId !== 'string'
      || !grant.actorId || !Number.isFinite(grant.expiresAt) || grant.expiresAt <= this.now()) throw streamError(401, 'unauthorized');
    const scope = { ownerId: grant.ownerId, streamId: grant.streamId };
    if (this.scope && (this.scope.ownerId !== scope.ownerId || this.scope.streamId !== scope.streamId)) throw streamError(403, 'scope-mismatch');
    this.scope = scope;
  }
  close(connection, reason) {
    if (!this.connections.delete(connection)) return;
    clearInterval(connection.ping); clearTimeout(connection.deadline);
    connection.signal?.removeEventListener('abort', connection.abort);
    try { if (reason) connection.controller.error(new Error(reason)); else connection.controller.close(); } catch { /* closed */ }
  }
  send(connection, bytes) {
    if (connection.expiresAt <= this.now()) { this.close(connection, 'reauthenticate'); return; }
    if (connection.controller.desiredSize < bytes.byteLength) { this.close(connection, 'slow-consumer'); return; }
    try { connection.controller.enqueue(bytes); } catch { this.close(connection); }
  }
  broadcast(event, role = 'viewer') {
    const wire = encodeStreamEvent(event);
    for (const connection of this.connections) if (connection.role === role) this.send(connection, wire);
  }
  requestSnapshot(reason, force = false) {
    if (this.disposed) return false;
    const remaining = 2000 - (this.now() - this.lastSnapshotRequest);
    if (!force && remaining > 0) {
      // Coalesce a burst, but retain its trailing request: a late new viewer missed the earlier full.
      if (this.snapshotTimer === null) {
        this.snapshotTimer = this.setTimer(() => { this.snapshotTimer = null; this.requestSnapshot('coalesced-viewer-request', true); }, remaining);
        this.snapshotTimer.unref?.();
      }
      return false;
    }
    if (this.snapshotTimer !== null) this.clearTimer(this.snapshotTimer);
    this.snapshotTimer = null;
    this.lastSnapshotRequest = this.now();
    this.broadcast(this.envelope('snapshot-required', { courseRevision: this.courseRevision, reason }), 'publisher');
    return true;
  }
  connect(role, grant, signal) {
    const cap = role === 'viewer' ? this.options.maxViewers : this.options.maxPublishers;
    if ([...this.connections].filter(c => c.role === role).length >= cap) throw streamError(429, 'connection-limit');
    if (signal?.aborted) throw streamError(400, 'request-aborted');
    let connection;
    const readable = new ReadableStream({
      start: controller => {
        connection = { controller, role, signal, expiresAt: Math.min(grant.expiresAt, this.now() + this.options.connectionMs) };
        this.connections.add(connection);
        connection.abort = () => this.close(connection);
        signal?.addEventListener('abort', connection.abort, { once: true });
        // A retained course is sent as the snapshot at the current seq; hello is the position just before it.
        const replay = role === 'viewer' && this.replayable();
        const hello = this.envelope('hello', { courseRevision: this.courseRevision, needsSnapshot: true });
        this.send(connection, encodeStreamEvent(replay ? { ...hello, seq: this.seq - 1 } : hello));
        if (replay && this.connections.has(connection)) {
          this.send(connection, encodeStreamEvent(this.envelope('snapshot', { courseRevision: this.retained.courseRevision, session: this.retained.session })));
        }
        if (role === 'publisher') this.send(connection, encodeStreamEvent(this.envelope('snapshot-required', { courseRevision: this.courseRevision, reason: 'publisher-connected' })));
        else this.requestSnapshot('viewer-connected');
        if (!this.connections.has(connection)) return;
        connection.ping = setInterval(() => this.send(connection, new TextEncoder().encode(': keepalive\n\n')), this.options.heartbeatMs);
        connection.deadline = setTimeout(() => this.close(connection), Math.max(1, connection.expiresAt - this.now()));
        connection.ping.unref?.(); connection.deadline.unref?.();
      },
      cancel: () => this.close(connection),
    }, { highWaterMark: this.options.queueBytes, size: chunk => chunk.byteLength });
    return new Response(readable, { headers: { ...headers, 'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no' } });
  }
  acquireLease(grant, publisherId, allowAcquire) {
    const active = this.lease && this.lease.expiresAt > this.now();
    const same = active && this.lease.actorId === grant.actorId && this.lease.publisherId === publisherId;
    if (active && !same) throw streamError(409, 'publisher-busy');
    if (!same) {
      if (!allowAcquire) throw streamError(409, 'snapshot-required');
      this.lease = { actorId: grant.actorId, publisherId, needsSnapshot: true };
    }
    this.lease.expiresAt = this.now() + this.options.leaseMs;
    return this.lease;
  }
  async publish(raw, grant) {
    const message = parseStreamPublish(raw);
    // Validation supplies lesson defaults, so also bound the normalized outgoing payload.
    if (new TextEncoder().encode(JSON.stringify(message)).byteLength > STREAM_MAX_BYTES) throw streamError(413, 'payload-too-large');
    if (message.kind === 'snapshot') {
      let hash;
      try { hash = await streamCourseRevision(message.session.lesson); } catch { throw streamError(400, 'invalid-lesson'); }
      if (hash !== message.courseRevision) throw streamError(400, 'revision-mismatch');
    }
    // Verified before the transition (hashing awaits). A concurrent change of the base invalidates it below.
    const retained = message.kind === 'action' ? null : await this.nextRetained(message);
    // Recheck all concurrent state after hashing. No await in the state transition below.
    this.checkGrant(grant);
    if (message.epoch !== this.epoch) throw streamError(409, 'epoch-mismatch');
    if (message.baseRevision !== this.courseRevision) throw streamError(409, 'base-revision-mismatch');
    if (message.kind !== 'snapshot' && (!this.sessionId || (message.sessionId ?? message.action.sessionId) !== this.sessionId)) throw streamError(409, 'session-mismatch');
    if (message.kind === 'action' && (message.expiresAt <= this.now() || message.expiresAt > this.now() + this.options.actionTtlMs)) throw streamError(400, 'action-expired-or-too-long');
    const lease = this.acquireLease(grant, message.publisherId, message.kind === 'snapshot');
    if (lease.needsSnapshot && message.kind !== 'snapshot') throw streamError(409, 'snapshot-required');
    if (message.kind === 'action') {
      const fingerprint = JSON.stringify(message.action), old = this.actions.get(message.action.eventId);
      if (old) {
        if (old.fingerprint !== fingerprint) throw streamError(409, 'event-id-conflict');
        return streamJSON({ ok: true, duplicate: true, epoch: this.epoch, seq: old.seq }, 200);
      }
      if (this.actions.size >= this.options.maxActions) throw streamError(429, 'action-dedupe-full');
    }
    if (this.seq >= Number.MAX_SAFE_INTEGER) throw streamError(503, 'stream-sequence-exhausted');
    const changed = this.courseRevision !== message.courseRevision || (message.kind === 'snapshot' && this.sessionId !== message.session.sessionId);
    if (changed) this.actions.clear();
    this.courseRevision = message.courseRevision;
    if (message.kind === 'snapshot') { this.sessionId = message.session.sessionId; lease.needsSnapshot = false; }
    const saved = retained ? this.persist(retained.base === this.retained || message.kind === 'snapshot' ? retained.record : null) : null;
    this.seq++;
    const acceptedSeq = this.seq;
    const acceptedRevision = this.courseRevision;
    const acceptedLeaseExpiresAt = lease.expiresAt;
    const { publisherId: _publisherId, baseRevision, epoch: _epoch, schemaVersion: _schemaVersion, ...payload } = message;
    const event = this.envelope(message.kind, { ...payload, ...(message.kind === 'patch' ? { baseRevision } : {}) });
    if (message.kind === 'action') this.actions.set(message.action.eventId, { fingerprint: JSON.stringify(message.action), seq: acceptedSeq });
    this.broadcast(event);
    // Durable before the publisher is told it was accepted. A storage failure never rejects the live update.
    if (saved) await saved;
    return streamJSON({ ok: true, accepted: true, epoch: this.epoch, seq: acceptedSeq, courseRevision: acceptedRevision,
      leaseExpiresAt: acceptedLeaseExpiresAt }, 202);
  }
  async handle(request, grant) {
    try {
      this.checkGrant(grant); this.budget(0, true);
      const path = new URL(request.url).pathname;
      const prefix = `/api/streams/${grant.streamId}/`;
      if (!path.startsWith(prefix)) throw streamError(404, 'not-found');
      const route = path.slice(prefix.length);
      const publisher = STREAM_PUBLISH_ROUTES.has(route);
      if (!(publisher ? grant.publish : grant.read)) throw streamError(403, 'forbidden');
      if (request.method === 'GET' && (route === 'events' || route === 'publisher-events')) return this.connect(publisher ? 'publisher' : 'viewer', grant, request.signal);
      if (request.method === 'POST' && route === 'snapshot-request') {
        const notified = this.requestSnapshot('viewer-requested');
        return streamJSON({ ok: true, notified, waitingForPublisher: ![...this.connections].some(c => c.role === 'publisher') }, 202);
      }
      if (request.method === 'POST' && (route === 'publish' || route === 'lease')) {
        const raw = await readStreamBody(request, route === 'lease' ? 4096 : STREAM_MAX_BYTES);
        this.budget(new TextEncoder().encode(raw).byteLength);
        if (route === 'publish') return await this.publish(raw, grant);
        let value; try { value = JSON.parse(raw); } catch { throw streamError(400, 'invalid-json'); }
        if (!streamObject(value) || Object.keys(value).some(k => !['schemaVersion', 'epoch', 'publisherId'].includes(k))
          || value.schemaVersion !== 1 || !streamIdOK(value.publisherId)) throw streamError(400, 'invalid-lease');
        this.checkGrant(grant);
        if (value.epoch !== this.epoch) throw streamError(409, 'epoch-mismatch');
        const lease = this.acquireLease(grant, value.publisherId, true);
        return streamJSON({ ok: true, epoch: this.epoch, courseRevision: this.courseRevision, needsSnapshot: lease.needsSnapshot, leaseExpiresAt: lease.expiresAt });
      }
      throw streamError(405, 'method-not-allowed');
    } catch (error) { return replyError(error, grant?.streamId ?? ''); }
  }
  dispose() { this.disposed = true; if (this.snapshotTimer !== null) this.clearTimer(this.snapshotTimer); this.snapshotTimer = null; for (const connection of this.connections) this.close(connection); }
}
