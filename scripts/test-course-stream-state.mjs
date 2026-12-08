import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCourseStreamState, mergeCourseSessionPatch } from '../src/lib/course-stream-state.mjs';
import { courseContentRevision, validateCourseSession, prepareCourseCacheRecord, verifyCourseCacheRecord, courseCacheKey } from '../src/lib/course-cache-schema.mjs';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { createCourseCache } from '../src/lib/course-cache.mjs';

const scope = { ownerId: 'test-owner', streamId: 'test-stream' };
const other = { ownerId: 'other-owner', streamId: 'test-stream' };
const session = (title = 'First') => ({ sessionId: 'test-session', title, lesson: { title,
  nodes: [{ id: 'a', label: 'A', step: 1 }, { id: 'b', label: 'B', step: 1 }],
  edges: [{ id: 'ab', from: 'a', to: 'b', step: 1 }],
  steps: [{ id: 1, title: 'One', narration: 'Explanation', focus: ['a'] }] } });
const snapshot = async (title = 'First', selected = scope) => {
  const value = session(title); return { scope: selected, courseRevision: await courseContentRevision(value.lesson), session: value };
};
const record = async title => ({ format: 1, ...await snapshot(title) });
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
function memoryCache(overrides = {}) {
  const stored = new Map(), saves = [];
  return { stored, saves, async load(key) { const value = stored.get(courseCacheKey(key)); return value ? { status: 'hit', record: value } : { status: 'miss' }; },
    async save(value) { saves.push(value); stored.set(courseCacheKey(value.scope), value); return { status: 'saved' }; }, ...overrides };
}
const setup = cache => createCourseStreamState({ scope, cache: cache ?? null });

test('content SHA256 matches existing server normalization, not timestamps or supplied revision', async () => {
  const value = session();
  assert.equal(await courseContentRevision(value.lesson), teachingCourseRevision(value.lesson));
  const normalized = validateCourseSession(value);
  assert.equal(await courseContentRevision(normalized.lesson), teachingCourseRevision(value.lesson));
  const invalid = { ...await record(), courseRevision: 'untrusted-revision' };
  await assert.rejects(verifyCourseCacheRecord(invalid), error => error.code === 'revision-mismatch');
});

test('full course validates atomically and is deeply frozen before exposure', async () => {
  const cache = memoryCache(), state = setup(cache), value = await snapshot();
  assert.equal((await state.applySnapshot(value)).status, 'applied');
  const good = state.getState().applied;
  assert.equal(state.getState().cacheStatus, 'saved');
  assert.ok(Object.isFrozen(good.session.lesson.nodes[0]));
  value.session.lesson.nodes[0].label = 'Later mutation';
  assert.equal(good.session.lesson.nodes[0].label, 'A');
  const bad = await snapshot('Bad'); bad.session.lesson.edges[0].to = 'absent';
  assert.equal((await state.applySnapshot(bad)).status, 'rejected');
  assert.equal(state.getState().applied, good);
  assert.equal(cache.saves.length, 1);
  assert.equal(state.getState().needsSnapshot, true);
});

test('JSON, credentials, unknown session resources and prototype fields fail closed', async () => {
  for (const value of ['{', 'null', undefined, { ...await snapshot(), authorization: 'test-only' },
    { ...await snapshot(), session: { ...session(), layouts: {} } },
    { ...await snapshot(), session: { ...session(), lesson: { ...session().lesson, accountSecret: 'test-only' } } },
    JSON.stringify(await snapshot()).replace('"label":"A"', '"label":"A","__proto__":{"polluted":true}')]) {
    const state = setup();
    assert.equal((await state.applySnapshot(value)).status, 'rejected');
    assert.equal(state.getState().applied, null);
  }
  assert.equal({}.polluted, undefined);
});

test('hash mismatch cannot overwrite the last good course or persisted record', async () => {
  const cache = memoryCache(), state = setup(cache);
  await state.applySnapshot(await snapshot()); const good = state.getState().applied;
  const bad = await snapshot('Next'); bad.courseRevision = good.courseRevision;
  assert.equal((await state.applySnapshot(bad)).code, 'revision-mismatch');
  assert.equal(state.getState().applied, good); assert.equal(cache.saves.length, 1);
});

test('merge patch keeps identity, replaces arrays, handles deletes and never mutates input', () => {
  const value = validateCourseSession(session());
  const merged = mergeCourseSessionPatch(value, { title: 'Changed', lesson: { nodes: [{ id: 'c' }], groups: null } });
  assert.equal(merged.sessionId, value.sessionId); assert.deepEqual(merged.lesson.nodes, [{ id: 'c' }]);
  assert.equal(value.lesson.nodes.length, 2);
  for (const patch of [{ sessionId: 'other' }, [], { lesson: { constructor: {} } }, { lesson: { token: 'test-only' } }]) {
    assert.throws(() => mergeCourseSessionPatch(value, patch));
  }
});

test('valid delta applies only from the exact current revision with whole-result validation', async () => {
  const state = setup(); const first = await snapshot(); await state.applySnapshot(first);
  const patch = { title: 'Next', lesson: { title: 'Next', steps: [{ id: 1, title: 'One', narration: 'Updated body', focus: ['b'] }] } };
  const next = mergeCourseSessionPatch(state.getState().applied.session, patch);
  const delta = { scope, sessionId: first.session.sessionId, baseRevision: first.courseRevision,
    courseRevision: await courseContentRevision(next.lesson), patch };
  assert.equal((await state.applyDelta(delta)).status, 'applied');
  assert.equal(state.getState().applied.session.lesson.steps[0].narration, 'Updated body');
  const good = state.getState().applied;
  assert.equal((await state.applyDelta(delta)).code, 'base-revision-mismatch');
  assert.equal(state.getState().applied, good);
  assert.equal((await state.applyDelta({ ...delta, baseRevision: good.courseRevision })).code, 'snapshot-required');
});

test('a delta with broken graph or mismatched session never partially applies', async () => {
  const state = setup(), first = await snapshot(); await state.applySnapshot(first);
  const good = state.getState().applied;
  const delta = { scope, sessionId: 'other-session', baseRevision: good.courseRevision, courseRevision: 'test', patch: { lesson: { title: 'Changed' } } };
  assert.equal((await state.applyDelta(delta)).code, 'session-mismatch');
  await state.applySnapshot(first);
  assert.equal((await state.applyDelta({ ...delta, sessionId: first.session.sessionId, patch: { lesson: { nodes: [] } } })).status, 'rejected');
  assert.equal(state.getState().applied, good);
});

test('disconnect/gap retain course but reject deltas/actions until a fresh full snapshot', async () => {
  const state = setup(), first = await snapshot(); await state.applySnapshot(first);
  const good = state.getState().applied;
  const action = { scope, sessionId: first.session.sessionId, courseRevision: first.courseRevision };
  assert.equal(state.acceptActionScope(action).status, 'accepted');
  state.requireSnapshot('disconnected');
  assert.equal(state.getState().applied, good);
  assert.equal(state.acceptActionScope(action).code, 'snapshot-required');
  assert.equal((await state.applySnapshot(first)).status, 'unchanged');
  assert.equal(state.getState().applied, good);
  assert.equal(state.acceptActionScope(action).status, 'accepted');
  for (const change of [{ scope: other }, { sessionId: 'other' }, { courseRevision: 'old' }]) {
    assert.equal(state.acceptActionScope({ ...action, ...change }).status, 'rejected');
  }
});

test('restore validates scope/hash and requires live full snapshot; a missing network snapshot never clears it', async () => {
  const cache = memoryCache(); const cached = prepareCourseCacheRecord(await record());
  cache.stored.set(courseCacheKey(scope), cached);
  const state = setup(cache);
  assert.equal((await state.restore()).status, 'restored');
  const good = state.getState().applied;
  assert.equal(state.getState().needsSnapshot, true);
  state.requireSnapshot('network-unavailable');
  assert.equal(state.getState().applied, good);
  assert.equal((await state.applySnapshot(await snapshot())).status, 'unchanged');
  assert.equal(state.getState().applied, good);
  assert.equal(cache.saves.length, 0, 'unchanged course is not rewritten');
});

test('miss, corruption and storage failures are explicit and never authorize actions', async () => {
  for (const outcome of [{ status: 'miss' }, { status: 'error', code: 'cache-unavailable' }, { status: 'corrupt', code: 'invalid-json' },
    { status: 'hit', record: { ...await record(), courseRevision: 'corrupt' } }, { status: 'hit', record: { ...await record(), scope: other } }]) {
    const state = setup(memoryCache({ load: async () => outcome }));
    const result = await state.restore();
    assert.ok(['miss', 'error', 'corrupt'].includes(result.status));
    assert.equal(state.getState().applied, null); assert.equal(state.getState().needsSnapshot, true);
  }
});

test('quota/abort and thrown storage errors preserve last good memory and durable revision', async () => {
  for (const failure of ['cache-quota', 'cache-io', 'cache-conflict']) {
    let fail = false; const cache = memoryCache(), save = cache.save;
    cache.save = async value => fail ? { status: 'error', code: failure } : save(value);
    const state = setup(cache); await state.applySnapshot(await snapshot()); const good = state.getState().applied;
    fail = true;
    assert.equal((await state.applySnapshot(await snapshot('Next'))).code, failure);
    assert.equal(state.getState().applied, good); assert.equal(cache.saves.length, 1);
    assert.equal(state.getState().cacheStatus, 'error');
  }
  const state = setup(memoryCache({ save() { throw new Error('storage failed'); } }));
  assert.equal((await state.applySnapshot(await snapshot())).code, 'cache-io');
});

test('scope switch clears old owner synchronously and ignores old async restore, including A-B-A', async () => {
  const gate = deferred(), entered = deferred();
  const state = setup(memoryCache({ load: async () => { entered.resolve(); return gate.promise; } }));
  const pending = state.restore(); await entered.promise;
  state.setScope(other); state.setScope(scope);
  assert.equal(state.getState().applied, null);
  gate.resolve({ status: 'hit', record: await record() });
  assert.equal((await pending).status, 'stale'); assert.equal(state.getState().applied, null);
});

test('scope mismatch is rejected without poisoning the selected owner state', async () => {
  const state = setup(); await state.applySnapshot(await snapshot()); const good = state.getState().applied;
  assert.equal((await state.applySnapshot(await snapshot('Other', other))).code, 'scope-mismatch');
  assert.equal(state.getState().applied, good); assert.equal(state.getState().needsSnapshot, false);
  state.setScope(other); assert.equal(state.getState().applied, null);
  assert.notEqual(courseCacheKey({ ownerId: 'a|b', streamId: 'c' }), courseCacheKey({ ownerId: 'a', streamId: 'b|c' }));
});

test('disconnect, caller invalidation and scope changes during IDB commit do not publish stale network state', async () => {
  for (const invalidate of ['disconnect', 'caller', 'scope', 'stop']) {
    const gate = deferred(), entered = deferred(); let current = true;
    const state = setup(memoryCache({ save: async () => { entered.resolve(); return gate.promise; } }));
    const pending = state.applySnapshot(await snapshot(), { isCurrent: () => current }); await entered.promise;
    if (invalidate === 'disconnect') state.requireSnapshot('disconnected');
    if (invalidate === 'caller') current = false;
    if (invalidate === 'scope') state.setScope(other);
    if (invalidate === 'stop') state.stop();
    gate.resolve({ status: 'saved' }); assert.equal((await pending).status, 'stale');
    assert.equal(state.getState().applied, null); assert.equal(state.getState().needsSnapshot, true);
  }
});

test('pending snapshot payload is copied immediately and observers cannot break transitions', async () => {
  const entered = deferred(), gate = deferred(); let saves = 0;
  const cache = memoryCache({ save: async () => { if (++saves === 1) { entered.resolve(); await gate.promise; } return { status: 'saved' }; } });
  const state = createCourseStreamState({ scope, cache, onChange() { throw new Error('UI observer'); } });
  const first = state.applySnapshot(await snapshot()); await entered.promise;
  const value = await snapshot('Second'); const second = state.applySnapshot(value);
  value.session.lesson.title = 'Mutated later'; gate.resolve();
  assert.equal((await first).status, 'applied'); assert.equal((await second).status, 'applied');
  assert.equal(state.getState().applied.session.lesson.title, 'Second');
  state.stop(); state.stop(); assert.equal(state.getState().applied, null);
});

test('only explicit cache:null permits unsaved mode; actions are never included in records', async () => {
  const state = setup(); await state.applySnapshot(await snapshot());
  assert.equal(state.getState().cacheStatus, 'disabled');
  const saved = state.getState().applied;
  assert.deepEqual(Object.keys(saved).sort(), ['courseRevision', 'format', 'scope', 'session']);
  assert.deepEqual(Object.keys(saved.session).sort(), ['lesson', 'sessionId', 'title']);
  assert.equal(Object.hasOwn(saved, 'actions'), false);
});

test('lesson title is authoritative and a title-only edit cannot reuse a content revision', async () => {
  const state = setup(), first = await snapshot(); await state.applySnapshot(first);
  const good = state.getState().applied;
  assert.equal((await state.applySnapshot({ ...first, session: { ...first.session, title: 'Unversioned' } })).status, 'rejected');
  assert.equal(state.getState().applied, good);
  await state.applySnapshot(first);
  const patch = { lesson: { title: 'Renamed' } }, updated = mergeCourseSessionPatch(good.session, patch);
  const result = await state.applyDelta({ scope, sessionId: good.session.sessionId, baseRevision: good.courseRevision,
    courseRevision: await courseContentRevision(updated.lesson), patch });
  assert.equal(result.status, 'applied'); assert.equal(result.record.session.title, 'Renamed');
});

test('size/depth and unmodeled nested fields are rejected, keeping the same last-good object', async () => {
  const state = setup(), first = await snapshot(); await state.applySnapshot(first); const good = state.getState().applied;
  let deep = {};
  for (let i = 0; i < 70; i++) deep = { nested: deep };
  const variants = [ { ...first, extra: deep }, { ...first, session: { ...first.session, title: 'x'.repeat(4 * 1024 * 1024) } },
    { ...first, session: { ...first.session, lesson: { ...first.session.lesson,
      nodes: [{ ...first.session.lesson.nodes[0], arbitraryAccountData: { value: 'not persisted' } }] } } } ];
  for (const payload of variants) {
    assert.equal((await state.applySnapshot(payload)).status, 'rejected');
    assert.equal(state.getState().applied, good);
  }
});

test('cache opening blocked, timed out and throwing security errors fail explicitly', async () => {
  const blocked = createCourseCache({ indexedDB: { open() { const request = {}; queueMicrotask(() => request.onblocked()); return request; } } });
  assert.equal((await blocked.load(scope)).code, 'cache-blocked'); blocked.close();
  const timeout = createCourseCache({ indexedDB: { open() { return {}; } }, openTimeoutMs: 1 });
  assert.equal((await timeout.load(scope)).code, 'cache-timeout'); timeout.close();
  const denied = createCourseCache({ indexedDB: { open() { throw new DOMException('Test security policy', 'SecurityError'); } } });
  assert.equal((await denied.load(scope)).code, 'cache-unavailable'); denied.close();
});

test('stopped state cannot be reactivated or expose a selected owner', async () => {
  const state = setup(); await state.applySnapshot(await snapshot()); state.stop(); state.setScope(other);
  assert.equal(state.getState().scope, null); assert.equal((await state.applySnapshot(await snapshot())).status, 'stale');
});
