import assert from 'node:assert/strict';
import { startLocalEvents } from '../src/lib/local-events.mjs';

const settle = () => new Promise(setImmediate);
function harness({ hidden = false } = {}) {
  const doc = new EventTarget(); doc.hidden = hidden;
  const sources = [], timers = new Map(), calls = [], applied = [], teaching = [];
  let disconnects = 0;
  let timerId = 0, active = 0, peak = 0;
  let snapshot = { sessionId: 'test-a', updatedAt: '1', test: true };
  class Source extends EventTarget {
    closed = false;
    close() { this.closed = true; }
    emit(type) { this.dispatchEvent(new Event(type)); }
    fail() { this.onerror?.(); }
  }
  const stop = startLocalEvents(async isCurrent => {
    const captured = snapshot;
    active++; peak = Math.max(peak, active);
    let resolve, reject;
    const gate = new Promise((yes, no) => { resolve = yes; reject = no; });
    calls.push({ resolve, reject, isCurrent });
    try {
      const result = await gate;
      if (result.status === 'applied' && isCurrent()) applied.push(captured);
      return result;
    }
    finally { active--; }
  }, {
    doc, createEventSource: url => {
      assert.equal(url, '/api/events');
      const source = new Source(); sources.push(source); return source;
    },
    setTimeoutImpl: (fn, delay) => { assert.ok(delay >= 2000 && delay <= 30000); fn.delay = delay; const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeoutImpl: id => timers.delete(id),
    onTeachingAction: raw => teaching.push(raw),
    onDisconnect: () => { disconnects++; },
  });
  return {
    doc, sources, timers, calls, applied, stop, teaching,
    disconnects: () => disconnects,
    snapshot: value => { snapshot = { ...value, test: true }; },
    peak: () => peak,
    visible: value => { doc.hidden = !value; doc.dispatchEvent(new Event('visibilitychange')); },
    retry: () => { const [id, fn] = timers.entries().next().value; timers.delete(id); fn(); },
    finish: async (index, status = 'applied') => { calls[index].resolve({ status }); await settle(); },
  };
}

// Teaching actions are transient and separate from snapshot invalidations.
{
  const h = harness(); await h.finish(0);
  const send = (source, data) => source.dispatchEvent(new MessageEvent('teaching-action', { data }));
  send(h.sources[0], 'one'); assert.deepEqual(h.teaching, ['one']);
  assert.equal(h.calls.length, 1, 'teaching actions do not reload the course');
  h.visible(false); send(h.sources[0], 'hidden');
  assert.deepEqual(h.teaching, ['one'], 'hidden page drops transient teaching actions');
  h.visible(true); await h.finish(1);
  const lateError = h.sources[0].onerror;
  h.sources[0].fail(); assert.equal(h.disconnects(), 1);
  send(h.sources[0], 'closed'); lateError();
  assert.deepEqual(h.teaching, ['one']); assert.equal(h.disconnects(), 1);
  h.retry(); send(h.sources[1], 'two');
  assert.deepEqual(h.teaching, ['one', 'two']);
  h.stop(); send(h.sources[1], 'unmounted');
  assert.deepEqual(h.teaching, ['one', 'two'], 'cleanup removes the teaching listener');
  assert.equal(h.disconnects(), 1, 'intentional stop is not a connection failure');
}

// A single update signal must survive a transient read failure without another event.
{
  const h = harness(); await h.finish(0);
  h.snapshot({ sessionId: 'test-a', updatedAt: '2' });
  h.sources[0].emit('lesson-updated'); await h.finish(1, 'retry');
  assert.equal(h.applied.at(-1).updatedAt, '1');
  assert.equal(h.timers.size, 1, 'one failed snapshot read must schedule its own retry');
  assert.equal([...h.timers.values()][0].delay, 2000);
  await settle(); assert.equal(h.calls.length, 2, 'no busy retry before the deadline');
  h.retry(); await h.finish(2);
  assert.equal(h.applied.at(-1).updatedAt, '2', 'retry recovers without a second notification');
  assert.equal(h.timers.size, 0); assert.equal(h.sources.length, 1); h.stop();
}
{
  const h = harness(); await h.finish(0);
  h.sources[0].emit('lesson-updated');
  for (const [i, delay] of [2000, 4000, 8000, 16000, 30000, 30000].entries()) {
    await h.finish(i + 1, 'retry');
    assert.equal(h.timers.size, 1);
    assert.equal([...h.timers.values()][0].delay, delay, 'continuous failures back off to a bounded rate');
    h.snapshot({ sessionId: 'test-a', updatedAt: String(i + 2) });
    for (let n = 0; n < 10; n++) h.sources[0].emit('lesson-updated');
    assert.equal(h.calls.length, i + 2, 'notifications merge while waiting for retry');
    h.retry();
  }
  await h.finish(7);
  assert.equal(h.peak(), 1); assert.equal(h.applied.at(-1).updatedAt, '7');
  h.sources[0].emit('lesson-updated'); await h.finish(8, 'retry');
  assert.equal([...h.timers.values()][0].delay, 2000, 'success resets backoff');
  const queued = [...h.timers.values()][0]; h.stop(); queued();
  assert.equal(h.timers.size, 0); assert.equal(h.calls.length, 9);
}
{
  const h = harness(); await h.finish(0);
  h.sources[0].emit('lesson-updated');
  h.visible(false); await h.finish(1, 'retry');
  assert.equal(h.timers.size, 0, 'failure completed while hidden must not start a timer');
  h.visible(true); assert.equal(h.calls.length, 3, 'visibility resumes dirty read immediately');
  await h.finish(2, 'retry');
  const queued = [...h.timers.values()][0];
  h.visible(false); assert.equal(h.timers.size, 0, 'hide cancels an already scheduled retry');
  queued(); assert.equal(h.calls.length, 3, 'cancelled retry cannot run while hidden');
  h.visible(true); assert.equal(h.calls.length, 4);
  h.stop(); await h.finish(3, 'retry');
  assert.equal(h.timers.size, 0, 'stop during failed in-flight read cannot schedule work');
}
for (const status of ['invalid', 'stale']) {
  const h = harness(); await h.finish(0, status);
  assert.equal(h.timers.size, 0, `${status} is not a retryable failure`);
  assert.equal(h.calls.length, 1); h.stop();
}
{
  const h = harness(); await h.finish(0);
  h.sources[0].emit('lesson-updated'); await h.finish(1, 'retry');
  h.retry(); // A new notification during the retrying read supersedes that result.
  h.snapshot({ sessionId: 'test-b', updatedAt: '3' });
  h.sources[0].emit('lesson-updated'); await h.finish(2, 'retry');
  assert.equal(h.timers.size, 0, 'superseded failure does not create a retry loop');
  assert.equal(h.calls.length, 4, 'pending newer notification drains once');
  await h.finish(3); assert.equal(h.applied.at(-1).sessionId, 'test-b');
  assert.equal(h.peak(), 1); h.stop();
}
{
  const h = harness(); await h.finish(0);
  h.sources[0].emit('lesson-updated');
  h.calls[1].reject(new TypeError('connection reset')); await settle();
  assert.equal(h.timers.size, 1, 'rejected reads also preserve the single update');
  h.sources[0].fail(); assert.equal(h.timers.size, 2, 'stream reconnect and snapshot retry are independent');
  const queued = [...h.timers.values()]; h.stop();
  for (const fn of queued) fn();
  assert.equal(h.sources.length, 1); assert.equal(h.calls.length, 2); assert.equal(h.timers.size, 0);
}

// Deterministic gates cover both first subscription and disconnected updates; no sleeps/network.
{
  const h = harness();
  assert.equal(h.sources.length, 1, 'subscribe before first snapshot settles');
  await h.finish(0);
  h.snapshot({ sessionId: 'test-a', updatedAt: '2' });
  h.sources[0].emit('open'); await h.finish(1);
  assert.equal(h.applied.at(-1).updatedAt, '2', 'open catches an edit missed before subscription');
  h.sources[0].fail();
  assert.ok(h.sources[0].closed);
  h.snapshot({ sessionId: 'test-a', updatedAt: '3' });
  h.retry();
  assert.equal(h.calls.length, 2, 'reconnect waits for open before catch-up');
  h.sources[1].emit('open'); await h.finish(2);
  assert.equal(h.applied.at(-1).updatedAt, '3', 'reconnect catches edit without any replayed event');
  h.stop();
}
{
  const h = harness();
  h.snapshot({ sessionId: 'test-b', updatedAt: '2' });
  h.sources[0].emit('open');
  for (let i = 0; i < 20; i++) h.sources[0].emit('lesson-updated');
  assert.equal(h.calls.length, 1, 'notifications cannot overlap refresh work');
  assert.equal(h.calls[0].isCurrent(), false, 'new notification invalidates in-flight snapshot');
  await h.finish(0);
  assert.deepEqual(h.applied, [], 'old session must not overwrite the newly selected current');
  assert.equal(h.calls.length, 2, 'burst collapses into one trailing snapshot read');
  await h.finish(1);
  assert.deepEqual(h.applied.map(s => s.sessionId), ['test-b']);
  assert.equal(h.peak(), 1);
  h.stop();
}
{
  const h = harness();
  h.sources[0].emit('open');
  h.calls[0].reject(new Error('offline')); await settle();
  assert.equal(h.calls.length, 2, 'failure still drains a pending catch-up');
  await h.finish(1);
  h.sources[0].emit('lesson-updated');
  h.calls[2].reject(new Error('offline')); await settle();
  h.sources[0].emit('lesson-updated');
  assert.equal(h.calls.length, 3, 'new notification respects the failure backoff');
  h.retry(); await h.finish(3);
  assert.equal(h.applied.length, 2, 'later notification recovers after failed fetch');
  h.stop();
}
{
  const h = harness();
  h.visible(false);
  h.snapshot({ sessionId: 'test-a', updatedAt: '2' });
  for (let i = 0; i < 10; i++) h.sources[0].emit('lesson-updated');
  await h.finish(0);
  assert.deepEqual(h.applied, [], 'hidden completion is stale');
  assert.equal(h.calls.length, 1, 'hidden tab defers snapshot work');
  h.visible(true); await h.finish(1);
  assert.equal(h.applied.at(-1).updatedAt, '2', 'visibility resume catches newest snapshot');
  h.stop();
}
{
  const h = harness({ hidden: true });
  h.sources[0].emit('open');
  assert.equal(h.calls.length, 0, 'initial hidden tab waits until visible');
  h.visible(true); await h.finish(0); h.stop();
}
{
  const h = harness();
  h.sources[0].emit('open');
  const lateError = h.sources[0].onerror;
  h.sources[0].fail();
  assert.equal(h.sources[0].onerror, null, 'closed stream no longer retains error callback');
  const queuedRetry = [...h.timers.values()][0];
  h.stop();
  assert.equal(h.timers.size, 0, 'unmount clears reconnect timer');
  assert.equal(h.calls[0].isCurrent(), false);
  queuedRetry(); // Even an already queued timer must not reopen after cleanup.
  lateError(); // An already queued error callback must not schedule another timer.
  h.sources[0].emit('open'); h.sources[0].emit('lesson-updated'); h.visible(true);
  await h.finish(0);
  assert.deepEqual(h.applied, [], 'unmount suppresses late snapshot and queued work');
  assert.equal(h.calls.length, 1);
  assert.equal(h.sources.length, 1);
  assert.equal(h.timers.size, 0);
}
console.log('PASS local SSE: open/reconnect catch-up, subscribe race, serial coalescing, session switch, failures, bounded retry without new events, visibility, cleanup');
