import { parseTeachingAction } from './teaching-actions.mjs';
import { ACTION_TTL_MS, STREAM_EVENT, STREAM_EVENT_MAX_BYTES, streamIdOK } from '../../shared/constants.ts';

const idOK = streamIdOK;
const bytes = value => new TextEncoder().encode(value).byteLength;
const MAX_EVENT_BYTES = STREAM_EVENT_MAX_BYTES;
const successful = result => result?.status === 'applied' || result?.status === 'unchanged';
export const rendererRejected = result => result === false || ['invalid', 'retry', 'stale'].includes(result?.status);

/** Native SSE transport. The caller supplies a server-verified, scoped state.
 * The public context is checked before every connection; publishing keys never reach this code.
 * The last valid course survives every transport failure. Transient actions do not.
 */
export function connectCourseStream({ scope, state, onSession, onAction, onCancel, onStatus,
  fetchImpl = fetch, createEventSource = url => new EventSource(url), doc = document,
  networkTarget = globalThis.window,
  now = Date.now, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
  if (!idOK(scope?.ownerId) || !idOK(scope?.streamId) || !state || typeof onSession !== 'function') throw new Error('Invalid course stream setup');
  const base = `/api/streams/${encodeURIComponent(scope.streamId)}`;
  let stopped = false, source = null, controller = null, generation = 0, epoch = null, receivedSeq = null;
  let queue = [], queuedBytes = 0, draining = false, reconnectTimer = null, snapshotTimer = null, requesting = false;
  let rendererReady = false, retryDelay = 2000, snapshotAbort = null;
  let networkOffline = networkTarget?.navigator?.onLine === false, contextDeadline = null, snapshotDeadline = null;
  const networkAvailable = () => !networkOffline && networkTarget?.navigator?.onLine !== false;
  const interrupted = new Set();
  const awaitCurrent = async (work, current) => {
    let interrupt;
    const settled = Promise.resolve(work).then(value => ({ value }), error => ({ error }));
    const cancelled = new Promise(resolve => { interrupt = () => resolve({ stale: true }); interrupted.add(interrupt); });
    try {
      if (!current()) return { stale: true };
      return await Promise.race([settled, cancelled]);
    } finally { interrupted.delete(interrupt); }
  };
  const status = (phase, reason = null) => { try { if (!stopped) onStatus?.({ phase, reason }); } catch { /* observer only */ } };
  const clearTimer = kind => {
    const timer = kind === 'reconnect' ? reconnectTimer : snapshotTimer;
    if (timer !== null) clearTimeoutImpl(timer);
    if (kind === 'reconnect') reconnectTimer = null; else snapshotTimer = null;
  };
  const invalidate = reason => {
    generation++; queue = []; queuedBytes = 0; rendererReady = false;
    for (const interrupt of [...interrupted]) interrupt();
    clearTimer('snapshot'); requesting = false;
    if (snapshotDeadline !== null) clearTimeoutImpl(snapshotDeadline); snapshotDeadline = null;
    snapshotAbort?.abort(); snapshotAbort = null;
    state.requireSnapshot(reason); try { onCancel?.(reason); } catch { /* observer only */ }
  };
  const dispose = () => {
    if (source) { source.removeEventListener(STREAM_EVENT, receive); source.onerror = null; source.close(); source = null; }
    controller?.abort(); controller = null;
    if (contextDeadline !== null) clearTimeoutImpl(contextDeadline); contextDeadline = null;
  };
  const offline = (reason, retry = true) => {
    invalidate(reason); dispose(); epoch = null; receivedSeq = null; clearTimer('reconnect');
    status(retry ? 'disconnected' : 'auth-required', reason);
    if (retry && !stopped && !doc.hidden && networkAvailable()) reconnectTimer = setTimeoutImpl(() => { reconnectTimer = null; void connect(); }, 2000);
  };
  async function requestSnapshot() {
    if (stopped || !source || !epoch || doc.hidden || !networkAvailable() || requesting || snapshotTimer !== null) return;
    const version = generation, activeEpoch = epoch, request = new AbortController();
    snapshotAbort = request;
    const deadline = setTimeoutImpl(() => request.abort(), 8000);
    snapshotDeadline = deadline;
    requesting = true;
    let failed = false;
    try {
      const response = await fetchImpl(`${base}/snapshot-request`, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ epoch: activeEpoch, reason: state.getState().reason }), signal: request.signal });
      if (stopped || generation !== version) return;
      if (response.status === 401 || response.status === 403 || response.redirected) { offline('unauthorized', false); return; }
      failed = !response.ok;
    } catch { failed = true; }
    finally {
      clearTimeoutImpl(deadline);
      if (snapshotDeadline === deadline) snapshotDeadline = null;
      if (snapshotAbort === request) snapshotAbort = null;
      if (generation === version) {
        requesting = false;
        if (!stopped && source && networkAvailable() && state.getState().needsSnapshot) {
          // 202 acknowledges a notification, not delivery. A publisher may be absent or lose its connection.
          status('awaiting-snapshot', failed ? 'snapshot-request-failed' : 'waiting-for-publisher');
          snapshotTimer = setTimeoutImpl(() => { snapshotTimer = null; void requestSnapshot(); }, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30000);
        }
      }
    }
  }
  const resync = reason => { invalidate(reason); status('awaiting-snapshot', reason); void requestSnapshot(); };
  async function drain() {
    if (draining || stopped) return;
    draining = true;
    try {
      while (!stopped && queue.length) {
        const { event, size, version } = queue.shift(); queuedBytes -= size;
        const current = () => !stopped && version === generation && !doc.hidden && networkAvailable();
        if (!current()) continue;
        if (event.kind === 'action') {
          const snapshot = state.getState();
          if (!rendererReady || snapshot.needsSnapshot || !Number.isSafeInteger(event.expiresAt)
              || event.expiresAt <= now() || event.expiresAt > now() + ACTION_TTL_MS) continue;
          let action;
          try { action = parseTeachingAction(event.action); } catch { resync('invalid-action'); continue; }
          if (action.courseRevision !== event.courseRevision || action.sessionId !== snapshot.applied?.session.sessionId
              || action.courseRevision !== snapshot.applied?.courseRevision) continue;
          onAction?.(action, { expiresAt: event.expiresAt }); continue;
        }
        if (event.kind === 'patch' && state.getState().needsSnapshot) { void requestSnapshot(); continue; }
        const input = { scope, courseRevision: event.courseRevision, ...(event.kind === 'snapshot'
          ? { session: event.session } : { sessionId: event.sessionId, baseRevision: event.baseRevision, patch: event.patch }) };
        const outcome = await awaitCurrent(event.kind === 'snapshot' ? state.applySnapshot(input, { isCurrent: current }) : state.applyDelta(input, { isCurrent: current }), current);
        if (!current()) continue;
        if (outcome.stale) continue;
        if (outcome.error) { resync('course-update-failed'); continue; }
        const result = outcome.value;
        if (!successful(result)) {
          if (result.code?.startsWith('cache-') && !['cache-conflict', 'cache-corrupt'].includes(result.code)) {
            // Re-requesting a full course cannot fix quota/denied storage and can loop.
            invalidate(result.code); dispose(); clearTimer('reconnect'); status('storage-error', result.code);
          } else resync(result.code ?? 'invalid-course-update');
          continue;
        }
        // A queued action may only run after the actual renderer has applied the course.
        if (!rendererReady || result.status === 'applied') {
          const rendered = await awaitCurrent(onSession({ ok: true, ...result.record.session, courseRevision: result.record.courseRevision }, current), current);
          if (!current()) continue;
          if (rendered.stale) continue;
          const applied = rendered.value;
          if (rendered.error || rendererRejected(applied)) {
            resync('render-failed'); continue;
          }
        }
        rendererReady = true; retryDelay = 2000; clearTimer('snapshot'); status('live');
      }
    } catch { if (!stopped) resync('stream-apply-failed'); }
    finally { draining = false; if (!stopped && queue.length) void drain(); }
  }
  function receive(message) {
    if (stopped || doc.hidden || !networkAvailable()) return;
    let event, size;
    try {
      if (typeof message.data !== 'string' || (size = bytes(message.data)) > MAX_EVENT_BYTES) throw new Error();
      event = JSON.parse(message.data);
      if (!event || event.schemaVersion !== 1 || event.ownerId !== scope.ownerId || event.streamId !== scope.streamId
          || !idOK(event.epoch) || !Number.isSafeInteger(event.seq) || event.seq < 0) throw new Error();
    } catch { offline('invalid-stream-envelope'); return; }
    if (event.kind === 'hello') {
      if (event.needsSnapshot !== true) { offline('invalid-hello'); return; }
      invalidate('connected'); epoch = event.epoch; receivedSeq = event.seq;
      status('awaiting-snapshot'); void requestSnapshot(); return;
    }
    if (!['snapshot', 'patch', 'action'].includes(event.kind) || !epoch || event.epoch !== epoch) { offline('stream-epoch-changed'); return; }
    if (event.seq <= receivedSeq) return; // Duplicate or already superseded event, never replay it.
    if (event.seq !== receivedSeq + 1) {
      resync('sequence-gap'); receivedSeq = event.seq;
      if (event.kind !== 'snapshot') return;
    } else receivedSeq = event.seq;
    if (queue.length >= 64 || queuedBytes + size > 2 * MAX_EVENT_BYTES) { resync('stream-overflow'); return; }
    queue.push({ event, size, version: generation }); queuedBytes += size; void drain();
  }
  async function connect() {
    if (stopped || doc.hidden) return;
    if (!networkAvailable()) { offline('browser-offline'); return; }
    dispose(); clearTimer('reconnect');
    controller = new AbortController(); const version = generation, request = controller;
    const deadline = setTimeoutImpl(() => request.abort(), 8000);
    contextDeadline = deadline;
    status('connecting');
    try {
      const response = await fetchImpl(`${base}/context`, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if (stopped || generation !== version) return;
      if (response.status === 401 || response.status === 403 || response.redirected) { offline('unauthorized', false); return; }
      if (!response.ok) throw new Error('Context unavailable');
      const context = await response.json();
      if (stopped || generation !== version) return;
      if (!context?.ok || context.schemaVersion !== 1 || context.ownerId !== scope.ownerId || context.streamId !== scope.streamId
          || context.permissions?.read !== true) { offline('scope-changed', false); return; }
      source = createEventSource(`${base}/events`);
      source.addEventListener(STREAM_EVENT, receive);
      const opened = source;
      source.onerror = () => { if (source === opened && !stopped) offline('disconnected'); };
    } catch { if (!stopped && generation === version) offline('connection-failed'); }
    finally { clearTimeoutImpl(deadline); if (contextDeadline === deadline) contextDeadline = null; }
  }
  const visibility = () => {
    if (doc.hidden) { invalidate('hidden'); dispose(); clearTimer('reconnect'); status('disconnected', 'hidden'); }
    else void connect();
  };
  // Chromium's offline emulation (and some network transitions) leaves an existing
  // SSE response OPEN. Browser offline is an explicit cancellation signal, not an
  // EventSource error. Online only permits another authenticated connection attempt.
  const networkDown = () => {
    if (stopped) return;
    networkOffline = true; offline('browser-offline');
  };
  const networkUp = () => {
    if (stopped) return;
    const wasOffline = networkOffline;
    networkOffline = networkTarget?.navigator?.onLine === false;
    if (wasOffline && networkAvailable() && !doc.hidden) { invalidate('network-restored'); void connect(); }
  };
  doc.addEventListener('visibilitychange', visibility);
  networkTarget?.addEventListener('offline', networkDown);
  networkTarget?.addEventListener('online', networkUp);
  if (!networkAvailable()) networkDown();
  else if (!doc.hidden) void connect();
  return {
    retry() { if (!stopped) { invalidate('retry'); void connect(); } },
    stop() {
      if (stopped) return;
      stopped = true; invalidate('stopped'); dispose(); clearTimer('reconnect');
      doc.removeEventListener('visibilitychange', visibility);
      networkTarget?.removeEventListener('offline', networkDown);
      networkTarget?.removeEventListener('online', networkUp);
    },
  };
}
