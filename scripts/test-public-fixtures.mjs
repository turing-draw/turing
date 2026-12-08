import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sessionResponse } from '../server/session-response.mjs';
import { layoutKey } from '../src/lib/groupLayoutCore.ts';
import { noteRole } from '../src/lib/noteRole.ts';

const contracts = {
  'authored-course': { nodes: 126, edges: 140, groups: 27, points: [11, 7, 5, 8, 6, 5, 5, 7, 6, 7, 7, 5, 6, 7, 6, 5, 5],
    frames: [0, 0, 3, 2, 0, 0, 0, 0, 3, 3, 0, 0, 0, 3, 0, 2, 4], pointFrames: 3, layouts: 0 },
  'e2e-lesson': { nodes: 123, edges: 138, groups: 27, points: [7, 7, 5, 8, 6, 5, 5, 7, 6, 7, 7, 5, 6, 7, 6, 5, 5],
    frames: Array(17).fill(0), pointFrames: 0, layouts: 2 },
  'code-names-lesson': { nodes: 3, edges: 1, groups: 0, points: [0, 0], frames: [0, 0], pointFrames: 0, layouts: 0 },
};
const privateCourse = /vllm|qwen|pagedattention|EngineCore|AsyncLLM|AsyncMPClient|HfRenderer|multi_modal_data|"sourceRepo"/i;

for (const [name, expected] of Object.entries(contracts)) {
  const raw = await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
  assert.doesNotMatch(raw, privateCourse, `${name}: synthetic content includes no real course or source repository`);
  const fixture = JSON.parse(raw), lesson = fixture.lesson;
  const checked = sessionResponse(fixture);
  assert.equal(checked.lessonError, null, name);
  assert.deepEqual(checked.linkErrors, [], name);
  for (const field of ['nodes', 'edges', 'groups']) assert.equal((lesson[field] ?? []).length, expected[field], `${name}: ${field}`);
  assert.equal(lesson.diagrams.length, 2, `${name}: multi-diagram coverage`);
  if (expected.nodes > 3) {
    assert.equal(noteRole(lesson.nodes.find(node => node.id === 'station_021')), 'legend', `${name}: hidden legend semantics`);
    assert.equal(noteRole(lesson.nodes.find(node => node.id === 'station_025')), 'scope', `${name}: hidden scope semantics`);
  }
  assert.deepEqual(lesson.steps.map(step => step.id), expected.points.map((_, index) => index + 1));
  assert.deepEqual(lesson.steps.map(step => (step.points ?? []).length), expected.points, `${name}: subpoint coverage`);
  assert.deepEqual(lesson.steps.map(step => (step.frames ?? []).length), expected.frames, `${name}: overview frames`);
  assert.equal(lesson.steps.flatMap(step => step.points ?? []).flatMap(point => point.frames ?? []).length, expected.pointFrames, `${name}: subpoint frames`);
  if (fixture.steps) assert.deepEqual(fixture.steps, lesson.steps, `${name}: mirrored steps`);
  for (const item of [...lesson.nodes, ...lesson.edges, ...(lesson.groups ?? [])]) {
    for (const ref of item.refs ?? []) assert.match(ref.src, /^examples\/workshop\/[a-z-]+\.ts:[1-9]\d*$/, `${name}: synthetic source location`);
  }
  const cacheKeys = Object.keys(fixture.layouts);
  assert.equal(cacheKeys.length, expected.layouts, `${name}: layout coverage`);
  if (cacheKeys.length) assert.deepEqual(cacheKeys.sort(), lesson.diagrams.map(diagram => layoutKey(lesson, diagram.id)).sort(), `${name}: layout keys describe the current synthetic graph`);
}

for (const name of ['note-content.json', 'note-view.mjs', 'semantic-frames.mjs', 'glossary.json']) {
  assert.doesNotMatch(await readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'), privateCourse, `${name}: supporting fixtures are synthetic`);
}
console.log('PASS public fixtures: synthetic content, valid links, exact graph/step/frame coverage and current layout keys');
