import assert from 'node:assert/strict';
import {
  edgePath, pathLength, pointAt, sceneToScreen, pathIntersectsViewport,
  motionStyleForEdge, MOTION_STYLES, createMotionLayer,
} from '../src/lib/flowMotion.ts';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≈ ${expected}`);
const nearPoint = (actual, expected) => actual.forEach((value, i) => near(value, expected[i]));
const elbow = edgePath({ x: 10, y: 20, elbowed: true, points: [[0, 0], [30, 0], [30, 40]] });
assert.deepEqual(elbow, [[10, 20], [40, 20], [40, 60]]);
assert.equal(pathLength(elbow), 70);
nearPoint(pointAt(elbow, 0.5), [40, 25]);
nearPoint(pointAt(elbow, 0.25, true), [40, 42.5]);
assert.deepEqual(pointAt(elbow, -2), elbow[0]);
assert.deepEqual(pointAt(elbow, 2), elbow.at(-1));
assert.deepEqual(pointAt(elbow, 0, true), elbow.at(-1));
assert.deepEqual(pointAt(elbow, 1, true), elbow[0]);
assert.deepEqual(pointAt([[1, 2], [1, 2]], 0.5), [1, 2]);
assert.deepEqual(pointAt([[0, 0], [0, 0], [10, 0]], 0.5), [5, 0]);
assert.deepEqual(pointAt([], 0.5), [0, 0]);
assert.equal(pathLength([]), 0);
assert.deepEqual(edgePath({ x: 0, y: 0 }), []);
const state = { scrollX: -10, scrollY: 5, zoom: { value: 2 }, width: 200, height: 100, offsetLeft: 40, offsetTop: 60 };
assert.deepEqual(sceneToScreen([15, 10], state), [50, 90]);
assert.equal(pathIntersectsViewport([[10, -5], [110, 45]], state), true);
assert.equal(pathIntersectsViewport([[-90, 20], [200, 20]], state), true, '两端在视口外，但路径包围盒穿过视口');
assert.equal(pathIntersectsViewport([[-1, 0], [9, 10]], state), false);
assert.equal(pathIntersectsViewport([[10, 46], [110, 60]], state), false);
assert.equal(pathIntersectsViewport([[10, 45], [110, 45]], state), true, '视口边界计入');
assert.equal(pathIntersectsViewport([], state), false);
assert.equal(pathIntersectsViewport(elbow, { ...state, width: 0 }), false);
assert.equal(motionStyleForEdge('#e03131', 'dashed'), 'process');
assert.equal(motionStyleForEdge('red', 'dotted'), 'process');
assert.equal(motionStyleForEdge('#f00', 'solid'), 'default');
assert.equal(motionStyleForEdge('#495057'), 'thread');
assert.equal(motionStyleForEdge('#64748b'), 'thread');
assert.equal(motionStyleForEdge('rgb(224, 49, 49)', 'dashed'), 'process');
assert.equal(motionStyleForEdge('#1971c2'), 'default');
assert.ok(MOTION_STYLES.process.radius > MOTION_STYLES.thread.radius);
assert.ok(MOTION_STYLES.process.tail > MOTION_STYLES.thread.tail);

function harness() {
  let time = 0, nextId = 1, maxRafs = 0, removed = false, resizeCallback, disconnected = false, boundsReads = 0;
  const rafs = new Map(), timers = new Map(), listeners = new Map();
  const arcs = [], transforms = [], labels = [], dashes = [], strokes = [];
  const ctx = {
    save() {}, restore() {}, clearRect() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {},
    stroke() { strokes.push(this.strokeStyle); }, fill() {}, fillRect() {},
    setLineDash(value) { dashes.push([...value]); }, fillText(...args) { labels.push(args); },
    arc(...args) { arcs.push(args); }, setTransform(...args) { transforms.push(args); },
  };
  const view = {
    devicePixelRatio: 2, performance: { now: () => time }, reduced: false,
    matchMedia() { return { matches: view.reduced }; },
    requestAnimationFrame(fn) { const id = nextId++; rafs.set(id, fn); maxRafs = Math.max(maxRafs, rafs.size); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { fn, at: time + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(event, fn) { listeners.set(event, fn); },
    removeEventListener(event, fn) { if (listeners.get(event) === fn) listeners.delete(event); },
  };
  const canvas = { style: {}, width: 300, height: 150, setAttribute() {}, getContext() { return ctx; }, remove() { removed = true; } };
  let bounds = { left: 10, top: 20, width: 400, height: 300 };
  const container = {
    ownerDocument: { defaultView: view, createElement(tag) { assert.equal(tag, 'canvas'); return canvas; } },
    appendChild(child) { assert.equal(child, canvas); }, getBoundingClientRect() { boundsReads++; return bounds; },
  };
  const previous = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(fn) { resizeCallback = fn; }
    observe(el) { assert.equal(el, container); }
    disconnect() { disconnected = true; }
  };
  const appState = { scrollX: 0, scrollY: 0, zoom: { value: 1 }, width: 400, height: 300, offsetLeft: 10, offsetTop: 20 };
  let reads = 0;
  const layer = createMotionLayer(container, () => { reads++; return appState; });
  if (previous === undefined) delete globalThis.ResizeObserver; else globalThis.ResizeObserver = previous;
  function advance(to) {
    assert.ok(to >= time);
    while (true) {
      const pending = [...timers].filter(([, timer]) => timer.at <= to).sort((a, b) => a[1].at - b[1].at)[0];
      if (!pending) break;
      const [id, timer] = pending; time = timer.at; timers.delete(id); timer.fn();
    }
    time = to;
  }
  function frame(to) {
    advance(to);
    const callbacks = [...rafs.values()]; rafs.clear();
    callbacks.forEach(fn => fn(to));
  }
  return {
    layer, view, canvas, arcs, transforms, labels, dashes, strokes, appState, advance, frame, rafs, timers, listeners,
    resize(rect) { bounds = { ...bounds, ...rect }; resizeCallback(); },
    get reads() { return reads; }, get boundsReads() { return boundsReads; }, get maxRafs() { return maxRafs; }, get removed() { return removed; }, get disconnected() { return disconnected; },
    debug: () => view.__dlMotion,
  };
}
const track = { path: [[0, 0], [100, 0]], color: '#1971c2', duration: 0.6 };

{
  const h = harness(); let done = 0;
  assert.equal(h.rafs.size, 0, '创建时空闲，不申请 rAF');
  assert.equal(h.timers.size, 0);
  h.layer.refresh(); assert.equal(h.reads, 0, '空闲时通知相机变动也不读状态或调度');
  assert.equal(h.canvas.style.pointerEvents, 'none');
  assert.equal(h.canvas.width, 1, '空闲时画布缩到 1×1'); assert.equal(h.canvas.style.display, 'none', '空闲时不显示叠加层');
  assert.equal(h.listeners.size, 0, '空闲时不挂 resize/scroll 监听');
  h.layer.play([track], { onDone() { done++; } });
  assert.equal(h.canvas.width, 800); assert.equal(h.canvas.height, 600); assert.equal(h.canvas.style.display, '');
  assert.equal(h.debug().active(), 1); assert.equal(h.rafs.size, 1);
  assert.deepEqual(h.debug().lastFrame().dots, [{ x: 10, y: 20 }]);
  h.frame(300);
  assert.deepEqual(h.debug().lastFrame(), { t: 300, dots: [{ x: 60, y: 20 }] });
  assert.deepEqual(h.arcs.at(-1).slice(0, 2), [50, 0], 'canvas 使用容器内坐标，debug 使用屏幕坐标');
  Object.assign(h.appState, { scrollX: 5, scrollY: 10, zoom: { value: 2 }, offsetLeft: 30, offsetTop: 40 });
  h.frame(450);
  assert.deepEqual(h.debug().lastFrame().dots, [{ x: 190, y: 60 }], '每帧读取新的拖动和缩放状态');
  assert.equal(h.reads, 3);
  assert.equal(h.boundsReads, 2, '运动帧不触发布局读取（创建和开播各读一次）');
  h.view.devicePixelRatio = 3;
  h.resize({ width: 500, height: 200 });
  assert.equal(h.canvas.width, 1500); assert.equal(h.canvas.height, 600);
  assert.equal(h.boundsReads, 3, '容器 resize 才重新读取布局');
  assert.equal(h.rafs.size, 1, 'resize 不额外启动 rAF');
  h.view.devicePixelRatio = 1.5;
  h.frame(500);
  assert.equal(h.canvas.width, 750); assert.equal(h.canvas.height, 300);
  assert.equal(h.boundsReads, 3, 'DPR 变动用已缓存的容器尺寸，不读取布局');
  h.frame(600);
  assert.equal(done, 1); assert.equal(h.debug().active(), 0);
  assert.deepEqual(h.debug().lastFrame().dots, []);
  assert.equal(h.rafs.size, 0); assert.equal(h.timers.size, 0);
  assert.equal(h.listeners.size, 0, '播完卸下监听'); assert.equal(h.canvas.width, 1, '播完释放画布'); assert.equal(h.canvas.style.display, 'none');
  h.frame(1200); assert.equal(done, 1);
  assert.equal(h.maxRafs, 1);
  h.layer.destroy();
  assert.equal(h.removed, true); assert.equal(h.disconnected, true);
  assert.equal(h.listeners.size, 0); assert.equal(h.debug(), undefined);
}
{
  const h = harness(); let done = 0;
  h.layer.play([track, { ...track, delay: 0.7, reverse: true }], { onDone() { done++; } });
  assert.equal(h.debug().active(), 2);
  h.frame(300); near(h.debug().lastFrame().dots[0].x, 60);
  h.frame(600);
  assert.equal(h.rafs.size, 0, '两段之间没有活动轨道，不申请 rAF');
  assert.equal(h.timers.size, 1); assert.equal(done, 0);
  assert.deepEqual(h.debug().lastFrame().dots, []);
  h.advance(700);
  assert.equal(h.debug().active(), 1);
  assert.deepEqual(h.debug().lastFrame().dots, [{ x: 110, y: 20 }]);
  assert.equal(h.rafs.size, 1);
  h.frame(1000); near(h.debug().lastFrame().dots[0].x, 60);
  h.frame(1300); assert.equal(done, 1); assert.equal(h.rafs.size, 0);
  assert.equal(h.maxRafs, 1); h.layer.destroy();
}
{
  const h = harness(); let done = 0;
  h.layer.play([{ ...track, delay: 0.3 }, { ...track, delay: 0.3, reverse: true }], { onDone() { done++; } });
  assert.equal(h.rafs.size, 0, '所有轨道尚未开始时用定时器等待');
  h.advance(300); assert.equal(h.debug().lastFrame().dots.length, 2);
  h.frame(450);
  near(h.debug().lastFrame().dots[0].x, 35); near(h.debug().lastFrame().dots[1].x, 85);
  h.frame(900); assert.equal(done, 1); assert.equal(h.rafs.size, 0);
  h.layer.destroy();
}
{
  const h = harness(); let done = 0;
  h.layer.play([track, { ...track, delay: 0.7 }], { speed: 2, onDone() { done++; } });
  h.frame(150); near(h.debug().lastFrame().dots[0].x, 60);
  h.frame(300); assert.equal(h.rafs.size, 0);
  h.advance(350); assert.equal(h.debug().lastFrame().dots.length, 1);
  h.frame(650); assert.equal(done, 1); assert.equal(h.rafs.size, 0);
  h.layer.destroy();
}
{
  const h = harness(); let done = 0;
  h.layer.play([{ ...track, path: [[1000, 1000], [1100, 1000]] }], { onDone() { done++; } });
  assert.equal(h.arcs.length, 0, '视口外路径不绘制');
  h.appState.scrollX = h.appState.scrollY = -1000;
  h.frame(300); assert.deepEqual(h.debug().lastFrame().dots, [{ x: 60, y: 20 }]);
  h.frame(600); assert.equal(done, 1); h.layer.destroy();
}
{
  const h = harness(); let done = 0;
  h.view.reduced = true;
  h.layer.play([track, { ...track, delay: 9, reverse: true }], { onDone() { done++; } });
  assert.equal(done, 1, 'reduced-motion 同步完成，不等待静态展示定时器');
  assert.equal(h.debug().active(), 0); assert.equal(h.rafs.size, 0);
  assert.equal(h.debug().lastFrame().dots.length, 2);
  near(h.debug().lastFrame().dots[0].x, 98); near(h.debug().lastFrame().dots[1].x, 22);
  h.advance(1199); assert.equal(h.debug().lastFrame().dots.length, 2);
  h.advance(1200); assert.deepEqual(h.debug().lastFrame().dots, []);
  assert.equal(done, 1); assert.equal(h.timers.size, 0); assert.equal(h.rafs.size, 0);
  h.layer.play([track], { reducedMotion: false });
  assert.equal(h.rafs.size, 0, '调用方不能覆盖 OS 的 reduced-motion 偏好');
  h.appState.scrollX = 30;
  h.layer.refresh();
  near(h.debug().lastFrame().dots[0].x, 128);
  assert.equal(h.rafs.size, 0, '静态标记通过相机变动通知重投影，不申请 rAF');
  assert.equal(h.boundsReads, 3, '相机变动只读 appState，不读布局（创建+两次开播各读一次）');
  h.listeners.get('scroll')();
  assert.equal(h.boundsReads, 4, '祖先滚动更新容器位置缓存');
  assert.equal(h.rafs.size, 0);
  h.layer.stop(); assert.equal(h.timers.size, 0);
  h.layer.play([track]); assert.equal(h.timers.size, 1);
  h.layer.stop(); assert.equal(h.timers.size, 0); assert.deepEqual(h.debug().lastFrame().dots, []);
  h.layer.destroy();
}
{
  const h = harness(); let done = 0;
  for (const tracks of [[], [{ ...track, path: [] }], [{ ...track, path: [[1, 1], [1, 1]] }], [{ ...track, duration: 0 }]]) {
    h.layer.play(tracks, { onDone() { done++; } });
    assert.equal(h.rafs.size, 0); assert.equal(h.timers.size, 0); assert.equal(h.debug().active(), 0);
  }
  assert.equal(done, 4);
  let cancelledDone = 0;
  const old = h.layer.play([track], { onDone() { cancelledDone++; } });
  const current = h.layer.play([track]);
  old.stop(); assert.equal(h.rafs.size, 1, '旧 handle 不能停止新播放');
  h.frame(100); current.stop(); current.stop();
  assert.equal(h.rafs.size, 0); assert.equal(h.debug().active(), 0); assert.equal(cancelledDone, 0);
  h.layer.play([track], { onDone() { h.layer.play([track]); } });
  h.frame(700);
  assert.equal(h.rafs.size, 1, 'onDone 重入播放仍只有一个 rAF');
  assert.equal(h.debug().active(), 1);
  h.layer.destroy(); h.layer.destroy();
  h.layer.play([track]); assert.equal(h.rafs.size, 0); assert.equal(h.timers.size, 0);
}
{
  const h = harness();
  h.layer.play([track], { reducedMotion: true, onDone() { h.layer.play([track]); } });
  assert.equal(h.rafs.size, 1); assert.equal(h.timers.size, 0, 'reduced-motion 回调重入时旧清屏定时器已取消');
  h.frame(600); assert.equal(h.rafs.size, 0);
  h.layer.destroy();
}
{
  const h = harness(); let done = 0;
  const labelled = { ...track, style: 'process', direction: 'outbound', label: '1.1 去程',
    marker: { x: 20, y: 20, width: 80, height: 24 } };
  h.layer.play([labelled], { retain: true, onDone() { done++; } });
  assert.deepEqual(h.layer.snapshot(), [], '未完成的动画不作为已保留轨迹导出');
  h.frame(600);
  assert.equal(done, 1); assert.equal(h.debug().active(), 0); assert.equal(h.debug().retained(), 1);
  assert.equal(h.rafs.size, 0); assert.equal(h.timers.size, 0, '保留轨迹不持续申请帧或定时器');
  assert.equal(h.canvas.style.display, '');
  assert.ok(h.labels.some(args => args[0] === '1.1 去程'), '结束后仍绘制步骤编号');
  const snapshot = h.layer.snapshot();
  assert.equal(snapshot[0].label, '1.1 去程');
  assert.deepEqual(snapshot[0].marker, labelled.marker);
  snapshot[0].path[0][0] = 999; snapshot[0].marker.x = 999;
  assert.equal(h.layer.snapshot()[0].path[0][0], 0, '导出副本不能修改正在显示的轨迹');
  assert.equal(h.layer.snapshot()[0].marker.x, 20);
  assert.ok(h.strokes.includes('#e03131') && h.dashes.some(value => value.join(',') === '7,5'), '跨进程路径继续使用红色虚线');
  const x = h.labels.at(-1)[1];
  h.appState.scrollX += 20; h.layer.refresh();
  assert.equal(h.labels.at(-1)[1], x + 20, '静态轨迹跟随镜头投影');
  assert.equal(h.rafs.size, 0);
  h.layer.stop(); assert.equal(h.debug().retained(), 0); assert.equal(h.canvas.style.display, 'none');
  assert.deepEqual(h.layer.snapshot(), [], '清理后不能导出旧轨迹');
  h.view.reduced = true;
  h.layer.play([labelled], { retain: true });
  assert.equal(h.debug().retained(), 1); assert.equal(h.rafs.size, 0); assert.equal(h.timers.size, 0);
  h.layer.destroy();
}
console.log('test-flow-motion OK：弧长/reverse、投影裁剪、串并行/2x、单 rAF、reduced-motion、停止/重入/销毁');
