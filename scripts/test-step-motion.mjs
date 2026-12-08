import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relatedStepEdges } from '../src/lib/stepMotion.ts';
import { stepMotionFixture } from './fixtures/step-motion.mjs';

const { lesson } = stepMotionFixture();
const step = lesson.steps[0];
const ids = (focus, point, diagram = 'main') => relatedStepEdges(lesson, { ...step, focus }, point, diagram).map(edge => edge.id);

test('whole step uses only its own focus when no point is selected', () => {
  assert.deepEqual(ids(['ab', 'bc'], null), ['ab', 'bc']);
  assert.deepEqual(ids(['a', 'b'], undefined), ['ab', 'ba']);
  assert.deepEqual(relatedStepEdges(lesson, undefined, { focus: ['ab'] }, 'main'), []);
  assert.deepEqual(ids(undefined, null), []);
});

test('overlapping explicit edges never add the remaining step edges', () => {
  assert.deepEqual(ids(['ab', 'bc'], { focus: ['ab'] }), ['ab']);
  assert.deepEqual(ids(['bc'], { focus: ['ba', 'ab', 'ab'] }), ['ba', 'ab']);
});

test('disjoint point edges exclude all step edges', () => {
  assert.deepEqual(ids(['ab', 'bc'], { focus: ['cd'] }), ['cd']);
});

test('empty or missing point focus never inherits step paths', () => {
  for (const point of [{ focus: [] }, {}, { focus: undefined }]) {
    assert.deepEqual(ids(['ab', 'bc'], point), []);
    assert.deepEqual(ids(['a', 'b', 'c'], point), []);
  }
});

test('explicit point edges take priority over inferred paths', () => {
  assert.deepEqual(ids(['bc'], { focus: ['a', 'b', 'c', 'cd'] }), ['cd']);
  assert.deepEqual(ids(['a', 'b', 'bc'], null), ['bc']);
});

test('point nodes infer only edges between their endpoints, independent of the step', () => {
  assert.deepEqual(ids(['ab', 'bc'], { focus: ['c', 'd'] }), ['cd']);
  assert.deepEqual(ids(['a', 'b', 'c'], { focus: ['b', 'c'] }), ['bc']);
  assert.deepEqual(ids(['b', 'c'], { focus: ['a', 'd'] }), [], '不连接不相邻的两个节点');
});

test('current diagram filters explicit edges and inferred nodes', () => {
  assert.deepEqual(ids(['bc'], { focus: ['ab', 'xy'] }), ['ab']);
  assert.deepEqual(ids(['bc'], { focus: ['ab', 'xy'] }, 'other'), ['xy']);
  assert.deepEqual(ids(['ab'], { focus: ['xy'] }), []);
  assert.deepEqual(ids(['ab'], { focus: ['x', 'y'] }), []);
  assert.deepEqual(ids(['bc'], { focus: ['a', 'b', 'x', 'y'] }), ['ab', 'ba']);
  assert.deepEqual(ids(['bc'], { focus: ['a', 'b', 'x', 'y'] }, 'other'), ['xy']);
  assert.deepEqual(ids(['bc'], { focus: ['xy', 'a', 'b'] }), ['ab', 'ba'], '别图显式边不阻止本图节点推导');
  assert.deepEqual(ids(['bc'], { focus: ['a', 'x', 'y'] }), ['ab', 'ba'], '先按图过滤，再计单节点');
  assert.deepEqual(ids(['ab'], { focus: ['a', 'b'] }, 'unknown'), []);
});

test('legend and scope blocks and their edges cannot become paths', () => {
  assert.deepEqual(ids(['ab'], { focus: ['to-legend', 'from-scope'] }), []);
  assert.deepEqual(ids(['ab'], { focus: ['legend', 'scope'] }), []);
  assert.deepEqual(ids(['bc'], { focus: ['ab', 'to-legend', 'from-scope'] }), ['ab']);
  assert.deepEqual(ids(['bc'], { focus: ['a', 'b', 'legend', 'scope'] }), ['ab', 'ba']);
  assert.deepEqual(ids(['bc'], { focus: ['a', 'legend', 'scope'] }), ['ab', 'ba'], '说明块不计为第二个节点');
  assert.deepEqual(ids(['bc'], { focus: ['to-legend', 'a', 'b'] }), ['ab', 'ba']);
});

test('one node selects its incoming and outgoing edges without step completion', () => {
  assert.deepEqual(ids(['cd'], { focus: ['b'] }), ['ab', 'ba', 'bc']);
  assert.deepEqual(ids(['ab', 'bc'], { focus: ['d'] }), ['cd']);
  assert.deepEqual(ids(['ab'], { focus: ['isolated'] }), []);
  assert.deepEqual(ids(['a'], null), ['ab', 'ba']);
  assert.deepEqual(ids(['bc'], { focus: ['a', 'a', 'unknown', 'group-ab'] }), ['ab', 'ba']);
  assert.deepEqual(ids(['ab'], { focus: ['group-ab', 'unknown'] }), [], '分组不展开，未知 id 不当节点');
});

test('switching between points, a blank point, diagrams and whole steps recomputes paths', () => {
  const select = (point, diagram = 'main', current = step) => relatedStepEdges(lesson, current, point, diagram).map(edge => edge.id);
  const [a, b, empty, missing, nodes, single, other] = step.points;
  assert.deepEqual(select(null), ['ab', 'bc']);
  assert.deepEqual(select(a), ['ab']);
  assert.deepEqual(select(b), ['cd']);
  assert.deepEqual(select(empty), []);
  assert.deepEqual(select(missing), []);
  assert.deepEqual(select(nodes), ['bc']);
  assert.deepEqual(select(single), ['cd']);
  assert.deepEqual(select(other, 'other'), ['xy']);
  assert.deepEqual(select(other), []);
  assert.deepEqual(select(a), ['ab']);
  assert.deepEqual(select(null), ['ab', 'bc']);
  assert.deepEqual(select(null, 'main', lesson.steps[1]), ['bc']);
});

test('selection preserves lesson data, edge order and return direction', () => {
  const before = structuredClone(lesson);
  const selected = relatedStepEdges(lesson, step, { focus: ['ba', 'ab'] }, 'main');
  assert.deepEqual(selected.map(edge => edge.id), ['ba', 'ab']);
  assert.strictEqual(selected[0], lesson.edges[1]);
  assert.equal(selected[0].back, true);
  assert.equal(selected[0].from, 'b');
  assert.equal(selected[0].to, 'a');
  assert.deepEqual(lesson, before);
});

test('authored hops preserve order, repeats and physical reverse independently of business direction', async () => {
  const { relatedStepHops } = await import('../src/lib/stepMotion.ts');
  const demo = [{edge:'bc',direction:'outbound'}, {edge:'ab', reverse:true,direction:'outbound'}, {edge:'ab',direction:'return'}];
  const before = structuredClone(lesson);
  const hops = relatedStepHops(lesson, step, {focus:[],demo}, 'main');
  assert.deepEqual(hops.map(h=>[h.edge.id,h.reverse,h.direction]), [['bc',false,'outbound'],['ab',true,'outbound'],['ab',false,'return']]);
  assert.deepEqual(lesson,before);
  assert.deepEqual(relatedStepHops(lesson, {...step,demo}, {focus:['a'],demo:[]}, 'main'), []);
  assert.deepEqual(relatedStepHops(lesson, {...step,demo}, {focus:[]}, 'main'), [], '子点不继承章节路径');
  assert.deepEqual(relatedStepHops(lesson, step, {focus:['a'],demo:[{edge:'xy'}]}, 'main'), [], '其他图路径不得回退为邻边');
  assert.deepEqual(relatedStepHops(lesson, step, {focus:[],demo:[{edge:'xy'},{edge:'to-legend'},{edge:'ab'}]}, 'main').map(h=>h.edge.id), ['ab']);
});
