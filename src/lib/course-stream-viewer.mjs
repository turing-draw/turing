import { createCourseStreamState } from './course-stream-state.mjs';
import { connectCourseStream, rendererRejected } from './course-stream-connection.mjs';
const idOK = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
// The last server-confirmed owner per stream. Only used to open that owner's own cache before the network answers.
export const lastScopeKey = streamId => `turing-stream-owner:${streamId}`;
const defaultStorage = () => { try { return globalThis.window?.localStorage ?? null; } catch { return null; } };

// Open the last confirmed owner's cache while the server checks the current scope.
// The server context still decides the owner; a different owner replaces the cached course. Readers need no key.
export function startCourseStreamViewer({ streamId, onSession, onAction, onCancel, onStatus, onScopeChange, hasCourse,
  fetchImpl = fetch, createState = createCourseStreamState, connect = connectCourseStream,
  doc = document, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout, storage = defaultStorage() } = {}) {
  let stopped = false, generation = 0, controller = null, timer = null, connection = null, state = null;
  let scope = null, retryDelay = 2000;
  let cached = null, presented = false;
  const hasPicture = () => presented || hasCourse?.() === true;
  const report = (phase, reason = null) => { if (!stopped) onStatus?.({ phase, reason }); };
  const readLastOwner = () => { try { const owner = storage?.getItem(lastScopeKey(streamId)); return idOK(owner) ? owner : null; } catch { return null; } };
  const writeLastOwner = owner => { try { if (readLastOwner() !== owner) storage?.setItem(lastScopeKey(streamId), owner); } catch { /* optional */ } };
  function selectOwner(ownerId) {
    cached = null; presented = false;
    state?.stop(); scope = { ownerId, streamId };
    onScopeChange?.(scope); state = createState({ scope });
  }
  // An explicit server refusal revokes the cached view too; only network failures keep showing it.
  const revoke = () => {
    cached = null; presented = false;
    try { storage?.removeItem(lastScopeKey(streamId)); } catch { /* optional */ }
    if (state || scope) { state?.stop(); state = null; scope = null; onScopeChange?.(null); }
  };
  const interrupt = () => {
    cached = null; generation++; controller?.abort(); controller = null;
    if (timer !== null) clearTimeoutImpl(timer); timer = null;
    connection?.stop(); connection = null;
    state?.requireSnapshot('reconnecting'); onCancel?.('disconnected');
  };
  async function start() {
    if (stopped || doc.hidden) return;
    interrupt(); const version = generation, current = () => !stopped && version === generation;
    if (!idOK(streamId)) { report('auth-required', 'invalid-stream'); return; }
    let render = 0, firstRenderPending = false;
    function offerCache(entry) {
      const ticket = render;
      const sameRequest = () => current() && !doc.hidden && scope === entry.scope && state === entry.target && ticket === render;
      // applySession calls this again after layout, immediately before publishing the lesson.
      const canPaint = () => sameRequest() && !hasPicture();
      void Promise.resolve().then(async () => {
        if (!canPaint()) return;
        const result = await onSession(entry.data, canPaint);
        if (sameRequest() && (hasPicture() || !rendererRejected(result))) { presented = true; cached = null; }
      }).catch(() => {}); // A cached layout failure must not block the full snapshot.
    }
    function cancelRender(reason) {
      if (current()) {
        if (['unauthorized', 'scope-changed', 'hidden', 'stopped'].includes(reason)) {
          render++; cached = null;
        } else if (firstRenderPending && cached) {
          const entry = cached;
          render++; cached = null;
          if (!hasPicture()) offerCache(entry);
        }
        firstRenderPending = false;
      }
      onCancel?.(reason);
    }
    async function restoreCache(target) {
      let restored;
      try { restored = await target.restore(); }
      catch { return { status: 'error', code: 'cache-unavailable' }; }
      if (restored.record && current() && !doc.hidden && state === target && !hasPicture()) {
        const data = { ok: true, ...restored.record.session, courseRevision: restored.record.courseRevision };
        cached = { target, scope, data };
        offerCache(cached);
      }
      return restored;
    }
    const request = new AbortController(); controller = request;
    const deadline = setTimeoutImpl(() => request.abort(), 8000);
    report('connecting');
    try {
      const owner = readLastOwner();
      if (!state && owner) selectOwner(owner);
      const cachedState = state;
      const restoring = cachedState && restoreCache(cachedState);
      const response = await fetchImpl(`/api/streams/${encodeURIComponent(streamId)}/context`, {
        credentials: 'same-origin', cache: 'no-store', signal: request.signal,
      });
      if (!current()) return;
      if (response.status === 401 || response.status === 403 || response.redirected) { revoke(); report('auth-required', 'unauthorized'); return; }
      if (!response.ok) throw new Error('Context unavailable');
      const context = await response.json();
      if (!current()) return;
      if (!context?.ok || context.schemaVersion !== 1 || !idOK(context.ownerId) || context.streamId !== streamId || context.permissions?.read !== true) {
        revoke(); report('auth-required', 'invalid-context'); return;
      }
      if (scope?.ownerId !== context.ownerId) selectOwner(context.ownerId);
      writeLastOwner(context.ownerId);
      // This await is generation guarded. A new retry starts independently of it.
      const restored = await (cachedState === state ? restoring : restoreCache(state));
      if (!current()) return;
      if (restored.status === 'error' || restored.status === 'disabled') { report('storage-error', restored.code ?? 'cache-unavailable'); return; }
      retryDelay = 2000;
      connection = connect({ scope, state, onAction, onCancel: cancelRender,
        onSession: (data, transportCurrent) => {
          if (!current() || !transportCurrent()) return { status: 'stale' };
          const ticket = ++render;
          const active = () => current() && render === ticket && transportCurrent();
          if (hasPicture()) cached = null;
          firstRenderPending = cached !== null;
          return onSession(data, active);
        },
        onStatus: status => {
          if (!current()) return;
          if (status.reason === 'scope-changed') {
            interrupt(); revoke(); void start();
          } else if (status.reason === 'unauthorized') {
            interrupt(); revoke(); report(status.phase, status.reason);
          } else {
            if (status.phase === 'live') { presented = true; cached = null; firstRenderPending = false; }
            report(status.phase, status.reason);
          }
        }, fetchImpl, doc, setTimeoutImpl, clearTimeoutImpl });
    } catch {
      if (!current()) return;
      report('disconnected', 'connection-failed');
      timer = setTimeoutImpl(() => { timer = null; void start(); }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30000);
    } finally { clearTimeoutImpl(deadline); }
  }
  // The established transport owns visibility. Bootstrap failures still recover on return.
  const visibility = () => { if (!connection) { if (doc.hidden) interrupt(); else void start(); } };
  doc.addEventListener('visibilitychange', visibility);
  void start();
  return {
    retry() { if (!stopped) void start(); },
    stop() { if (!stopped) { stopped = true; interrupt(); state?.stop(); doc.removeEventListener('visibilitychange', visibility); } },
  };
}
