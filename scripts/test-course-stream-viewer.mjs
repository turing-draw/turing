import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startCourseStreamViewer } from '../src/lib/course-stream-viewer.mjs';
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(setImmediate); };
const gate = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };
function setup({ fetcher, restore, render, read = true } = {}) {
  const doc = new EventTarget(); doc.hidden = false;
  const events = [], timers = new Map(), signals = [], connections = []; let owner = 'one', timerId = 0;
  const viewer = startCourseStreamViewer({ streamId: 'course', doc,
    fetchImpl: async (url, options) => { signals.push(options.signal); events.push('context'); return fetcher ? fetcher(url, options) : Response.json({ ok: true, schemaVersion: 1, streamId: 'course', ownerId: owner, permissions: { read } }); },
    createState: ({ scope }) => { events.push(`cache:${scope.ownerId}`); return { stop: () => events.push(`stop-cache:${scope.ownerId}`), requireSnapshot() {}, restore: async () => restore ? restore() : ({ status: 'miss' }) }; },
    connect: options => { connections.push(options); events.push(`connect:${options.scope.ownerId}`); return { stop: () => events.push('stop-connection') }; },
    onSession: async (...args) => { events.push('render'); return render ? render(...args) : { status: 'applied' }; },
    onScopeChange: scope => events.push(`clear:${scope?.ownerId ?? 'none'}`), onStatus: status => events.push(status.phase),
    setTimeoutImpl: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeoutImpl: id => timers.delete(id),
  });
  return { viewer, events, timers, doc, signals, connections, owner: value => owner = value };
}
test('authentication precedes scoped cache and connection', async () => {
  const h = setup(); await settle(); assert.deepEqual(h.events, ['connecting', 'context', 'clear:one', 'cache:one', 'connect:one']);
  h.viewer.stop(); assert.equal(h.timers.size, 0); assert.equal(h.signals[0].aborted, true);
});
test('invalid auth does not read cached private content or automatically retry', async () => {
  for (const code of [401,403]) { const h = setup({ fetcher: () => Response.json({}, { status: code }) }); await settle();
    assert.deepEqual(h.events, ['connecting','context','auth-required']); assert.equal(h.timers.size, 0); h.viewer.stop(); }
  for (const read of [false,null,'true']) { const h = setup({ read }); await settle(); assert.equal(h.events.at(-1), 'auth-required'); assert.equal(h.events.some(x=>x.startsWith('cache:')), false); h.viewer.stop(); }
});
test('a pending cached render yields to the transport and owner change invalidates its callback', async () => {
  const pending = gate(); let first = true;
  let oldCurrent;
  const h = setup({ restore: () => ({ status: 'restored', record: { session: { sessionId: 'course', lesson: {} }, courseRevision: 'r1' } }), render: (_data, current) => {
    if (first) { first = false; oldCurrent = current; return pending.promise; }
    return { status: 'applied' };
  } });
  await settle(); assert.ok(h.events.includes('connect:one'));
  h.owner('two'); h.viewer.retry(); await settle(); assert.ok(h.events.includes('stop-cache:one')); assert.ok(h.events.includes('clear:two')); assert.ok(h.events.includes('connect:two'));
  assert.equal(oldCurrent(), false);
  pending.resolve({ status: 'applied' }); await settle(); assert.equal(h.events.filter(x => x === 'connect:one').length, 1); h.viewer.stop();
});
for (const outcome of ['invalid', 'retry', 'throw']) test('new snapshot renders after cached render ' + outcome, async () => {
  const revisions = [];
  const h = setup({ restore: () => ({ status: 'restored', record }), render: (data, current) => {
    if (data.courseRevision === 'r1') {
      if (outcome === 'throw') throw new Error('unrenderable');
      return { status: outcome };
    }
    if (current()) revisions.push(data.courseRevision);
    return { status: 'applied' };
  } });
  await settle(); assert.equal(h.connections.length, 1, '一个坏缓存不能阻止建立快照连接');
  await h.connections[0].onSession({ ok: true, ...record.session, courseRevision: 'r2' }, () => true);
  assert.deepEqual(revisions, ['r2']);
  h.viewer.stop();
});
test('cache failures are explicit and never become silent memory-only connections', async () => {
  const h = setup({ restore: () => ({ status: 'error', code: 'cache-unavailable' }) }); await settle(); assert.equal(h.events.at(-1), 'storage-error'); assert.equal(h.events.some(x=>x.startsWith('connect:')), false); h.viewer.stop();
});
test('bootstrap network errors back off; stop prevents late completion', async () => {
  const h = setup({ fetcher: () => { throw new Error('offline'); } }); await settle(); assert.equal(h.events.at(-1), 'disconnected'); assert.ok([...h.timers.values()].some(x=>x.delay===2000)); h.viewer.stop(); assert.equal(h.timers.size, 0);
  const late = gate(), other = setup({ fetcher: () => late.promise }); await settle(); other.viewer.stop(); late.resolve(Response.json({ ok: true, schemaVersion: 1, streamId: 'course', ownerId: 'one', permissions: { read: true } })); await settle(); assert.equal(other.events.some(x=>x.startsWith('cache:')), false);
});

test('automatic reauthorization clears the prior owner before bootstrapping the new one', async () => {
  const h=setup(); await settle(); h.owner('two');
  h.connections[0].onStatus({phase:'auth-required',reason:'scope-changed'});
  assert.ok(h.events.includes('clear:none')); assert.ok(h.events.includes('stop-cache:one'));
  await settle(); assert.ok(h.events.includes('connect:two'));
  assert.ok(h.events.indexOf('clear:none')<h.events.indexOf('cache:two')); h.viewer.stop();
});

// Cache first (2026-11-10): offline reload opens the last confirmed owner's cache before the context answers.
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: key => map.has(key) ? map.get(key) : null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
}
function cacheFirst({ fetcher, storage, restore, render }) {
  const doc = new EventTarget(); doc.hidden = false;
  const events = [], timers = new Map(), connections = []; let timerId = 0;
  const viewer = startCourseStreamViewer({ streamId: 'course', doc, storage,
    fetchImpl: async (url, options) => { events.push('context'); return fetcher(url, options); },
    createState: ({ scope }) => { events.push(`cache:${scope.ownerId}`); let applied = null; return { stop: () => events.push(`stop-cache:${scope.ownerId}`), requireSnapshot() {},
      restore: async () => { if (applied) return { status: 'unchanged', record: applied }; const r = restore(scope); applied = r.record ?? null; return r; } }; },
    connect: options => { connections.push(options); events.push(`connect:${options.scope.ownerId}`); return { stop: () => events.push('stop-connection') }; },
    onSession: async (data, current) => { events.push(`render:${data.courseRevision}`); return render ? render(data, current) : { status: 'applied' }; },
    onScopeChange: scope => events.push(`clear:${scope?.ownerId ?? 'none'}`), onStatus: status => events.push(status.phase),
    setTimeoutImpl: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeoutImpl: id => timers.delete(id),
  });
  return { viewer, events, timers, connections };
}
const record = { session: { sessionId: 'course', lesson: {} }, courseRevision: 'r1' };
const ok = owner => Response.json({ ok: true, schemaVersion: 1, streamId: 'course', ownerId: owner, permissions: { read: true } });
test('offline reload renders the cached course of the last confirmed owner, then keeps retrying', async () => {
  const storage = memoryStorage({ 'turing-stream-owner:course': 'one' });
  const h = cacheFirst({ storage, fetcher: () => { throw new Error('offline'); }, restore: () => ({ status: 'restored', record }) });
  await settle();
  assert.ok(h.events.includes('render:r1') && h.events.includes('context'), 'cache remains readable on network failure');
  assert.ok(h.events.includes('disconnected')); assert.equal(h.events.includes('clear:none'), false, 'a network failure keeps the course');
  assert.ok([...h.timers.values()].some(x => x.delay === 2000)); h.viewer.stop();
});
test('first successful context records the owner; a fresh browser still waits for the network', async () => {
  const storage = memoryStorage();
  const h = cacheFirst({ storage, fetcher: () => ok('one'), restore: () => ({ status: 'miss' }) });
  await settle();
  assert.deepEqual(h.events, ['connecting', 'context', 'clear:one', 'cache:one', 'connect:one']);
  assert.equal(storage.map.get('turing-stream-owner:course'), 'one'); h.viewer.stop();
});
test('same owner online: cached view stays, no duplicate scope reset', async () => {
  const storage = memoryStorage({ 'turing-stream-owner:course': 'one' });
  const h = cacheFirst({ storage, fetcher: () => ok('one'), restore: () => ({ status: 'restored', record }) });
  await settle();
  assert.equal(h.events.filter(x => x.startsWith('clear:')).length, 1); assert.equal(h.events.filter(x => x.startsWith('cache:')).length, 1);
  assert.equal(h.events.filter(x => x === 'render:r1').length, 1, 'same cached record is offered only once at bootstrap');
  assert.ok(h.events.includes('connect:one')); h.viewer.stop();
});
test('server owner change replaces the cached owner; explicit refusal revokes the cached view', async () => {
  const storage = memoryStorage({ 'turing-stream-owner:course': 'one' });
  const h = cacheFirst({ storage, fetcher: () => ok('two'), restore: scope => scope.ownerId === 'one' ? { status: 'restored', record } : { status: 'miss' } });
  await settle();
  assert.ok(h.events.includes('stop-cache:one')); assert.ok(h.events.includes('clear:two')); assert.ok(h.events.includes('connect:two'));
  assert.equal(storage.map.get('turing-stream-owner:course'), 'two'); h.viewer.stop();
  const denied = memoryStorage({ 'turing-stream-owner:course': 'one' });
  const context = gate();
  const d = cacheFirst({ storage: denied, fetcher: () => context.promise, restore: () => ({ status: 'restored', record }) });
  await settle(); assert.ok(d.events.includes('render:r1'), 'cache is readable while authorization is pending');
  context.resolve(Response.json({}, { status: 403 })); await settle();
  assert.ok(d.events.includes('render:r1')); assert.ok(d.events.includes('clear:none')); assert.equal(d.events.at(-1), 'auth-required');
  assert.equal(denied.map.has('turing-stream-owner:course'), false); d.viewer.stop();
});
test('late local rendering cannot replace the newer network snapshot or survive a transport refusal', async () => {
  const storage = memoryStorage({ 'turing-stream-owner:course': 'one' }), pending = gate(), applied = [];
  const h = cacheFirst({ storage, fetcher: () => ok('one'), restore: () => ({ status: 'restored', record }),
    render: async (data, current) => {
      if (data.courseRevision === 'r1') await pending.promise;
      if (!current()) return { status: 'stale' };
      applied.push(data.courseRevision); return { status: 'applied' };
    } });
  await settle(); assert.equal(h.connections.length, 1);
  const conn = h.connections[0];
  await conn.onSession({ ...record.session, courseRevision: 'r2' }, () => true);
  pending.resolve(); await settle(); assert.deepEqual(applied, ['r2']);
  conn.onStatus({ phase: 'auth-required', reason: 'unauthorized' });
  assert.ok(h.events.includes('clear:none'));
  assert.equal(storage.map.has('turing-stream-owner:course'), false);
  h.viewer.stop();
});
