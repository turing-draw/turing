import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startCourseStreamViewer, lastScopeKey } from '../src/lib/course-stream-viewer.mjs';
import { connectCourseStream } from '../src/lib/course-stream-connection.mjs';
import { createCourseStreamState } from '../src/lib/course-stream-state.mjs';
import { scope, streamId, snapshot, teaching } from './lib/cache-render-course.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check, label) {
  const deadline = performance.now() + 2000;
  while (!check() && performance.now() < deadline) await tick();
  assert.ok(check(), label);
}
function gate() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function reader(t) {
  const doc = new EventTarget(), network = new EventTarget(), disk = new Map(), keys = new Map();
  doc.hidden = false;
  keys.set(lastScopeKey(streamId), scope.ownerId);
  disk.set(scope.ownerId, { format: 1, scope, ...snapshot('r1') });
  const h = { owner: scope.ownerId, access: true, picture: null, phase: null, reasons: [], requests: [], commits: [], actions: [] };
  let source, seq, transportCount = 0;
  const viewer = startCourseStreamViewer({ streamId, doc,
    storage: { getItem: k => keys.get(k), setItem: (k,v) => keys.set(k,v), removeItem: k => keys.delete(k) },
    fetchImpl: async url => {
      if (url.endsWith('snapshot-request')) return h.requestResponse ?? new Response(null, { status: 202 });
      if (typeof h.access === 'number') return new Response(null, { status: h.access });
      if (h.access === 'login') return { status: 200, ok: true, redirected: true };
      return Response.json({ ok: true, schemaVersion: 1, ownerId: h.owner, streamId, permissions: { read: h.access } });
    },
    createState: ({ scope }) => createCourseStreamState({ scope, cache: {
      async load() { const record = disk.get(scope.ownerId); return record ? { status: 'hit', record } : { status: 'miss' }; },
      async save(record) { disk.set(scope.ownerId, record); return { status: 'saved' }; }, close() {},
    } }),
    connect: options => connectCourseStream({ ...options, networkTarget: network, createEventSource() {
      source = new EventTarget(); source.close = () => {}; transportCount++; seq = -1; return source;
    } }),
    hasCourse: () => h.picture !== null,
    onScopeChange() { h.picture = null; },
    onSession: async (data, current) => {
      const layout = gate(), ready = gate(), title = data.lesson.title;
      h.requests.push({ title, current, layout, ready });
      if (await layout.promise === false) return { status: 'retry' };
      if (!current()) return { status: 'stale' };
      h.picture = title; h.commits.push(title);
      await ready.promise;
      return { status: 'applied' };
    },
    onAction: action => h.actions.push(action.eventId),
    onStatus: ({ phase, reason }) => { h.phase = phase; h.reasons.push(reason); },
  });
  t.after(() => { viewer.stop(); for (const q of h.requests) { q.layout.resolve(); q.ready.resolve(); } });
  h.send = body => source.dispatchEvent(new MessageEvent('turing-stream', { data: JSON.stringify({
    schemaVersion: 1, ownerId: h.owner, streamId, epoch: 'epoch', seq: ++seq, ...body,
  }) }));
  h.request = async i => { await until(() => h.requests.length > i, 'render request ' + i); return h.requests[i]; };
  h.hello = () => h.send({ kind: 'hello', needsSnapshot: true });
  h.down = () => network.dispatchEvent(new Event('offline'));
  h.up = () => network.dispatchEvent(new Event('online'));
  h.connects = () => transportCount;
  h.hide = () => { doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')); };
  h.stop = () => viewer.stop();
  await until(() => source && h.requests.length, 'real scoped restore and stream connection');
  h.hello();
  return h;
}

async function firstNetwork(h) {
  h.send({ kind: 'snapshot', ...snapshot('r2') });
  const request = await h.request(1);
  assert.deepEqual(h.requests.map(x => x.title), ['r1', 'r2']);
  return request;
}

for (const failure of ['offline', 'render-failed']) test('empty first render / ' + failure, async t => {
  const h = await reader(t), original = h.requests[0], net = await firstNetwork(h);
  h.send(teaching(snapshot('r2'), 1));
  if (failure === 'offline') h.down(); else net.layout.resolve(false);
  await until(() => h.reasons.includes(failure === 'offline' ? 'browser-offline' : failure), 'interruption delivered');
  original.layout.resolve(); net.layout.resolve(); original.ready.resolve(); net.ready.resolve(); await tick();
  assert.deepEqual(h.requests.map(q => q.title), ['r1','r2','r1'], 'fresh read-only render after interrupted first snapshot');
  const rescue = h.requests[2]; rescue.layout.resolve(); rescue.ready.resolve(); await tick();
  assert.deepEqual(h.commits, ['r1']); assert.deepEqual(h.actions, []);
  assert.equal(h.phase, failure === 'offline' ? 'disconnected' : 'awaiting-snapshot');
  h.down(); await tick(); assert.equal(h.requests.length, 3, 'once only');
});

for (const painted of ['r1','r2']) test('committed picture survives before rendererReady / ' + painted, async t => {
  const h = await reader(t), cache = h.requests[0];
  if (painted === 'r1') { cache.layout.resolve(); await until(() => h.picture === 'r1', 'r1 committed'); }
  const net = await firstNetwork(h);
  if (painted === 'r2') { net.layout.resolve(); await until(() => h.picture === 'r2', 'r2 committed'); }
  h.down(); cache.layout.resolve(); cache.ready.resolve(); net.layout.resolve(); net.ready.resolve(); await tick();
  assert.deepEqual(h.commits, [painted]); assert.equal(h.requests.length, 2); assert.equal(h.picture, painted);
});

test('new network render takes over a pending rescue and alone releases actions', async t => {
  const h = await reader(t);
  await firstNetwork(h); h.down(); await tick();
  const rescue = h.requests[2];
  h.up(); await until(() => h.connects() === 2, 'reconnected'); h.hello();
  h.send(teaching(snapshot('r1'), 1)); // A readable cache never opens the network action queue.
  h.send({ kind: 'snapshot', ...snapshot('r3') });
  await until(() => h.requests.at(-1).title === 'r3', 'new first snapshot');
  const newer = h.requests.at(-1);
  h.send(teaching(snapshot('r3'), 2)); newer.layout.resolve(); await tick();
  for (const q of h.requests.slice(0, -1)) { q.layout.resolve(); q.ready.resolve(); }
  await tick(); assert.deepEqual(h.commits, ['r3']); assert.deepEqual(h.actions, []);
  newer.ready.resolve(); await until(() => h.actions.length, 'network renderer ready');
  assert.deepEqual(h.actions, ['event-2']); assert.equal(rescue?.title, 'r1', 'rescue had started');
});

for (const reason of [401,403,'login','no-read','owner','hidden','stop']) test('discard before pending cache commit / ' + reason, async t => {
  const h = await reader(t);
  await firstNetwork(h); h.down(); await tick();
  if (reason === 'hidden') h.hide();
  else if (reason === 'stop') h.stop();
  else {
    if (reason === 'owner') h.owner = 'two'; else h.access = reason === 'no-read' ? false : reason;
    h.up();
    await until(() => reason === 'owner' ? h.connects() === 2 : h.phase === 'auth-required', 'owner or permission checked');
  }
  for (const q of h.requests) { q.layout.resolve(); q.ready.resolve(); }
  await tick(); assert.deepEqual(h.commits, []); assert.equal(h.picture, null); assert.deepEqual(h.actions, []);
});

test('login redirect from a snapshot request revokes the readable cache', async t => {
  const h = await reader(t), cache = h.requests[0];
  cache.layout.resolve(); cache.ready.resolve(); await until(() => h.picture === 'r1', 'cached view');
  h.requestResponse = { status: 200, ok: true, redirected: true };
  h.hello(); await tick();
  assert.equal(h.phase, 'auth-required', 'redirect revokes snapshot access'); assert.equal(h.picture, null);
});
