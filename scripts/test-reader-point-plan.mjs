import assert from 'node:assert/strict';
import { stepFlowEdgeIds } from '../src/lib/edgeFlow.ts';
import { readerFixture } from './lib/reader-runtime-fixture.mjs';

const failures = [];
for (const change of ['lesson revision', 'revision identity', 'owner', 'revoke', 'session', 'compact', 'position']) {
  const { env, render } = readerFixture();
  const step = { id: 2, focus: ['b','c','bc'] };
  const lesson = { title: 'shared', nodes: ['a','b','c'].map(id => ({ id, label:id, step:2 })),
    edges: [{id:'ab',from:'a',to:'b',step:2},{id:'bc',from:'b',to:'c',step:2}], steps:[step] };
  env.lesson = lesson;
  const old = [{ focus: ['a','b','ab'], ids: ['a'], text: 'old' }];
  render().publish(old);
  assert.deepEqual(render().frames, old);
  if (change === 'lesson revision') env.lesson = structuredClone(lesson);
  if (change === 'revision identity') env.sessionRevision.current = 'r2';
  if (change === 'owner') env.readerScope.current = { ownerId:'two', streamId:'stream' };
  if (change === 'revoke') { env.readerScope.current = null; env.lesson = null; }
  if (change === 'session') env.sessionId.current = 'other';
  if (change === 'compact') env.compact = true;
  if (change === 'position') env.activePoint = 'other';
  try {
    const frames = render().frames;
    const edges = env.lesson ? stepFlowEdgeIds(env.lesson,step,null,'main',frames[0]?.focus) : [];
    assert.deepEqual({ frames, edges }, { frames:[], edges: env.lesson ? ['bc'] : [] });
    if (change === 'compact') { env.compact = false; assert.deepEqual(render().frames, [], 'desktop waits for its current plan'); }
    if (env.lesson) { render().publish(old); assert.deepEqual(render().frames, old, 'replacement may have identical frames'); }
    console.log('PASS point plan / ' + change);
  } catch (error) { console.error('FAIL point plan / ' + change); failures.push(error); }
}
if (failures.length) throw new AggregateError(failures, 'stale point plan');
