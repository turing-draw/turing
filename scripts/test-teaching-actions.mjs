import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTeachingActionQueue, parseTeachingAction, validateTeachingFrame, TEACHING_ACTION_EVENT } from '../src/lib/teaching-actions.mjs';

const SCOPE = { sessionId: 'test-session', courseRevision: 'revision-1', diagramId: 'main' };
const lesson = { diagrams: [{ id: 'main', title: 'Main' }], nodes: [
  { id: 'a', label: 'A' }, { id: 'b', label: 'B' },
  { id: 'legend', kind: 'note', label: '图例' }, { id: 'scope', kind: 'note', label: '工作范围' },
  { id: 'note', kind: 'note', role: 'note', label: 'Note' },
], edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'hidden', from: 'legend', to: 'b' }],
  groups: [{ id: 'g', children: ['a', 'b'] }, { id: 'empty', children: ['legend'] }] };
const frame = (id = 'first') => ({ id, title: id, text: 'Inputs, action and result.', focus: ['a', 'ab'], anchor: 'a', demo: [{ edge: 'ab' }] });
const event = (eventId = 'event-1', frames = [frame()]) => ({ schemaVersion: 1, eventId, ...SCOPE, frames });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
function setup(options = {}) {
  let scope = { ...SCOPE };
  const calls = [], states = [];
  const queue = createTeachingActionQueue({ getScope: () => scope, validateFrame: value => validateTeachingFrame(value, lesson),
    playFrame: async (value, context) => { calls.push({ value, context }); }, onChange: value => states.push(value), ...options });
  return { queue, calls, states, setScope: value => { scope = value; } };
}
const rejected = (queue, payload, code = 'invalid-payload') => assert.equal(queue.receive(payload).code, code);

test('wire name and parser preserve semantic fields, order, repeated hops and explicit empty demo', () => {
  assert.equal(TEACHING_ACTION_EVENT, 'teaching-action');
  const first = frame(); first.demo = [{ edge: 'ab', reverse: true, direction: 'return' }, { edge: 'ab' }];
  const second = { ...frame('second'), demo: [], text: 'Markdown with\nnewlines and `code`.' };
  const payload = event('event-1', [first, second]);
  const parsed = parseTeachingAction(JSON.stringify(payload));
  assert.deepEqual(parsed, payload);
  assert.ok(Object.isFrozen(parsed.frames[0].demo[0]));
  payload.frames[0].demo.length = 0;
  assert.equal(parsed.frames[0].demo.length, 2);
});

test('reject malformed schema, executable/geometry fields, invalid frames and non-JSON', () => {
  const { queue } = setup();
  const malformed = [null, [], 5, '{', undefined, {}, { ...event(), schemaVersion: 2 }, { ...event(), eventId: '' },
    { ...event(), diagramId: 'main/bad' }, { ...event(), courseRevision: 1 }, { ...event(), frames: [] },
    { ...event(), script: 'bad' }, { ...event(), frames: [frame(), frame()] }];
  const variants = [ { demo: undefined }, { demo: null }, { html: '<b>bad</b>' }, { camera: { x: 0, y: 0 } },
    { style: 'color:red' }, { title: '' }, { text: '' }, { id: 'invalid id' }, { focus: [] },
    { focus: [null] }, { focus: Array(65).fill('a') }, { anchor: 'b' }, { demo: Array(65).fill({ edge: 'ab' }) },
    { demo: [{ edge: 'ab', reverse: 'yes' }] }, { demo: [{ edge: 'ab', direction: 'forward' }] },
    { demo: [{ edge: 'ab', script: 'bad' }] } ];
  for (const payload of malformed) rejected(queue, payload);
  for (const variant of variants) rejected(queue, event('event-1', [{ ...frame(), ...variant }]));
  const cycle = {}; cycle.self = cycle; rejected(queue, cycle);
  rejected(queue, event('too-many', Array.from({ length: 13 }, (_, i) => frame(`f${i}`))));
  assert.equal(queue.getState().pendingFrames, 0);
});

test('enforce UTF-8 wire bytes and inclusive event size boundary', () => {
  const payload = event(); payload.frames[0].text = '教'.repeat(100);
  const wire = JSON.stringify(payload), bytes = Buffer.byteLength(wire);
  assert.equal(setup({ maxEventBytes: bytes }).queue.receive(wire).status, 'accepted');
  rejected(setup({ maxEventBytes: bytes - 1 }).queue, wire, 'event-too-large');
  rejected(setup().queue, event('large', [{ ...frame(), text: 'x'.repeat(65536) }]), 'event-too-large');
});

test('reject foreign sessions, stale/future revisions and wrong diagrams without accepting IDs', () => {
  const { queue, setScope } = setup();
  for (const patch of [{ sessionId: 'other' }, { courseRevision: 'revision-0' }, { courseRevision: 'revision-2' }, { diagramId: 'other' }]) {
    rejected(queue, { ...event(), ...patch }, 'scope-mismatch');
  }
  setScope(null); rejected(queue, event(), 'missing-scope');
  setScope(SCOPE); assert.equal(queue.receive(event()).status, 'accepted');
});

test('validate focus, node anchor, and demo against the applied visible diagram atomically', () => {
  const { queue } = setup();
  for (const patch of [{ focus: ['a', 'foreign'], anchor: 'a' }, { focus: ['legend'], anchor: 'legend' },
    { focus: ['scope'], anchor: 'scope' }, { focus: ['empty'], anchor: undefined },
    { focus: ['ab'], anchor: 'ab' }, { demo: [{ edge: 'missing' }] }, { demo: [{ edge: 'a' }] }, { demo: [{ edge: 'hidden' }] }]) {
    rejected(queue, event('event-1', [frame('valid'), { ...frame('invalid'), ...patch }]), 'invalid-frame');
    assert.equal(queue.getState().pendingFrames, 0);
  }
  assert.throws(() => validateTeachingFrame(frame(), { ...lesson, diagrams: [{ id: 'main' }, { id: 'other' }] }), /single-diagram/);
  assert.doesNotThrow(() => validateTeachingFrame({ ...frame(), focus: ['g', 'note', 'a'] }, lesson));
  assert.equal(queue.receive(event()).status, 'accepted');
});

test('stable property-order duplicates are ignored and conflicting IDs fail before/after playback and cancel', async () => {
  const { queue, calls } = setup();
  const payload = event(); assert.equal(queue.receive(payload).status, 'accepted');
  const reverseKeys = JSON.parse(JSON.stringify(payload), (_key, value) => value && !Array.isArray(value) && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).reverse()) : value);
  assert.equal(queue.receive(reverseKeys).status, 'duplicate');
  rejected(queue, event('event-1', [{ ...frame(), text: 'Changed' }]), 'event-id-conflict');
  assert.equal((await queue.next()).status, 'done');
  assert.equal(queue.receive(payload).status, 'duplicate');
  queue.cancel('disconnected'); assert.equal(queue.receive(payload).status, 'duplicate');
  rejected(queue, event('event-1', [{ ...frame(), demo: [] }]), 'event-id-conflict');
  assert.equal(calls.length, 1);
});

test('bounded queue rejects whole batches without consuming IDs and frees capacity on completion', async () => {
  const { queue } = setup({ maxQueuedFrames: 2 });
  assert.equal(queue.receive(event()).status, 'accepted');
  const batch = event('batch', [frame('one'), frame('two')]);
  rejected(queue, batch, 'queue-full');
  assert.equal(queue.getState().pendingFrames, 1);
  await queue.next(); assert.equal(queue.receive(batch).status, 'accepted');
  await queue.next(); assert.equal(queue.getState().pendingFrames, 1);
  assert.equal(queue.receive(event('third')).status, 'accepted');
});

test('byte capacity and dedupe capacity reject explicitly without evicting accepted event identities', async () => {
  const payload = event(), bytes = Buffer.byteLength(JSON.stringify(payload));
  const { queue } = setup({ maxQueuedBytes: bytes });
  assert.equal(queue.receive(payload).status, 'accepted');
  rejected(queue, event('event-2'), 'queue-full');
  await queue.next(); assert.equal(queue.receive(event('event-2')).status, 'accepted');
  const limited = setup({ maxSeenEvents: 1 }).queue;
  limited.receive(payload); await limited.next();
  rejected(limited, event('event-2'), 'dedupe-full');
  assert.equal(limited.receive(payload).status, 'duplicate');
});

test('manual Next plays one ordered frame only, preserving no-path/reduced-motion completion', async () => {
  const { queue, calls } = setup();
  assert.equal((await queue.next()).status, 'ignored');
  queue.receive(event('first-batch', [frame('one'), { ...frame('two'), demo: [] }]));
  queue.receive(event('second-batch', [frame('three')]));
  assert.equal(calls.length, 0);
  assert.equal(queue.getState().status, 'ready');
  for (const [index, expected] of ['one', 'two', 'three'].entries()) {
    const result = await queue.next(); await flush();
    assert.equal(calls.length, index + 1);
    assert.equal(calls[index].value.id, expected);
    assert.equal(result.status, index === 2 ? 'done' : 'played');
    assert.equal(queue.getState().pendingFrames, 2 - index);
  }
  assert.deepEqual(calls[1].value.demo, []);
  assert.equal((await queue.next()).status, 'ignored');
  assert.equal(queue.getState().current.frame.id, 'three');
});

test('single consumer ignores repeated Next while busy', async () => {
  const pending = deferred(), played = [];
  const { queue } = setup({ playFrame: (value) => { played.push(value.id); return pending.promise; } });
  queue.receive(event('event-1', [frame('one'), frame('two')]));
  const first = queue.next();
  assert.equal(queue.getState().busy, true);
  assert.equal((await queue.next()).status, 'ignored');
  assert.equal((await queue.next()).status, 'ignored');
  assert.deepEqual(played, ['one']);
  pending.resolve(); assert.equal((await first).status, 'played');
  assert.equal(queue.getState().current.frameIndex, 0);
});

test('disconnect aborts current, clears unplayed actions and settles even a never-resolving player', async () => {
  const pending = deferred(); let signal;
  const { queue } = setup({ playFrame: (_value, context) => { signal = context.signal; return pending.promise; } });
  queue.receive(event('event-1', [frame('one'), frame('two')]));
  const playing = queue.next(); queue.cancel('disconnected');
  assert.equal((await playing).status, 'cancelled');
  assert.equal(signal.aborted, true); assert.equal(signal.reason, 'disconnected');
  assert.equal(queue.getState().reason, 'disconnected'); assert.equal(queue.getState().pendingFrames, 0);
  assert.equal((await queue.next()).status, 'ignored');
  pending.reject(new Error('late player rejection')); await flush();
  assert.equal(queue.getState().status, 'cancelled');
});

test('late completion cannot finish or advance a newly received action after cancel', async () => {
  const first = deferred(), second = deferred(); let count = 0;
  const { queue } = setup({ playFrame: () => (++count === 1 ? first.promise : second.promise) });
  queue.receive(event()); const old = queue.next(); queue.cancel('navigation');
  queue.receive(event('new-event')); const current = queue.next();
  first.resolve(); assert.equal((await old).status, 'cancelled'); await flush();
  assert.equal(queue.getState().status, 'playing'); assert.equal(queue.getState().current.eventId, 'new-event');
  second.resolve(); assert.equal((await current).status, 'done');
});

test('player rejection or synchronous throw clears the remaining batch and exposes failure', async () => {
  for (const playFrame of [() => { throw new Error('failed'); }, async () => { throw new Error('failed'); }]) {
    const { queue } = setup({ playFrame }); queue.receive(event('event-1', [frame('one'), frame('two')]));
    const result = await queue.next(); assert.equal(result.status, 'failed'); assert.equal(result.code, 'playback-failed');
    assert.equal(queue.getState().reason, 'playback-failed'); assert.equal(queue.getState().pendingFrames, 0);
  }
});

test('scope changes cancel before receive/Next/state inspection and at async completion', async () => {
  for (const hook of ['receive', 'next', 'getState', 'completion']) {
    const pending = deferred(); let signal;
    const { queue, setScope } = setup({ playFrame: (_frame, context) => { signal = context.signal; return pending.promise; } });
    queue.receive(event()); const old = queue.next();
    setScope({ ...SCOPE, courseRevision: 'revision-2' });
    if (hook === 'receive') rejected(queue, event('late'), 'scope-mismatch');
    if (hook === 'next') assert.equal((await queue.next()).status, 'ignored');
    if (hook === 'getState') queue.getState();
    pending.resolve(); assert.equal((await old).status, 'cancelled');
    assert.equal(signal.aborted, true); assert.equal(queue.getState().reason, 'scope-changed');
    assert.equal(queue.getState().pendingFrames, 0);
    assert.equal(queue.receive({ ...event(), courseRevision: 'revision-2' }).status, 'accepted');
  }
});

test('references are revalidated before playback; rejected receive is atomic and does not retain event ID', async () => {
  let valid = false;
  const { queue, calls } = setup({ validateFrame: () => { if (!valid) throw new Error('no longer visible'); } });
  rejected(queue, event(), 'invalid-frame'); valid = true;
  assert.equal(queue.receive(event()).status, 'accepted'); valid = false;
  assert.equal((await queue.next()).code, 'invalid-frame'); assert.equal(calls.length, 0);
  assert.equal(queue.getState().pendingFrames, 0);
});

test('stop needs no listener, aborts independently, is idempotent and prevents future work', async () => {
  const pending = deferred(); let signal, notifications = 0;
  const { queue } = setup({ onChange: () => { notifications++; throw new Error('observer unavailable'); },
    playFrame: (_frame, context) => { signal = context.signal; return pending.promise; } });
  queue.receive(event()); const playing = queue.next(); queue.stop(); const count = notifications;
  assert.equal((await playing).status, 'cancelled'); assert.equal(signal.aborted, true);
  queue.stop(); queue.cancel('late'); assert.equal(notifications, count);
  rejected(queue, event('late'), 'stopped'); assert.equal((await queue.next()).status, 'ignored');
  pending.resolve(); await flush(); assert.equal(queue.getState().status, 'stopped');
  const withoutListener = setup({ onChange: undefined }).queue;
  withoutListener.receive(event()); withoutListener.stop(); assert.equal(withoutListener.getState().pendingFrames, 0);
});

test('a subscriber cancelling during playing prevents invoking the player', async () => {
  let queue, played = false;
  queue = setup({ playFrame: async () => { played = true; }, onChange: state => { if (state.status === 'playing') queue.cancel('navigation'); } }).queue;
  queue.receive(event()); assert.equal((await queue.next()).status, 'cancelled'); assert.equal(played, false);
});

test('scope replacement during validation cannot enqueue stale frames', () => {
  let replace = false; let setScope;
  const setupResult = setup({ validateFrame: () => { if (replace) setScope(null); } });
  setScope = setupResult.setScope; replace = true;
  rejected(setupResult.queue, event(), 'scope-mismatch'); assert.equal(setupResult.queue.getState().pendingFrames, 0);
});

test('invalid limits fail at configuration time', () => {
  for (const options of [{ maxEventBytes: 0 }, { maxQueuedFrames: Infinity }, { maxSeenEvents: -1 }, { maxFramesPerEvent: 1.5 }, { maxOther: 3 }]) {
    assert.throws(() => setup(options), /Invalid limit/);
  }
});


test('asynchronous validators are rejected without an unhandled rejection', async () => {
  const { queue } = setup({ validateFrame: async () => { throw new Error('too late'); } });
  rejected(queue, event(), 'invalid-frame');
  await flush();
  assert.equal(queue.getState().pendingFrames, 0);
});

test('stream deadlines are checked again at each manual start, never extended by duplicates', async () => {
  let time = 1000;
  const { queue, calls } = setup({ now: () => time });
  assert.equal(queue.receive(event(), { expiresAt: 1500 }).status, 'accepted');
  time = 1600;
  assert.equal((await queue.next()).status, 'cancelled');
  assert.equal(queue.getState().reason, 'expired'); assert.equal(calls.length, 0);
  assert.equal(queue.receive(event('second', [frame('one'), frame('two')]), { expiresAt: 2000 }).status, 'accepted');
  await queue.next(); assert.equal(calls.length, 1);
  time = 2100; await queue.next(); assert.equal(calls.length, 1); assert.equal(queue.getState().reason, 'expired');
  assert.equal(queue.receive(event('bad'), { expiresAt: 2100 }).code, 'action-expired');
  assert.equal(queue.receive(event('far'), { expiresAt: 40000 }).code, 'action-expired');
  time = 3000;
  assert.equal(queue.receive(event('duplicate'), { expiresAt: 3500 }).status, 'accepted');
  assert.equal(queue.receive(event('duplicate'), { expiresAt: 4500 }).status, 'duplicate');
  time = 3600; await queue.next(); assert.equal(calls.length, 1); assert.equal(queue.getState().reason, 'expired');
  // Legacy local actions deliberately have no network deadline.
  assert.equal(queue.receive(event('legacy')).status, 'accepted'); time = 999999; await queue.next(); assert.equal(calls.length, 2);
});

test('manual continuation discards only expired tails and releases their queue capacity', async () => {
  let time = 1000;
  const first = event('one', [frame('played'), frame('expired')]);
  const second = event('two', [frame('also-expired')]);
  const live = event('three', [frame('still-live')]);
  const maxQueuedBytes = [first, second, live].reduce((n, item) => n + Buffer.byteLength(JSON.stringify(item)), 0);
  const { queue, calls } = setup({ now: () => time, maxQueuedFrames: 4, maxQueuedBytes });
  for (const [batch, expiresAt] of [[first, 1500], [second, 1600], [live, 2000]]) {
    assert.equal(queue.receive(batch, { expiresAt }).status, 'accepted');
  }
  await queue.next();
  time = 1700;
  assert.equal((await queue.next()).status, 'done', '一次手动继续播放下一有效事件');
  assert.deepEqual(calls.map(call => call.value.id), ['played', 'still-live']);
  assert.equal(queue.getState().pendingFrames, 0);
  assert.equal(queue.receive(live, { expiresAt: 2500 }).status, 'duplicate');
  assert.equal((await queue.next()).status, 'ignored');
  for (const batch of [first, second, live]) assert.equal(queue.receive({ ...batch, eventId: batch.eventId.toUpperCase() }).status, 'accepted');
});
