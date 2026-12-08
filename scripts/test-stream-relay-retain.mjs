// DO keeps the last full course: a new reader receives it while no publisher is online,
// with an unchanged publisher protocol (the same CourseStreamPublisher the Mac runs).
import assert from 'node:assert/strict';
import { StreamRelayCore } from '../worker/stream-relay-core.mjs';
import { streamCourseRevision } from '../worker/stream-protocol.mjs';
import { CourseStreamPublisher } from './lib/course-stream-publisher.mjs';
import { createCourseStreamState } from '../src/lib/course-stream-state.mjs';

const lesson = { title: 'Retained course', nodes: [{ id: 'n', label: 'Node' }], edges: [], steps: [] };
const session = { sessionId: 'retained-session', lesson };
const endpoint = 'http://127.0.0.1:9999/api/streams/synthetic/';
const scope = { ownerId: 'synthetic-owner', streamId: 'synthetic' };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) {
  const deadline = Date.now() + 3000;
  while (!check()) { if (Date.now() > deadline) throw new Error(`Timed out: ${label}`); await delay(5); }
}
function memoryStore({ failSave = false } = {}) {
  const store = { value: undefined, saves: 0, clears: 0,
    load: async () => store.value,
    save: async value => { store.saves++; if (failSave) throw new Error('quota'); store.value = value; },
    clear: async () => { store.clears++; store.value = undefined; } };
  return store;
}
let now = Date.now();
const grant = { ...scope, actorId: 'synthetic-actor', read: true, publish: true, expiresAt: now + 3_600_000 };
const readerGrant = { ...grant, actorId: 'public-reader', publish: false };
async function relay(store, epoch) {
  const core = new StreamRelayCore({ epoch, now: () => now, requestBurst: 1000, store });
  await core.restore();
  return core;
}
function events(response) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  return { reader, async next() {
    for (;;) {
      const match = /data: (.+)\n\n/.exec(buffer);
      if (match) { buffer = buffer.slice(match.index + match[0].length); return JSON.parse(match[1]); }
      const chunk = await reader.read(); assert.equal(chunk.done, false, 'stream ended');
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  } };
}
const viewer = async core => events(await core.handle(new Request(`${endpoint}events`), readerGrant));
const fetcherFor = get => async (url, init) => {
  if (new URL(url).pathname.endsWith('/context')) return Response.json({ ok: true, schemaVersion: 1, ...scope, permissions: { read: true, publish: true } });
  return get().handle(new Request(url, init), grant);
};
// Replays a reader's view: hello, then contiguous seq applied through the browser's own state module.
async function apply(state, event) {
  const input = event.kind === 'snapshot' ? { scope, courseRevision: event.courseRevision, session: event.session }
    : { scope, courseRevision: event.courseRevision, sessionId: event.sessionId, baseRevision: event.baseRevision, patch: event.patch };
  return event.kind === 'snapshot' ? state.applySnapshot(input) : state.applyDelta(input);
}

const revision = await streamCourseRevision(lesson);
const store = memoryStore();
let core = await relay(store, 'epoch-1');
// 1. No stored course yet: unchanged behaviour (hello seq 0, no replay).
{
  const v = await viewer(core); const hello = await v.next();
  assert.equal(hello.kind, 'hello'); assert.equal(hello.seq, 0); assert.equal(hello.courseRevision, null);
  await v.reader.cancel();
}
// 2. Real publisher uploads; the course is retained and stored once.
const publisher = new CourseStreamPublisher({ endpoint, session, fetch: fetcherFor(() => core), publisherId: 'publisher-1',
  now: () => now, retryMinMs: 5, retryMaxMs: 10, requestTimeoutMs: 1000, helloTimeoutMs: 500, controlIdleMs: 1000 });
await publisher.start();
assert.equal(publisher.status.ready, true);
assert.equal(store.saves, 1, 'first snapshot stored');
assert.equal(JSON.parse(store.value).courseRevision, revision);
// 3. A new reader receives the retained course immediately, as seq hello+1, and later updates stay contiguous.
{
  const v = await viewer(core); const hello = await v.next(), full = await v.next();
  assert.equal(hello.kind, 'hello'); assert.equal(full.kind, 'snapshot'); assert.equal(full.seq, hello.seq + 1);
  assert.equal(full.epoch, hello.epoch); assert.equal(full.courseRevision, revision);
  const state = createCourseStreamState({ scope, cache: null });
  assert.equal((await apply(state, full)).status, 'applied');
  now += 2001; // let the publisher's own full answer to this reader pass the coalescing window
  await publisher.publishPatch({ lesson: { title: 'Changed while connected' } });
  let event = await v.next();
  while (event.kind === 'snapshot') { assert.ok(['applied', 'unchanged'].includes((await apply(state, event)).status)); event = await v.next(); }
  assert.equal(event.kind, 'patch'); assert.equal((await apply(state, event)).status, 'applied');
  assert.equal(state.getState().applied.session.lesson.title, 'Changed while connected');
  await v.reader.cancel();
}
await until(() => JSON.parse(store.value).session.lesson.title === 'Changed while connected', 'patch merged into the stored course');
const patchedRevision = JSON.parse(store.value).courseRevision;
assert.equal(patchedRevision, await streamCourseRevision({ ...lesson, title: 'Changed while connected' }), 'stored patch result is hash-verified');
const savesBeforeRepeat = store.saves;
// 4. The publisher resending the same full course (every new reader triggers it) does not rewrite storage.
{
  now += 2001;
  const v = await viewer(core); await v.next(); await v.next();
  await until(() => core.seq >= 4, 'publisher answered the new reader');
  assert.equal(store.saves, savesBeforeRepeat, 'unchanged full snapshot is not stored again');
  await v.reader.cancel();
}
// 5. Eviction: a new instance with the same storage serves the course with no publisher online.
publisher.stop(); await publisher.loop; core.dispose();
core = await relay(store, 'epoch-2');
{
  const v = await viewer(core); const hello = await v.next(), full = await v.next();
  assert.equal(hello.seq, 0); assert.equal(hello.courseRevision, null, 'coordination state is still fresh after eviction');
  assert.equal(full.kind, 'snapshot'); assert.equal(full.seq, 1); assert.equal(full.courseRevision, patchedRevision);
  const state = createCourseStreamState({ scope, cache: null });
  assert.equal((await apply(state, full)).status, 'applied');
  // 6. The unchanged publisher reconnects to the fresh epoch without a conflict (base null), as on the Mac.
  const statuses = [];
  const again = new CourseStreamPublisher({ endpoint, session: { ...session, lesson: { ...lesson, title: 'Republished' } },
    fetch: fetcherFor(() => core), publisherId: 'publisher-2', now: () => now, retryMinMs: 5, retryMaxMs: 10,
    requestTimeoutMs: 1000, helloTimeoutMs: 500, controlIdleMs: 1000, onStatus: value => statuses.push(value.state) });
  await again.start();
  assert.equal(again.status.ready, true); assert.ok(!statuses.includes('conflict'), 'no publisher conflict');
  let event = await v.next();
  assert.equal(event.kind, 'snapshot'); assert.equal(event.seq, 2, 'publisher snapshot follows the retained seq');
  assert.equal((await apply(state, event)).status, 'applied');
  assert.equal(JSON.parse(store.value).session.lesson.title, 'Republished');
  again.stop(); await again.loop; await v.reader.cancel(); core.dispose();
}
// 7. Corrupt or forged storage is ignored; a failing store never rejects a publish.
{
  const bad = memoryStore(); bad.value = JSON.stringify({ format: 1, scope, courseRevision: 'f'.repeat(64), session });
  const c = await relay(bad, 'epoch-3');
  assert.equal(c.retained, null); assert.equal(c.seq, 0);
  const v = await viewer(c); assert.equal((await v.next()).seq, 0); await v.reader.cancel(); c.dispose();
  const failing = memoryStore({ failSave: true });
  const f = await relay(failing, 'epoch-4');
  const p = new CourseStreamPublisher({ endpoint, session, fetch: fetcherFor(() => f), publisherId: 'publisher-3', now: () => now,
    retryMinMs: 5, retryMaxMs: 10, requestTimeoutMs: 1000, helloTimeoutMs: 500, controlIdleMs: 1000 });
  await p.start(); assert.equal(p.status.ready, true, 'storage failure does not fail the publish');
  p.stop(); await p.loop; f.dispose();
}
// 8. A foreign scope never receives another stream's retained record.
{
  const foreign = memoryStore(); foreign.value = store.value;
  const c = await relay(foreign, 'epoch-5');
  const other = { ...readerGrant, streamId: 'other' };
  const response = await c.handle(new Request('http://127.0.0.1:9999/api/streams/other/events'), other);
  const v = events(response); const hello = await v.next();
  assert.equal(hello.streamId, 'other'); assert.equal(hello.seq, c.seq, 'no replay position reserved for a foreign record');
  const next = await Promise.race([v.next(), delay(100).then(() => null)]);
  assert.equal(next, null, 'no replay into another scope');
  await v.reader.cancel(); c.dispose();
}
console.log('PASS stream relay retained course: stored once per revision, replayed to new readers at a contiguous seq, survives eviction, unchanged publisher protocol, corrupt/foreign/failing storage ignored');
process.exit(0);
