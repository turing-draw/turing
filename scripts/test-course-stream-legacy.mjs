import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validateLesson, pointContent } from '../src/lib/lesson.mjs';
import { relatedStepHops } from '../src/lib/stepMotion.ts';
import { validateCourseSession, courseContentRevision, verifyCourseCacheRecord } from '../src/lib/course-cache-schema.mjs';
import { createCourseStreamState, mergeCourseSessionPatch } from '../src/lib/course-stream-state.mjs';
import { parseStreamPublish, streamCourseRevision } from '../worker/stream-protocol.mjs';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { sessionResponse } from '../server/session-response.mjs';
import { legacyCourseStreamFixture } from './fixtures/legacy-course-stream.mjs';

const scope = { ownerId: 'synthetic-owner', streamId: 'synthetic-stream' };
const envelope = (session, courseRevision) => ({ schemaVersion: 1, kind: 'snapshot', epoch: 'synthetic-epoch',
  publisherId: 'synthetic-publisher', baseRevision: null, courseRevision, session });
const flow = lesson => lesson.diagrams[0].flows[0];
async function revisions(lesson) {
  const hash = teachingCourseRevision(lesson);
  assert.equal(await courseContentRevision(lesson), hash);
  assert.equal(await streamCourseRevision(lesson), hash);
  return hash;
}

test('repository legacy courses and samples pass without deleting authored fields', async () => {
  for (const path of ['./fixtures/authored-course.json', './fixtures/e2e-lesson.json',
    './fixtures/code-names-lesson.json', '../src/samples/https.json', '../src/samples/tcp.json']) {
    const input = JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
    const lesson = input.lesson ?? input, original = structuredClone(lesson);
    const normalized = validateCourseSession({ sessionId: 'synthetic-repository-check', lesson }).lesson;
    assert.deepEqual(normalized, validateLesson(lesson), path);
    assert.equal(await revisions(normalized), await revisions(lesson), path);
    assert.deepEqual(lesson, original, 'repository input stays unchanged');
  }
});

test('legacy courses without flows retain their baseline content hash', async () => {
  const lesson = { title: 'Legacy without flows', nodes: [
    { id: 'a', label: 'A', code: ['legacy'], src: 'synthetic/a.py:1' }, { id: 'b', label: 'B' },
  ], edges: [{ id: 'ab', from: 'a', to: 'b' }], steps: [] };
  // Recorded against the unchanged 879b2c5 / cec3fee baseline normalization.
  const baseline = '2dec3254692ba0fd53f6fcee724b1c9752e3513d1714e10eb68007eaa4015a1a';
  assert.equal(await revisions(lesson), baseline);
  assert.equal(await revisions(validateCourseSession({ sessionId: 'synthetic-no-flows', lesson }).lesson), baseline);
});

test('27 legacy flow hops, source metadata and existing rendering projections remain intact', async () => {
  const input = legacyCourseStreamFixture({ withCodes: true }), original = structuredClone(input);
  const legacy = sessionResponse(input), normalized = validateCourseSession(input);
  assert.equal(legacy.lessonError, null);
  assert.deepEqual(normalized.lesson, legacy.lesson);
  const lesson = normalized.lesson;
  assert.equal(flow(lesson).hops.length, 27);
  assert.deepEqual(flow(lesson), flow(input.lesson), 'all flow text, order, duplicates and reverse flags survive');
  assert.equal(new Set(flow(lesson).hops.map(hop => hop.edge)).size, 18);
  assert.ok(flow(lesson).hops[0].code.length > 232);
  assert.ok(flow(lesson).hops[0].code.includes('\n'));
  assert.equal(lesson.steps.length, 17);
  assert.deepEqual(lesson.groups.map((group, index) => group.refs ? index : -1).filter(index => index >= 0), [1, 2, 4, 5, 8, 9, 10, 12, 13]);
  assert.deepEqual(lesson.groups, input.lesson.groups);
  assert.deepEqual(lesson.nodes[0].code, input.lesson.nodes[0].code);
  assert.equal(lesson.nodes[0].src, input.lesson.nodes[0].src);
  assert.deepEqual(lesson.nodes[0].refs, input.lesson.nodes[0].code.map(code => ({ code, src: input.lesson.nodes[0].src })));
  assert.deepEqual(lesson.nodes[1].refs, input.lesson.nodes[1].refs, 'explicit refs retain precedence over old code/src');
  assert.deepEqual(lesson.edges[0].refs, [{ code: '', src: 'synthetic/edge.py:23' }]);
  assert.deepEqual(lesson.edges.map(edge => edge.seq), input.lesson.edges.map(edge => edge.seq));
  for (const point of [null, lesson.steps[0].points[0]]) {
    const owner = point ?? lesson.steps[0], hops = relatedStepHops(lesson, lesson.steps[0], point, 'route');
    assert.equal(hops.length, 27);
    assert.deepEqual(hops.map(hop => [hop.edge.id, hop.reverse, hop.direction]),
      owner.demo.map(hop => [hop.edge, hop.reverse ?? false, hop.direction]));
  }
  assert.deepEqual(pointContent(lesson.steps[0].points[0]), { text: 'Original point', more: 'Explicit analysis' });
  const metadataOnly = structuredClone(input);
  delete metadataOnly.lesson.steps[0].demo; metadataOnly.lesson.steps[0].focus = [];
  const metadataLesson = validateCourseSession(metadataOnly).lesson;
  assert.deepEqual(relatedStepHops(metadataLesson, metadataLesson.steps[0], null, 'route'), [], 'flows are not silently mapped to demo');
  assert.equal(await revisions(lesson), await revisions(input.lesson));
  assert.deepEqual(input, original);
});

test('legacy fields survive publish normalization, snapshot, delta and verified cache restoration', async () => {
  let stored;
  // A serialized cache adapter verifies records, without claiming actual IndexedDB coverage.
  const cache = { async save(record) { stored = JSON.stringify(await verifyCourseCacheRecord(record, scope)); return { status: 'saved' }; },
    async load() { return stored ? { status: 'hit', record: JSON.parse(stored) } : { status: 'miss' }; } };
  const input = legacyCourseStreamFixture(), original = structuredClone(input);
  assert.equal(flow(input.lesson).hops.every(hop => !Object.hasOwn(hop, 'code')), true);
  const revision = await revisions(input.lesson), published = parseStreamPublish(envelope(input, revision));
  const metadataOnly = structuredClone(input);
  flow(metadataOnly.lesson).hops[0].label += ' New metadata.';
  assert.notEqual(await revisions(metadataOnly.lesson), revision, 'flow metadata alone changes the hash');
  const state = createCourseStreamState({ scope, cache });
  assert.equal((await state.applySnapshot({ scope, courseRevision: revision, session: published.session })).status, 'applied');
  assert.deepEqual(state.getState().applied.session, validateCourseSession(input));
  assert.ok(Object.isFrozen(flow(state.getState().applied.session.lesson).hops[26]));
  const next = structuredClone(input);
  flow(next.lesson).hops.reverse();
  flow(next.lesson).hops[0].label += ' Revised handoff.';
  next.lesson.groups[1].refs[0].src = 'synthetic/group-1.py:56';
  next.lesson.steps[0].points[0].more = 'Revised analysis';
  const patch = { lesson: { diagrams: next.lesson.diagrams, groups: next.lesson.groups, steps: next.lesson.steps } };
  const nextRevision = await revisions(next.lesson);
  assert.notEqual(nextRevision, revision);
  const delta = parseStreamPublish({ ...envelope(input, nextRevision), kind: 'patch', baseRevision: revision,
    session: undefined, sessionId: input.sessionId, patch });
  assert.deepEqual(mergeCourseSessionPatch(published.session, patch).lesson, validateLesson(next.lesson));
  const { sessionId, baseRevision, courseRevision } = delta;
  assert.equal((await state.applyDelta({ scope, sessionId, baseRevision, courseRevision, patch: delta.patch })).status, 'applied');
  assert.deepEqual(state.getState().applied.session.lesson, validateLesson(next.lesson));
  state.stop();
  const restored = createCourseStreamState({ scope, cache });
  assert.equal((await restored.restore()).status, 'restored');
  assert.deepEqual(restored.getState().applied.session.lesson, validateLesson(next.lesson));
  assert.equal(flow(restored.getState().applied.session.lesson).hops.every(hop => !Object.hasOwn(hop, 'code')), true, 'absent code is not synthesized');
  assert.equal(restored.getState().applied.courseRevision, nextRevision);
  assert.equal(restored.getState().needsSnapshot, true);
  assert.deepEqual(input, original);
  restored.stop();
});

test('invalid legacy references/types and unknown fields fail closed without altering last-good', async () => {
  const input = legacyCourseStreamFixture(), revision = await revisions(input.lesson);
  const first = { scope, courseRevision: revision, session: input };
  const state = createCourseStreamState({ scope, cache: null });
  const variants = [
    lesson => { lesson.groups[1].refs = 'invalid'; },
    lesson => { lesson.groups[1].refs = Array(7).fill({ code: 'too-many' }); },
    lesson => { lesson.groups[1].refs[0].src = '../outside.py:1'; },
    lesson => { lesson.groups[1].refs[0].side = 'invalid'; },
    lesson => { lesson.groups[1].refs[0].url = 'https://example.test'; },
    lesson => { lesson.diagrams[0].flows = {}; },
    lesson => { lesson.diagrams[0].flows = [null]; },
    lesson => { flow(lesson).id = 1; },
    lesson => { lesson.diagrams[0].flows.push(structuredClone(flow(lesson))); },
    lesson => { flow(lesson).title = ''; },
    lesson => { delete flow(lesson).hops; },
    lesson => { flow(lesson).hops = {}; },
    lesson => { flow(lesson).hops[0] = null; },
    lesson => { flow(lesson).hops[0].edge = 'missing'; },
    lesson => { flow(lesson).hops[0].edge = 'other-edge'; },
    lesson => { flow(lesson).hops[0].step = 18; },
    lesson => { flow(lesson).hops[0].step = '1'; },
    lesson => { flow(lesson).hops[0].step = 1.5; },
    lesson => { flow(lesson).hops[0].code = {}; },
    lesson => { flow(lesson).hops[0].label = null; },
    lesson => { flow(lesson).hops[0].reverse = 1; },
    lesson => { flow(lesson).unknown = true; },
    lesson => { flow(lesson).hops[0].unknown = true; },
    lesson => { lesson.flowPaths = []; },
    lesson => { lesson.flow = []; },
    lesson => { flow(lesson).hops[0].token = 'synthetic'; },
    lesson => { Object.defineProperty(flow(lesson).hops[0], '__proto__', { value: {}, enumerable: true }); },
  ];
  for (const change of variants) {
    const bad = structuredClone(input); change(bad.lesson); const original = structuredClone(bad);
    assert.throws(() => validateCourseSession(bad));
    assert.throws(() => parseStreamPublish(envelope(bad, revision)));
    await state.applySnapshot(first); const good = state.getState().applied;
    assert.equal((await state.applySnapshot({ ...first, session: bad })).status, 'rejected');
    assert.equal(state.getState().applied, good);
    await state.applySnapshot(first);
    assert.equal((await state.applyDelta({ scope, sessionId: input.sessionId, baseRevision: revision,
      courseRevision: revision, patch: { lesson: bad.lesson } })).status, 'rejected');
    assert.equal(state.getState().applied, good, 'invalid delta cannot replace last-good');
    assert.deepEqual(bad, original);
  }
  assert.equal({}.polluted, undefined);
  state.stop();
});

test('flow step references follow normalized legacy step semantics without rewriting hops', () => {
  const input = legacyCourseStreamFixture();
  flow(input.lesson).hops.forEach((hop, i) => { hop.step = i % 3 + 1; });
  input.lesson.steps = [input.lesson.steps[0]];
  input.lesson.nodes[0].step = 3;
  const normalized = validateCourseSession(input);
  assert.deepEqual(normalized.lesson.steps.map(step => step.id), [1, 2, 3]);
  assert.deepEqual(flow(normalized.lesson).hops, flow(input.lesson).hops);
});
