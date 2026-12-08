// 纯内存测试跳转完成屏障；手动推进时间，不等待真实超时。
import assert from 'node:assert/strict';
import { createModuleJump, waitForModuleJumps } from '../src/lib/moduleJump.ts';

function manualTimers() {
  let now = 0, nextId = 0;
  const scheduled = new Map(), cleared = [];
  return {
    scheduled, cleared,
    setTimeout(callback, delay) {
      const id = nextId++;
      scheduled.set(id, { at: now + delay, callback });
      return id;
    },
    clearTimeout(id) { cleared.push(id); scheduled.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, item] of [...scheduled].sort((a, b) => a[1].at - b[1].at)) {
        if (item.at > now || !scheduled.has(id)) continue;
        scheduled.delete(id);
        item.callback();
      }
    },
  };
}

{
  const timers = manualTimers();
  const jump = createModuleJump(timers);
  let resolved = 0;
  jump.finished.then(() => { resolved++; });
  assert.equal(jump.done, false);
  assert.equal(jump.cameraDone, false);
  assert.equal(jump.flashDone, false);
  assert.equal(timers.scheduled.get(0).at, 5000);
  jump.completeFlash();
  assert.equal(jump.flashDone, true, '高亮同步完成');
  assert.equal(jump.cameraDone, false);
  assert.equal(jump.done, false, '高亮完成后只等待镜头');
  await Promise.resolve();
  assert.equal(resolved, 0);
  jump.completeCamera();
  assert.equal(jump.cameraDone, true);
  assert.equal(jump.flashDone, true);
  assert.equal(jump.done, true);
  await jump.finished;
  assert.equal(resolved, 1);
  assert.deepEqual(timers.cleared, [0], '完成时清理编号为零的计时器');
  assert.equal(timers.scheduled.size, 0);
  jump.completeCamera(); jump.completeFlash(); jump.cancel();
  timers.advance(5000);
  await Promise.resolve();
  assert.equal(resolved, 1, '重复调用不会再次完成');
  assert.deepEqual(timers.cleared, [0]);
}

for (const highlighted of [false, true]) {
  const timers = manualTimers();
  const jump = createModuleJump(timers);
  if (highlighted) jump.completeFlash();
  jump.cancel();
  assert.equal(jump.done, true);
  assert.equal(jump.cameraDone, false, '取消保留镜头的真实完成状态');
  assert.equal(jump.flashDone, highlighted, '取消保留高亮的真实完成状态');
  await jump.finished;
  jump.cancel(); jump.completeCamera(); jump.completeFlash();
  assert.deepEqual(timers.cleared, [0]);
  assert.equal(timers.scheduled.size, 0);
}

for (const highlighted of [false, true]) {
  const timers = manualTimers();
  const timed = createModuleJump(timers);
  if (highlighted) timed.completeFlash();
  timers.advance(4999);
  assert.equal(timed.done, false);
  timers.advance(1);
  assert.equal(timed.done, true, '五秒兜底释放等待者');
  assert.equal(timed.cameraDone, false);
  assert.equal(timed.flashDone, highlighted);
  await timed.finished;
  assert.equal(timers.scheduled.size, 0);
  assert.deepEqual(timers.cleared, [0]);
  timed.completeCamera(); timed.completeFlash(); timed.cancel();
  assert.equal(timed.cameraDone, false);
  assert.equal(timed.flashDone, highlighted);
  assert.deepEqual(timers.cleared, [0]);
}

let synchronousClear = 0;
const immediate = createModuleJump({
  setTimeout(callback) { callback(); return 0; },
  clearTimeout(id) { assert.equal(id, 0); synchronousClear++; },
});
assert.equal(immediate.done, true);
await immediate.finished;
assert.equal(synchronousClear, 1, '同步执行的注入计时器也会清理');

const seqTimers = manualTimers();
let current = createModuleJump(seqTimers), valid = true;
let returned = false;
const waiting = waitForModuleJumps(() => current, () => valid).then(result => { returned = true; return result; });
const first = current;
current = createModuleJump(seqTimers);
first.cancel();
await Promise.resolve();
assert.equal(returned, false, '前一个跳转取消后继续等待新跳转');
current.completeFlash();
await Promise.resolve();
assert.equal(returned, false, '新跳转的高亮完成后仍等待镜头');
current.completeCamera();
assert.equal(await waiting, true);

// pointerdown 暂时保护画布，pointerup 再替换为真正的跳转。
current = createModuleJump(seqTimers);
let tappedReleased = false;
const tapping = waitForModuleJumps(() => current, () => valid).then(result => { tappedReleased = true; return result; });
const previous = current;
current = createModuleJump(seqTimers);
const press = current;
previous.cancel();
await Promise.resolve();
assert.equal(tappedReleased, false, '按下 chip 时不能释放等待中的更新');
current = createModuleJump(seqTimers);
const destination = current;
press.cancel();
await Promise.resolve();
assert.equal(tappedReleased, false, '抬起后继续等待真正的跳转');
destination.completeFlash();
await Promise.resolve();
assert.equal(tappedReleased, false, '高亮完成后仍等待镜头');
destination.completeCamera();
assert.equal(await tapping, true);
assert.equal(tappedReleased, true);

current = createModuleJump(seqTimers);
const cancelled = waitForModuleJumps(() => current, () => valid);
current.cancel();
assert.equal(await cancelled, true, '没有替代跳转时取消会释放更新');
current = createModuleJump(seqTimers);
const expired = waitForModuleJumps(() => current, () => valid);
valid = false;
current.cancel();
assert.equal(await expired, false, '请求过期时不应用更新');
assert.equal(await waitForModuleJumps(() => null, () => true), true);
assert.equal(await waitForModuleJumps(() => null, () => false), false);

console.log('test-module-jump OK：高亮同步完成、镜头等待、连续跳转、取消幂等、过期请求和五秒超时');
