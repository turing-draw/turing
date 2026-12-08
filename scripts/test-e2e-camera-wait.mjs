import assert from 'node:assert/strict';
import vm from 'node:vm';
import { cameraSettled } from './e2e/helpers.mjs';

const simulatedPage = (movingFrames, frameMs = 100) => {
  let time = 0, frame = 0;
  const context = {
    performance: { now: () => time },
    requestAnimationFrame: callback => queueMicrotask(() => { time += frameMs; frame++; callback(time); }),
    window: { __dlApi: { getAppState: () => ({ scrollX: Math.min(frame, movingFrames), scrollY: 0, zoom: { value: 1 } }) } },
  };
  return { evaluate: (fn, arg) => vm.runInNewContext(`(${fn.toString()})(${JSON.stringify(arg)})`, context), time: () => time };
};
const slow = simulatedPage(12);
await cameraSettled(slow);
assert.ok(slow.time() >= 1400, `不能在 580ms 上限假报镜头稳定：实际 ${slow.time()}ms`);
await assert.rejects(cameraSettled(simulatedPage(Infinity)), /镜头.*稳定/, '持续运动应超时报错，不能当成成功');
// 渲染帧被饿（每帧 1 秒）时，镜头动了 8 帧（8 秒）再停：没机会稳定不等于不稳定，应等到稳定而不是 5 秒报错。
const starved = simulatedPage(8, 1000);
await cameraSettled(starved);
assert.ok(starved.time() >= 8000, `饿帧时等到真的停下：${starved.time()}ms`);
await assert.rejects(cameraSettled(simulatedPage(Infinity)), /一直在动/, '正常出帧仍一直在动：按帧数判失败');
await assert.rejects(cameraSettled(simulatedPage(Infinity, 1000)), /几乎不出帧/, '一直饿帧：到总上限单独报错');
console.log('PASS e2e camera wait: slow movement settles / starved frames wait / perpetual movement fails');

// Layout/scroll waits reset on movement and finite animation, ignore infinite
// breathing, and don't succeed before the current reader point has been framed.
const { uiSettled, scrollIncrement } = await import('./e2e/helpers.mjs');
function simulatedUi({ movingUntil = 0, animationUntil = 0, framingUntil = 0, forever = false, onFrame } = {}) {
  let time = 0, frame = 0;
  const element = {
    getBoundingClientRect: () => ({ x: forever ? frame : Math.min(frame, movingUntil), y: 0, width: 400, height: 300 }),
    scrollTop: 0, scrollLeft: 0, scrollHeight: 1000, textContent: 'reader', dataset: { point: 'p1' },
    getAttribute: () => 'p1', querySelector: () => ({}),
    getAnimations: () => [{ playState: frame < animationUntil ? 'running' : 'finished', effect: { getTiming: () => ({ iterations: 1 }) } },
      { playState: 'running', effect: { getTiming: () => ({ iterations: Infinity }) } }],
  };
  const context = {
    performance: { now: () => time },
    requestAnimationFrame: callback => queueMicrotask(() => { onFrame?.(context.window.__dlUiWait); time += 50; frame++; callback(time); }),
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: { querySelectorAll: () => [element], querySelector: () => element },
    window: { get __dlDeckAim() { return { point: frame < framingUntil ? 'old' : 'p1' }; } },
  };
  return { evaluate: (fn, arg) => vm.runInNewContext(`(${fn.toString()})(${JSON.stringify(arg)})`, context), time: () => time };
}
for (const scenario of [{ movingUntil: 20 }, { animationUntil: 20 }, { framingUntil: 20 }]) {
  const page = simulatedUi(scenario); await uiSettled(page);
  assert.ok(page.time() >= 1150, JSON.stringify(scenario));
}
await assert.rejects(uiSettled(simulatedUi({ forever: true })), /UI did not settle/);
const samples = [];
const monitored = simulatedUi({ framingUntil: 10, onFrame: state => { if (state) samples.push({ ...state }); } });
await uiSettled(monitored);
assert.ok(samples.some(row => row.frames > 0 && row.aimPoint === 'old'), '外层超时可在等待结束前读取最后一帧');
assert.equal(await monitored.evaluate(() => window.__dlUiWait), undefined, '成功结束即清除本次等待的诊断');
await assert.rejects(uiSettled(simulatedUi({ forever: true, animationUntil: Infinity, framingUntil: Infinity })), error => {
  assert.match(error.message, /"frames":[1-9]\d*/);
  assert.match(error.message, /"layoutChanged":true/);
  assert.match(error.message, /"cameraChanged":false/);
  assert.match(error.message, /"animations":\["finite"\]/);
  assert.match(error.message, /"aimPoint":"old"/);
  assert.match(error.message, /"cardPoint":"p1"/);
  return true;
});
for (const touch of [true, false]) {
  const element = { scrollTop: 0, scrollHeight: 100, clientHeight: 50, scrollBy({ top }) { this.scrollTop += top; } };
  const page = {
    locator: () => ({ evaluate: (fn, arg) => fn(element, arg) }),
    mouse: { wheel: async (_x, dy) => { element.scrollTop += dy; } },
    waitForFunction: async (fn, arg) => assert.ok(vm.runInNewContext(`(${fn})(${JSON.stringify(arg)})`, { document: { querySelector: () => element } })),
  };
  assert.equal(await scrollIncrement(page, { touch }), false);
  assert.equal(element.scrollTop, 24);
}
console.log('PASS UI wait: layout / finite animations / current-point framing / timeout / scroll delivery');
