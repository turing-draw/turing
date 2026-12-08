import assert from 'node:assert/strict';
import { StreamRelayCore } from '../worker/stream-relay-core.mjs';
import { createStreamRelayRouter } from '../worker/stream-auth.mjs';
import { STREAM_GRANT_HEADER, parseStreamPublish, readStreamBody, streamCourseRevision } from '../worker/stream-protocol.mjs';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { validateCourseSession, courseContentRevision } from '../src/lib/course-cache-schema.mjs';

let now = 1_800_000_000_000;
const grant = { ownerId: 'owner', streamId: 'test', actorId: 'signed-user', read: true, publish: true, expiresAt: now + 3600000 };
const lesson = { title: 'Synthetic stream test', nodes: [{ id: 'n', label: 'One' }], edges: [], steps: [] };
const revision = await streamCourseRevision(lesson);
assert.equal(revision, teachingCourseRevision(lesson), 'Worker and Node revisions match');
assert.equal(streamCourseRevision, courseContentRevision, 'Relay and browser use the same hash helper');
const nextLesson = { ...lesson, title: 'New lesson' }, nextRevision = await streamCourseRevision(nextLesson);
const core = new StreamRelayCore({ now: () => now, epoch: 'epoch-1' });
const request = (route, body, extra = {}) => new Request(`https://test.example/api/streams/test/${route}`, {
  ...(body !== undefined ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), ...extra,
});
const snapshot = (baseRevision = null, publisherId = 'publisher-1') => ({ schemaVersion: 1, epoch: core.epoch, publisherId,
  kind: 'snapshot', baseRevision, courseRevision: revision, session: { sessionId: 'session', lesson } });
const post = (body, g = grant, c = core) => c.handle(request('publish', body), g);
const read = async reader => {
  const chunk = await reader.read(); assert.equal(chunk.done, false);
  const wire = new TextDecoder().decode(chunk.value);
  return JSON.parse(wire.match(/^data: (.+)$/m)[1]);
};
const connections = [];
const connect = async (route = 'events', c = core, g = grant) => {
  const response = await c.handle(request(route), g); assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader(); connections.push(reader); return reader;
};

try {
  const publisher = await connect('publisher-events');
  assert.equal((await read(publisher)).kind, 'hello');
  assert.equal((await read(publisher)).kind, 'snapshot-required');
  const viewer = await connect();
  const hello = await read(viewer);
  assert.equal(hello.needsSnapshot, true); assert.equal(hello.seq, 0); assert.equal(hello.ownerId, 'owner');
  assert.equal((await read(publisher)).reason, 'viewer-connected');
  assert.equal((await post({ ...snapshot(), courseRevision: 'forged' })).status, 400);
  assert.equal((await post({ ...snapshot(), session: { sessionId: 'session', lesson: {} } })).status, 400);
  for (const invalidLesson of [
    { ...lesson, unknownPrivateMetadata: 'do not relay' },
    { ...lesson, diagrams: [{ id: 'main', title: 'Main' }], nodes: [{ id: 'n', label: 'One', diagram: 'missing' }] },
    { ...lesson, nodes: [{ id: 'n', label: 'One', password: 'synthetic-fixture-not-a-secret' }] },
  ]) {
    assert.throws(() => validateCourseSession({ sessionId: 'session', lesson: invalidLesson }));
    assert.equal((await post({ ...snapshot(), session: { sessionId: 'session', lesson: invalidLesson } })).status, 400, 'Relay rejects the same invalid snapshot as the cache');
  }
  assert.equal((await post({ ...snapshot(), session: { sessionId: 'x'.repeat(129), lesson } })).status, 400, 'Wire ID stays limited to 128');
  assert.equal((await post({ ...snapshot(), session: { sessionId: 'session', title: 'Wrong title', lesson } })).status, 400);
  assert.equal((await post(snapshot())).status, 202);
  const full = await read(viewer);
  assert.deepEqual(validateCourseSession(full.session), full.session, 'Relay output can be consumed by the same browser schema');
  assert.equal(full.kind, 'snapshot'); assert.equal(full.seq, 1); assert.equal(full.session.title, lesson.title);
  assert.equal('publisherId' in full, false); assert.equal('actorId' in full, false);
  assert.equal('session' in core, false); assert.equal('lesson' in core, false);
  assert.equal((await post(snapshot(null))).status, 409, 'stale CAS');
  assert.equal((await post(snapshot(revision, 'other-publisher'))).status, 409, 'one live publisher');
  const patch = { schemaVersion: 1, epoch: core.epoch, publisherId: 'publisher-1', kind: 'patch', baseRevision: revision,
    courseRevision: nextRevision, sessionId: 'session', patch: { lesson: { title: nextLesson.title } } };
  assert.equal((await post(patch)).status, 202); assert.equal((await read(viewer)).baseRevision, revision);
  const action = { schemaVersion: 1, epoch: core.epoch, publisherId: 'publisher-1', kind: 'action', baseRevision: nextRevision,
    courseRevision: nextRevision, expiresAt: now + 10000, action: { schemaVersion: 1, eventId: 'action-1', sessionId: 'session',
      courseRevision: nextRevision, diagramId: 'main', frames: [{ id: 'f', title: 'Test', text: 'Text', focus: ['n'], demo: [] }] } };
  assert.equal((await post({ ...action, expiresAt: now - 1 })).status, 400);
  assert.equal((await post(action)).status, 202);
  const live = await read(viewer); assert.equal(live.kind, 'action'); assert.equal(live.seq, 3);
  assert.equal((await (await post(action)).json()).duplicate, true); assert.equal(core.seq, 3, 'duplicate not broadcast');
  assert.equal((await post({ ...action, action: { ...action.action, frames: [{ ...action.action.frames[0], text: 'Conflict' }] } })).status, 409);
  await viewer.cancel();
  const reconnect = await connect();
  const resumed = await read(reconnect); assert.equal(resumed.kind, 'hello'); assert.equal(resumed.seq, 3);
  assert.equal(resumed.needsSnapshot, true); // No previous action or course body is queued for replay.
  const replacement = { ...snapshot(nextRevision), courseRevision: nextRevision, session: { sessionId: 'session', lesson: nextLesson } };
  assert.equal((await post(replacement)).status, 202); assert.equal((await read(reconnect)).kind, 'snapshot');
  now += 31000;
  assert.equal((await post({ ...patch, baseRevision: nextRevision, publisherId: 'new-publisher' })).status, 409, 'new lease requires full snapshot');
  assert.equal((await post({ ...replacement, publisherId: 'new-publisher' })).status, 202);
  await read(reconnect);
  assert.equal((await core.handle(request('lease', { schemaVersion: 1, epoch: core.epoch, publisherId: 'new-publisher' }), grant)).status, 200);
  assert.equal((await core.handle(request('snapshot-request', {}), grant)).status, 202);

  const restart = new StreamRelayCore({ now: () => now, epoch: 'epoch-2' });
  assert.equal((await post(replacement, grant, restart)).status, 409, 'old epoch cannot publish after eviction');
  assert.equal(restart.courseRevision, null); restart.dispose();
  const race = new StreamRelayCore({ now: () => now, epoch: core.epoch });
  const raced = await Promise.all([post(snapshot(), grant, race), post(snapshot(), grant, race)]);
  assert.deepEqual(raced.map(r => r.status).sort(), [202, 409], 'CAS checked after awaited hash'); race.dispose();
  const slow = new StreamRelayCore({ now: () => now, epoch: core.epoch, queueBytes: 350 });
  const slowReader = await connect('events', slow); await read(slowReader);
  assert.equal((await post(snapshot(), grant, slow)).status, 202);
  await assert.rejects(slowReader.read(), /slow-consumer/); slow.dispose();
  const limited = new StreamRelayCore({ now: () => now, requestBurst: 1 });
  assert.equal((await limited.handle(request('snapshot-request', {}), grant)).status, 202);
  assert.equal((await limited.handle(request('snapshot-request', {}), grant)).status, 429); limited.dispose();
  const capped = new StreamRelayCore({ now: () => now, maxViewers: 1 });
  const first = await connect('events', capped); await read(first);
  assert.equal((await capped.handle(request('events'), grant)).status, 429);
  await first.cancel(); assert.equal(capped.connections.size, 0); capped.dispose();
  assert.equal((await core.handle(request('events'), { ...grant, expiresAt: now - 1 })).status, 401);
  assert.equal((await core.handle(request('events'), { ...grant, ownerId: 'different-owner' })).status, 403);
  assert.equal((await post(replacement, { ...grant, publish: false })).status, 403);
  assert.throws(() => parseStreamPublish(JSON.stringify(snapshot()).replace('"lesson":', '"password":"forbidden","lesson":')), /forbidden-field/);
  assert.throws(() => parseStreamPublish(JSON.stringify(snapshot()).replace('"lesson":', '"__proto__":{},"lesson":')), /forbidden-field/);
  assert.throws(() => parseStreamPublish({ ...patch, patch: { sessionId: 'other' } }), /invalid-fields/);
  assert.throws(() => parseStreamPublish({ ...patch, patch: { title: 'Only title' } }), /session-title-mismatch/);
  assert.throws(() => parseStreamPublish({ ...snapshot(), extra: 'secret' }), /invalid-fields/);
  let deep = {}; for (let i = 0; i < 50; i++) deep = { nested: deep };
  assert.throws(() => parseStreamPublish({ ...snapshot(), session: { sessionId: 'session', lesson: { ...lesson, deep } } }), /payload-too-deep/);
  await assert.rejects(readStreamBody(new Request('https://test.example', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '中'.repeat(100) }), 200), /payload-too-large/);
} finally {
  core.dispose();
  await Promise.all(connections.map(reader => reader.cancel().catch(() => {})));
}

// Public reading and Bearer-only publishing. These fixed values are synthetic test fixtures, not credentials.
const testKey = 'synthetic-publisher-key-for-tests-only-0001';
const rotatedKey = 'synthetic-publisher-key-for-tests-only-0002';
let forwarded = 0;
const env = { STREAM_OWNER_ID: 'configured-owner', STREAM_IDS_JSON: '["test"]', STREAM_PUBLISH_KEY: testKey,
  STREAM_RELAYS: { getByName(name) { assert.equal(name, 'configured-owner/test'); return { async fetch(req) {
    const g = JSON.parse(req.headers.get(STREAM_GRANT_HEADER));
    forwarded++;
    assert.equal(req.headers.has('authorization'), false, 'Publisher credential never reaches the DO');
    assert.equal(req.headers.has('cookie'), false); assert.equal(req.headers.has('cf-access-jwt-assertion'), false);
    assert.ok([...req.headers.keys()].every(key => ['content-type', 'content-length', 'last-event-id', STREAM_GRANT_HEADER].includes(key)));
    assert.deepEqual(Object.keys(g).sort(), ['actorId', 'expiresAt', 'ownerId', 'publish', 'read', 'streamId']);
    assert.equal(g.expiresAt, now + 300000);
    assert.equal(JSON.stringify(g).includes(testKey), false);
    return Response.json({ ...g, body: req.method === 'POST' ? await req.json() : null });
  } }; } },
  SESSIONS: { get() { assert.fail('new stream must never touch KV'); } } };
const router = createStreamRelayRouter({ now: () => now });
const routeReq = (route, headers = {}, body = {}) => request(route,
  ['publish', 'lease', 'snapshot-request'].includes(route) ? body : undefined,
  { headers: { 'content-type': 'application/json', ...headers } });
const auth = (key = testKey) => ({ authorization: `Bearer ${key}` });
const publicContext = await router(routeReq('context', { 'x-owner-id': 'attacker' }), env);
assert.equal(publicContext.status, 200); assert.equal(publicContext.headers.get('cache-control'), 'no-store');
assert.deepEqual(await publicContext.json(), { ok: true, schemaVersion: 1, ownerId: 'configured-owner', streamId: 'test', permissions: { read: true, publish: false } });
assert.deepEqual((await (await router(routeReq('context', auth()), env)).json()).permissions, { read: true, publish: true });
for (const route of ['events', 'snapshot-request']) {
  const response = await router(routeReq(route), env); assert.equal(response.status, 200);
  const value = await response.json(); assert.equal(value.actorId, 'public-reader'); assert.equal(value.read, true); assert.equal(value.publish, false);
}
for (const route of ['publish', 'publisher-events', 'lease']) {
  assert.equal((await router(routeReq(route), env)).status, 401, `${route} requires the publishing key`);
  const response = await router(routeReq(route, auth(), { test: true }), env); assert.equal(response.status, 200);
  const value = await response.json(); assert.equal(value.actorId, 'shared-publisher'); assert.equal(value.publish, true);
  if (route !== 'publisher-events') assert.deepEqual(value.body, { test: true }, 'Sanitizing headers preserves the HTTP upload body');
}
assert.equal((await router(routeReq('context', { authorization: `bearer ${testKey}` }), env)).status, 200, 'HTTP auth scheme is case-insensitive');
for (const authorization of ['', 'Basic test', 'Bearer short', `Bearer ${rotatedKey}`, `Bearer ${testKey}, Bearer ${testKey}`, `Bearer  ${testKey}`, `Bearer ${'a'.repeat(257)}`, `Bearer ${testKey}=`, `Bearer ${testKey.toUpperCase()}`]) {
  for (const route of ['context', 'events', 'publish', 'publisher-events', 'lease']) {
    const before = forwarded;
    const response = await router(routeReq(route, { authorization }), env);
    assert.equal(response.status, 401, 'Explicit malformed or wrong credentials never fall back to public authorization');
    assert.equal(forwarded, before); assert.equal((await response.text()).includes(testKey), false);
  }
}
for (const key of [undefined, '', 'short', 12, 'a'.repeat(257), 'invalid key'.repeat(4)]) {
  const missing = { ...env, STREAM_PUBLISH_KEY: key };
  assert.equal((await router(routeReq('context'), missing)).status, 200, 'Missing publishing configuration does not disable public reading');
  assert.equal((await router(routeReq('events'), missing)).status, 200);
  assert.equal((await router(routeReq('snapshot-request'), missing)).status, 200);
  for (const route of ['publish', 'publisher-events', 'lease']) assert.equal((await router(routeReq(route, auth()), missing)).status, 503);
}
for (const value of [undefined, '', '{}', 'null', '["test","test"]', '["test","bad/path"]', '[1]', JSON.stringify(Array.from({ length: 129 }, (_, i) => `id${i}`)), ' '.repeat(16385)])
  assert.equal((await router(routeReq('context'), { ...env, STREAM_IDS_JSON: value })).status, 503);
for (const value of [undefined, '', 'bad/path', 'x'.repeat(129)]) assert.equal((await router(routeReq('context'), { ...env, STREAM_OWNER_ID: value })).status, 503);
// Every public request gets a newly constructed private-binding grant, never the caller's grant.
const forgedGrant = JSON.stringify({ ownerId: 'attacker', streamId: 'other', actorId: 'shared-publisher', publish: true, read: true, expiresAt: now + 999999 });
const forgedHeaders = { [STREAM_GRANT_HEADER]: forgedGrant, cookie: 'unneeded-cookie', 'Cf-Access-Jwt-Assertion': 'obsolete-assertion' };
const anonymousGrant = await (await router(routeReq('events', forgedHeaders), env)).json();
assert.equal(anonymousGrant.ownerId, 'configured-owner'); assert.equal(anonymousGrant.streamId, 'test');
assert.equal(anonymousGrant.actorId, 'public-reader'); assert.equal(anonymousGrant.publish, false);
assert.equal((await router(routeReq('publish', forgedHeaders), env)).status, 401, 'Forged internal grant cannot authenticate');
const publisherGrant = await (await router(routeReq('publish', { ...forgedHeaders, ...auth() }), env)).json();
assert.equal(publisherGrant.ownerId, 'configured-owner'); assert.equal(publisherGrant.streamId, 'test');
assert.equal(publisherGrant.actorId, 'shared-publisher'); assert.equal(publisherGrant.expiresAt, now + 300000);
assert.equal((await router(routeReq('context'), {})).status, 503);
assert.equal((await router(routeReq('context'), { ...env, STREAM_IDS_JSON: '[]' })).status, 404);
assert.equal((await router(new Request('https://test.example/api/streams/other/context'), env)).status, 404);
assert.equal((await router(new Request('https://test.example/api/streams/other/publish', { method: 'POST', headers: auth() }), env)).status, 404, 'Shared key cannot expand the configured stream set');
for (const origin of ['https://attacker.example', 'null', '']) assert.equal((await router(routeReq('snapshot-request', { origin }), env)).status, 403);
assert.equal((await router(routeReq('events', { origin: 'https://test.example' }), env)).status, 200);
assert.equal((await router(routeReq('publish', { ...auth(), origin: 'https://attacker.example' }), env)).status, 403);
for (const headers of [{ cookie: `publisher=${testKey}` }, { 'Cf-Access-Jwt-Assertion': 'not-a-publishing-credential', 'CF-Access-Client-Id': 'claimed-user' }, { 'x-publisher-key': testKey, 'x-actor-id': 'shared-publisher', 'x-owner-id': 'attacker' }]) {
  assert.equal((await router(routeReq('publish', headers), env)).status, 401);
  assert.equal((await (await router(routeReq('context', headers), env)).json()).permissions.publish, false);
}
for (const route of ['context', 'events', 'publisher-events']) assert.equal((await router(request(route, {}), env)).status, 405);
for (const route of ['publish', 'snapshot-request', 'lease']) assert.equal((await router(request(route), env)).status, 405);
for (const tail of ['?token=synthetic-only', '#not-a-key']) assert.equal((await router(new Request(`https://test.example/api/streams/test/context${tail}`), env)).status, 400);
assert.equal((await router(new Request('http://test.example/api/streams/test/context', { headers: auth() }), env)).status, 400, 'No credential-bearing remote HTTP');
assert.equal((await router(new Request('http://127.0.0.1/api/streams/test/context', { headers: auth() }), env)).status, 200, 'Local platform tests remain possible');
assert.equal((await router(routeReq('publish', auth()), { ...env, STREAM_RELAYS: undefined })).status, 503);
assert.equal((await router(routeReq('publish', auth()), { ...env, STREAM_PUBLISH_KEY: rotatedKey })).status, 401, 'Rotated-out key cannot write on a new request');
assert.equal((await router(routeReq('publish', auth(rotatedKey)), { ...env, STREAM_PUBLISH_KEY: rotatedKey })).status, 200);

// Exercise public SSE and authenticated HTTP uploads with the actual relay, not only a routing stub.
const authenticatedCore = new StreamRelayCore({ now: () => now, epoch: 'authenticated-epoch' });
const liveEnv = { ...env, STREAM_RELAYS: { getByName(name) { assert.equal(name, 'configured-owner/test'); return { fetch: req => authenticatedCore.handle(req, JSON.parse(req.headers.get(STREAM_GRANT_HEADER))) }; } } };
let anonymousViewer;
try {
  const response = await router(routeReq('events'), liveEnv);
  assert.equal(response.status, 200); anonymousViewer = response.body.getReader();
  const liveHello = await read(anonymousViewer); assert.equal(liveHello.kind, 'hello');
  const full = { ...snapshot(), epoch: liveHello.epoch };
  assert.equal((await router(routeReq('publish', {}, full), liveEnv)).status, 401);
  assert.equal(authenticatedCore.courseRevision, null, 'Unauthorized uploads cannot advance course state');
  assert.equal((await router(routeReq('publish', auth(), full), liveEnv)).status, 202);
  const event = await read(anonymousViewer); assert.equal(event.kind, 'snapshot'); assert.equal(event.ownerId, 'configured-owner');
  assert.equal(JSON.stringify(event).includes(testKey), false); assert.equal('actorId' in event, false);
  assert.equal((await router(routeReq('snapshot-request'), liveEnv)).status, 202);
} finally { await anonymousViewer?.cancel(); authenticatedCore.dispose(); }
assert.equal(await router(new Request('https://test.example/api/events'), env), null, 'legacy routing untouched');
console.log('PASS stream relay: HTTP upload/public SSE, no replay or KV, hash/CAS, lease, TTL/dedupe, limits, isolation, Bearer-only publishing, fixed scope, closed writes without a key, no credential forwarding');

// A viewer arriving just after another viewer's full snapshot still needs a trailing notification.
{
  let time = 10000, fired, cleared = 0;
  const relay = new StreamRelayCore({ now: () => time, setTimeoutImpl: fn => { fired = fn; return 1; }, clearTimeoutImpl: () => cleared++ });
  const events = []; relay.broadcast = event => events.push(event);
  relay.requestSnapshot('first'); assert.equal(events.length,1);
  time += 100; assert.equal(relay.requestSnapshot('late-viewer'),false); assert.equal(events.length,1);
  relay.requestSnapshot('same-burst'); time += 1900; fired(); assert.equal(events.length,2); assert.equal(events[1].reason,'coalesced-viewer-request');
  time += 100; relay.requestSnapshot('another'); relay.dispose(); assert.equal(cleared,1); fired(); assert.equal(events.length,2);
  console.log('PASS trailing new-viewer snapshot notification and disposal');
}
