// SSE is an invalidation signal: fetch the latest snapshot, without replaying edits.
export function startLocalEvents(applySession, { doc = document, createEventSource = url => new EventSource(url),
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout, onTeachingAction, onDisconnect } = {}) {
  let stopped = false, pending = false, again = false, generation = 0, disconnect = null;
  let reconnectTimer = null, refreshTimer = null, retryDelay = 2000;
  const cancelRetry = () => {
    if (refreshTimer !== null) clearTimeoutImpl(refreshTimer);
    refreshTimer = null;
  };
  const drain = async () => {
    if (stopped || doc.hidden || pending || !again || refreshTimer !== null) return;
    pending = true; again = false;
    const version = generation;
    const isCurrent = () => !stopped && !doc.hidden && version === generation;
    let result;
    try { result = await applySession(isCurrent); }
    catch { result = { status: 'retry' }; }
    finally { pending = false; }
    if (stopped) return;
    if (isCurrent()) {
      if (result.status === 'retry') {
        again = true;
        // Keep the invalidation until a read succeeds; events cannot bypass backoff.
        const timer = setTimeoutImpl(() => {
          if (stopped || refreshTimer !== timer) return;
          refreshTimer = null;
          void drain();
        }, retryDelay);
        refreshTimer = timer;
        retryDelay = Math.min(retryDelay * 2, 30000);
      } else if (result.status === 'applied' || result.status === 'invalid') retryDelay = 2000;
    }
    if (again) void drain();
  };
  const refresh = () => {
    if (stopped) return;
    generation++; again = true;
    void drain();
  };
  const visibility = () => {
    // Pausing clears the timer, but not the pending latest-snapshot invalidation.
    cancelRetry();
    refresh();
  };
  const connect = () => {
    if (stopped) return;
    reconnectTimer = null;
    const source = createEventSource("/api/events");
    // Every open (including native reconnects) closes the fetch/subscribe race.
    const teachingAction = event => { if (!stopped && !doc.hidden) onTeachingAction?.(event.data); };
    source.addEventListener("teaching-action", teachingAction);
    source.addEventListener("open", refresh);
    source.addEventListener("lesson-updated", refresh);
    const dispose = () => {
      source.removeEventListener("teaching-action", teachingAction);
      source.removeEventListener("open", refresh);
      source.removeEventListener("lesson-updated", refresh);
      source.onerror = null;
      source.close();
    };
    disconnect = dispose;
    source.onerror = () => {
      if (stopped || disconnect !== dispose) return;
      onDisconnect?.();
      dispose(); disconnect = null;
      reconnectTimer = setTimeoutImpl(connect, 2000);
    };
  };
  // Hidden tabs keep the small SSE connection but defer snapshot work until visible.
  doc.addEventListener("visibilitychange", visibility);
  connect();
  refresh();
  return () => {
    stopped = true; again = false; generation++;
    cancelRetry();
    if (reconnectTimer !== null) clearTimeoutImpl(reconnectTimer);
    disconnect?.(); disconnect = null;
    doc.removeEventListener("visibilitychange", visibility);
  };
}
