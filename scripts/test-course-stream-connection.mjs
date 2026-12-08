import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectCourseStream } from '../src/lib/course-stream-connection.mjs';

const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(setImmediate); };
const gate = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const scope = { ownerId: 'owner', streamId: 'stream' };
const session = { sessionId: 'course', title: 'Synthetic', lesson: {} };
const action = (id = 'a', revision = 'r1') => ({ schemaVersion: 1, eventId: id, sessionId: 'course', courseRevision: revision,
  diagramId: 'main', frames: [{ id: 'one', title: 'One', text: 'Synthetic frame', focus: ['sender'], demo: [] }] });
function harness({ renderer, contextStatus = 200, contextScope = scope, read = true, snapshotStatus = 202, online = true, fetcher } = {}) {
  const doc = new EventTarget(); doc.hidden = false;
  const networkTarget = new EventTarget(); networkTarget.navigator = { onLine: online };
  const networkListeners = new Set();
  const addNetworkListener = networkTarget.addEventListener.bind(networkTarget), removeNetworkListener = networkTarget.removeEventListener.bind(networkTarget);
  networkTarget.addEventListener = (type, handler) => { networkListeners.add(type); addNetworkListener(type, handler); };
  networkTarget.removeEventListener = (type, handler) => { networkListeners.delete(type); removeNetworkListener(type, handler); };
  const sources = [], requests = [], actions = [], rendered = [], cancellations = [], statuses = [], timers = new Map();
  let timerId = 0, applied = null, needsSnapshot = true, reason = 'initial', generation = 0;
  class Source extends EventTarget {
    closed = false;
    close() { this.closed = true; }
    event(event) { this.dispatchEvent(new MessageEvent('turing-stream', { data: typeof event === 'string' ? event : JSON.stringify(event) })); }
  }
  const state = {
    requireSnapshot(code) { generation++; needsSnapshot = true; reason = code; },
    getState() { return { applied, needsSnapshot, reason }; },
    async applySnapshot(input, { isCurrent }) {
      if (!isCurrent()) return { status: 'stale' };
      const unchanged = applied?.courseRevision === input.courseRevision && applied?.session.sessionId === input.session.sessionId;
      if (!unchanged) applied = { format: 1, ...input };
      needsSnapshot = false; reason = null;
      return { status: unchanged ? 'unchanged' : 'applied', record: applied };
    },
    async applyDelta(input, options) {
      if (!options.isCurrent()) return { status: 'stale' };
      if (needsSnapshot || input.baseRevision !== applied?.courseRevision) return { status: 'rejected', code: 'base-mismatch' };
      return this.applySnapshot({ scope, courseRevision: input.courseRevision, session: { ...applied.session, ...input.patch } }, options);
    },
  };
  const transport = connectCourseStream({ scope, state, doc, networkTarget, now: () => 1000,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (fetcher) return fetcher(url, options);
      if (url.endsWith('/context')) return Response.json({ ok: true, schemaVersion: 1, ...contextScope, permissions: { read } }, { status: contextStatus });
      assert.ok(url.endsWith('/snapshot-request'));
      return Response.json({ ok: snapshotStatus === 202 }, { status: snapshotStatus });
    },
    createEventSource: url => { assert.equal(url, '/api/streams/stream/events'); const source = new Source(); sources.push(source); return source; },
    setTimeoutImpl: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; },
    clearTimeoutImpl: id => timers.delete(id),
    onSession: async (data, current) => { rendered.push(data); return renderer ? renderer(data, current) : { status: 'applied' }; },
    onAction: value => actions.push(value), onCancel: value => cancellations.push(value), onStatus: value => statuses.push(value),
  });
  const event = (kind, seq, data = {}, epoch = 'epoch1') => ({ schemaVersion: 1, ...scope, epoch, seq, kind, ...data });
  return { doc, state, transport, sources, requests, actions, rendered, cancellations, statuses, timers, event, networkTarget, networkListeners,
    hello: (epoch = 'epoch1', seq = 0) => sources.at(-1).event(event('hello', seq, { needsSnapshot: true, courseRevision: null }, epoch)),
    snapshot: (seq = 1, revision = 'r1', epoch = 'epoch1') => sources.at(-1).event(event('snapshot', seq, { courseRevision: revision, session }, epoch)),
    action: (seq, id = 'a', data = {}, epoch = 'epoch1') => sources.at(-1).event(event('action', seq, { courseRevision: 'r1', expiresAt: 2000, action: action(id), ...data }, epoch)),
    fire: delay => { const entry = [...timers].find(([, v]) => v.delay === delay); assert.ok(entry, `timer ${delay}`); timers.delete(entry[0]); entry[1].fn(); },
    hidden: value => { doc.hidden = value; doc.dispatchEvent(new Event('visibilitychange')); },
    online: value => { networkTarget.navigator.onLine = value; networkTarget.dispatchEvent(new Event(value ? 'online' : 'offline')); },
  };
}

test('full course renders before live actions, while duplicate snapshot does not replace it', async () => {
  const wait = gate(); let first = true;
  const h = harness({ renderer: () => { if (first) { first = false; return wait.promise; } return { status: 'applied' }; } });
  await settle(); h.hello(); h.snapshot(); h.action(2); await settle();
  assert.equal(h.actions.length, 0); assert.equal(h.rendered.length, 1);
  wait.resolve({ status: 'applied' }); await settle(); assert.equal(h.actions.length, 1);
  h.snapshot(3); h.action(4, 'b'); await settle(); assert.equal(h.rendered.length, 1); assert.equal(h.actions.length, 2);
  h.action(4, 'b'); await settle(); assert.equal(h.actions.length, 2);
  assert.ok(h.requests.every(r => r.options.credentials === 'same-origin'));
  assert.ok(h.requests.every(r => !r.url.includes('token'))); h.transport.stop();
});
test('sequence gaps retain the last course, reject actions, and accept a new full snapshot', async () => {
  const h = harness(); await settle(); h.hello(); h.snapshot(); await settle(); const before = h.state.getState().applied;
  h.action(3); await settle(); assert.equal(h.state.getState().needsSnapshot, true); assert.equal(h.state.getState().applied, before);
  h.action(4, 'b'); await settle(); assert.equal(h.actions.length, 0);
  h.snapshot(5); await settle(); h.action(6, 'c'); await settle(); assert.equal(h.actions.length, 1);
  assert.ok(h.cancellations.includes('sequence-gap')); h.transport.stop();
});
test('native failure reauthorizes; reconnect does not replay actions before its full snapshot', async () => {
  const h = harness(); await settle(); h.hello(); h.snapshot(); await settle();
  const old = h.sources[0], late = old.onerror; old.onerror(); assert.equal(old.closed, true);
  h.fire(2000); await settle(); h.hello('epoch2'); h.action(1, 'lost', {}, 'epoch2'); await settle(); assert.equal(h.actions.length, 0);
  h.snapshot(2, 'r1', 'epoch2'); await settle(); h.action(3, 'new', {}, 'epoch2'); await settle(); assert.equal(h.actions.length, 1);
  late(); assert.equal(h.sources[1].closed, false); assert.equal(h.requests.filter(r => r.url.endsWith('/context')).length, 2);
  h.transport.stop();
});
test('hidden/stop invalidate a never-finishing renderer without blocking fresh work', async () => {
  let first = true; const pending = gate();
  const h = harness({ renderer: () => { if (first) { first = false; return pending.promise; } return { status: 'applied' }; } });
  await settle(); h.hello(); h.snapshot(); await settle(); h.hidden(true); assert.equal(h.sources[0].closed, true);
  h.hidden(false); await settle(); h.hello('epoch2'); h.snapshot(1, 'r1', 'epoch2'); await settle();
  h.action(2, 'new', {}, 'epoch2'); await settle(); assert.equal(h.actions.length, 1);
  h.transport.stop(); pending.resolve({ status: 'applied' }); await settle();
  assert.equal(h.timers.size, 0); const count = h.actions.length; h.action(3); await settle(); assert.equal(h.actions.length, count);
});
test('wrong authenticated owner or 401 fails closed before opening a stream', async () => {
  for (const options of [{ contextScope: { ...scope, ownerId: 'other' } }, { contextStatus: 401 }]) {
    const h = harness(options); await settle(); assert.equal(h.sources.length, 0); assert.equal(h.timers.size, 0);
    assert.equal(h.statuses.at(-1).phase, 'auth-required'); h.transport.stop();
  }
});
test('expired, missing or overlong action TTL never reaches the player', async () => {
  const h = harness(); await settle(); h.hello(); h.snapshot(); await settle();
  h.action(2, 'expired', { expiresAt: 1000 }); h.action(3, 'missing', { expiresAt: undefined }); h.action(4, 'long', { expiresAt: 31001 });
  await settle(); assert.equal(h.actions.length, 0); h.action(5, 'valid'); await settle(); assert.equal(h.actions.length, 1); h.transport.stop();
});
test('bounded pending queue requests a snapshot rather than replaying an overflow burst', async () => {
  let first = true; const h = harness({ renderer: () => { if (first) { first = false; return new Promise(() => {}); } return { status: 'applied' }; } });
  await settle(); h.hello(); h.snapshot(); await settle();
  for (let seq = 2; seq <= 66; seq++) h.action(seq, `a${seq}`);
  await settle(); assert.ok(h.cancellations.includes('stream-overflow')); assert.equal(h.actions.length, 0);
  h.snapshot(67); await settle(); h.action(68, 'recovered'); await settle(); assert.equal(h.actions.length, 1); h.transport.stop();
});
test('failed snapshot requests retry with backoff; shutdown clears timers and late events', async () => {
  const h = harness({ snapshotStatus: 503 }); await settle(); h.hello(); await settle();
  h.fire(2000); await settle(); h.fire(4000); await settle();
  assert.equal(h.requests.filter(r => r.url.endsWith('/snapshot-request')).length, 3);
  const callbacks = [...h.timers.values()].map(v => v.fn); h.transport.stop(); for (const fn of callbacks) fn();
  await settle(); assert.equal(h.timers.size, 0); assert.equal(h.sources.length, 1);
});
test('malformed, oversized and foreign envelopes close the connection', async () => {
  for (const make of [h => '{', h => 'x'.repeat(1024 * 1024 + 8193), h => ({ ...h.event('hello', 0, { needsSnapshot: true }), ownerId: 'other' })]) {
    const h = harness(); await settle(); h.sources[0].event(make(h)); assert.equal(h.sources[0].closed, true);
    assert.equal(h.state.getState().needsSnapshot, true); h.transport.stop();
  }
});
test('unavailable or full cache pauses the connection instead of endlessly requesting snapshots', async () => {
  const h = harness(); h.state.applySnapshot = async () => ({ status: 'rejected', code: 'cache-quota' });
  await settle(); h.hello(); await settle(); h.snapshot(); await settle();
  assert.equal(h.sources[0].closed, true); assert.equal(h.timers.size, 0);
  assert.equal(h.statuses.at(-1).phase, 'storage-error');
  assert.equal(h.requests.filter(r => r.url.endsWith('/snapshot-request')).length, 1);
  h.transport.stop();
});

test('read permission must be explicitly granted', async () => {
  for (const read of [false, null, undefined]) {
    const h = harness({ read: read === undefined ? 'missing' : read }); await settle();
    assert.equal(h.sources.length, 0); assert.equal(h.statuses.at(-1).phase, 'auth-required'); h.transport.stop();
  }
});
test('202 is not a delivery acknowledgement; full-snapshot requests retry until delivered', async () => {
  const h = harness(); await settle(); h.hello(); await settle();
  assert.equal(h.requests.filter(r=>r.url.endsWith('/snapshot-request')).length,1);
  h.fire(2000); await settle(); assert.equal(h.requests.filter(r=>r.url.endsWith('/snapshot-request')).length,2);
  h.snapshot(); await settle(); assert.equal(h.timers.size,0); h.transport.stop();
});

test('browser offline immediately cancels an OPEN source and pending renderer while retaining the course', async () => {
  const pending = gate(); let first = true;
  const h = harness({ renderer: () => first ? (first = false, pending.promise) : { status: 'applied' } });
  await settle(); h.hello(); h.snapshot(); h.action(2, 'pending'); await settle();
  const good = h.state.getState().applied, source = h.sources[0], requests = h.requests.length;
  h.online(false);
  assert.equal(source.closed, true); assert.equal(h.statuses.at(-1).phase, 'disconnected');
  assert.equal(h.statuses.at(-1).reason, 'browser-offline'); assert.equal(h.state.getState().applied, good);
  assert.equal(h.state.getState().needsSnapshot, true); assert.equal(h.timers.size, 0);
  h.transport.retry(); h.hidden(true); h.hidden(false); await settle();
  assert.equal(h.requests.length, requests); assert.equal(h.timers.size, 0);
  pending.resolve({ status: 'applied' }); await settle(); assert.equal(h.actions.length, 0);
  assert.equal(h.statuses.at(-1).phase, 'disconnected');
  h.online(true); await settle(); assert.equal(h.sources.length, 2);
  assert.equal(h.requests.filter(r => r.url.endsWith('/context')).length, 2);
  h.hello('epoch2'); h.action(1, 'must-not-replay', {}, 'epoch2'); await settle(); assert.equal(h.actions.length, 0);
  h.snapshot(2, 'r1', 'epoch2'); await settle(); h.action(3, 'fresh', {}, 'epoch2'); await settle();
  assert.equal(h.actions.length, 1); assert.equal(h.actions[0].eventId, 'fresh'); h.transport.stop();
});

test('offline connection startup performs no requests and online requires a new context plus full snapshot', async () => {
  const h = harness({ online: false }); await settle();
  assert.equal(h.requests.length, 0); assert.equal(h.sources.length, 0); assert.equal(h.timers.size, 0);
  assert.deepEqual(h.statuses.at(-1), { phase: 'disconnected', reason: 'browser-offline' });
  h.transport.retry(); await settle(); assert.equal(h.requests.length, 0);
  h.online(true); await settle(); assert.equal(h.requests.length, 1); assert.equal(h.sources.length, 1);
  h.online(true); await settle(); assert.equal(h.requests.length, 1, 'duplicate online does not replace a healthy connection');
  h.hello(); await settle(); assert.equal(h.statuses.at(-1).phase, 'awaiting-snapshot');
  h.snapshot(); await settle(); assert.equal(h.statuses.at(-1).phase, 'live'); h.transport.stop();
});

test('offline aborts an in-flight context, clears its deadline and ignores its late authorization', async () => {
  const pending = gate(); let first = true;
  const response = () => Response.json({ ok: true, schemaVersion: 1, ...scope, permissions: { read: true } });
  const h = harness({ fetcher: () => first ? (first = false, pending.promise) : response() }); await settle();
  assert.equal(h.timers.size, 1); const signal = h.requests[0].options.signal;
  h.online(false); assert.equal(signal.aborted, true); assert.equal(h.timers.size, 0);
  pending.resolve(response()); await settle(); assert.equal(h.sources.length, 0);
  h.online(true); await settle(); assert.equal(h.sources.length, 1); h.transport.stop();
});

test('offline aborts the full-snapshot request and removes pending retry/deadline callbacks', async () => {
  const pending = gate();
  const h = harness({ fetcher: url => url.endsWith('/context')
    ? Response.json({ ok: true, schemaVersion: 1, ...scope, permissions: { read: true } }) : pending.promise });
  await settle(); h.hello(); await settle();
  const signal = h.requests.at(-1).options.signal, callbacks = [...h.timers.values()].map(value => value.fn);
  h.online(false); assert.equal(signal.aborted, true); assert.equal(h.timers.size, 0);
  for (const callback of callbacks) callback();
  pending.resolve(Response.json({ ok: true }, { status: 202 })); await settle();
  assert.equal(h.timers.size, 0); assert.equal(h.requests.length, 2); assert.equal(h.statuses.at(-1).phase, 'disconnected');
  h.transport.stop();
});

test('online recovery waits while hidden and stop removes both network listeners permanently', async () => {
  const h = harness(); await settle(); h.hello(); await settle();
  h.online(false); h.hidden(true); const requests = h.requests.length;
  h.online(true); await settle(); assert.equal(h.requests.length, requests);
  h.hidden(false); await settle(); assert.equal(h.requests.length, requests + 1);
  assert.deepEqual([...h.networkListeners].sort(), ['offline', 'online']);
  const lateError = h.sources.at(-1).onerror; h.transport.stop();
  assert.equal(h.networkListeners.size, 0); assert.equal(h.timers.size, 0);
  const stoppedRequests = h.requests.length, stoppedStatuses = h.statuses.length;
  h.online(false); h.online(true); h.hidden(true); h.hidden(false); h.transport.retry(); lateError(); await settle();
  assert.equal(h.requests.length, stoppedRequests); assert.equal(h.statuses.length, stoppedStatuses); assert.equal(h.timers.size, 0);
});

test('online is only permission to retry; reauthentication can still reject the restored connection', async () => {
  let contexts = 0;
  const h = harness({ fetcher: () => Response.json({ ok: true, schemaVersion: 1, ...scope, permissions: { read: true } },
    { status: ++contexts === 1 ? 200 : 401 }) });
  await settle(); h.online(false); h.online(true); await settle();
  assert.equal(h.sources.length, 1); assert.equal(h.sources[0].closed, true);
  assert.equal(h.statuses.at(-1).phase, 'auth-required'); assert.equal(h.timers.size, 0); h.transport.stop();
});
