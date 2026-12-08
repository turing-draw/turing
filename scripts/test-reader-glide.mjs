import assert from 'node:assert/strict';
import { readerFixture } from './lib/reader-runtime-fixture.mjs';

const failures = [];
for (const change of ['revision', 'revision after input', 'removed target', 'replaced body', 'other owner', 'other session', 'other step', 'other diagram', 'compact', 'closed card']) {
  const f = readerFixture(), { env, body } = f;
  f.navigate('p'); const current = f.navigate('last');
  assert.deepEqual(f.smooth, [440], 'actual smooth operation started from p');
  const timer = env.deckGlideTimer.current;
  assert.equal(f.timers.get(timer)?.ms, 1520);
  const stale = f.timers.get(timer).fn;
  body.scrollTop = 185; f.time(550);
  env.readerScrollRef.current(body);
  assert.equal(env.deckGlideTo.current, 440, 'still between the starting point and destination');
  // A pending scroll selection belongs to the old revision even when the glide can continue.
  const spy = env.spyTimer.current = env.window.setTimeout(() => {}, 140);
  env.spyPendingId.current = 'mid';
  if (change === 'revision after input') env.deckGlideInput.current = true;
  env.lesson = structuredClone(env.lesson); env.sessionRevision.current = 'r2'; f.sections.last = 530;
  if (change === 'removed target') { delete f.sections.last; env.lesson.steps[0].points.pop(); }
  if (change === 'replaced body') current.narrationScrollRef.current = { ...body };
  if (change === 'other owner') env.readerScope.current = { ownerId:'two', streamId:'stream' };
  if (change === 'other session') env.sessionId.current = 'other';
  if (change === 'other step') env.step = 3;
  if (change === 'other diagram') env.diagram = 'other';
  if (change === 'compact') { env.compact = true; env.deckRef.current = false; }
  if (change === 'closed card') env.pop = null;
  try {
    f.render();
    assert.ok(f.clears.includes(spy)); assert.equal(env.spyPendingId.current, null);
    if (change.startsWith('revision')) {
      const input = change === 'revision after input';
      assert.equal(env.deckGlideTimer.current, timer, 'revision must retain the running 1520ms fallback');
      assert.equal(env.deckScrollingUntil.current, 1500, 'revision must retain the original deadline');
      assert.equal(env.deckGlideTo.current, 530, 'retarget to the revised section');
      assert.equal(env.deckGlideInput.current, input);
      assert.deepEqual(f.smooth, input ? [440] : [440,530]);
      f.time(1520); f.fire(timer);
      assert.equal(body.scrollTop, input ? 185 : 530);
      if (input) { f.fire(env.spyTimer.current); assert.deepEqual(f.picks,[{step:2,point:'mid'}]); }
      else assert.deepEqual(f.picks, []);
    } else {
      assert.ok(f.clears.includes(timer)); assert.ok(Number.isNaN(env.deckGlideTo.current));
      stale(); assert.deepEqual(f.picks, []); assert.equal(body.scrollTop, 185);
    }
    console.log('PASS reader glide / ' + change);
  } catch (error) { console.error('FAIL reader glide / ' + change + ': ' + error.message); failures.push(error); }
}
if (failures.length) throw new AggregateError(failures, 'reader glide revision');
