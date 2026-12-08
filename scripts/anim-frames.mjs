import { openCourseToc } from './e2e/helpers.mjs';
// 动画验收：4x CPU + iPad 1180×820 DPR2 触屏。
// ① 切步/切图/链接：点击后 1.2s 内逐帧记录帧间隔和镜头（scroll/zoom），算动画帧数、p95/最大帧、长任务；
// ② 实时更新新增一个节点：记录新节点 opacity 逐帧变化；
// ③ FRAMES=1 时另截切步过程的若干帧（缩小图），证明动画存在。
// ④ 演示按钮已删除；讲解动作运动另由 test-teaching-actions-browser.mjs 验证，不用相机帧冒充运动帧。
// 用法：OUT=../review/anim DIST=dist LABEL=x [CPU=4] [FRAMES=1] [REDUCED=1] node scripts/anim-frames.mjs
// 目标为本地 DIST 预览；若设 URL 则不得默默指向生产。
import { chromium } from 'playwright';
import { createServer, request as httpRequest } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { startPreview } from './lib/preview.mjs';
import { cameraSettled } from './e2e/helpers.mjs';
if (!process.env.OUT) throw new Error('必须设置 OUT（动画验收证据目录）');
if (process.env.URL && /^https:\/\/turing\.your-subdomain\.workers\.dev\/?$/i.test(process.env.URL) && process.env.ALLOW_PRODUCTION_SHOTS !== '1') {
  throw new Error('anim-frames 默认禁止生产 URL；本地请用 DIST 预览，或设 ALLOW_PRODUCTION_SHOTS=1');
}
const DIST = process.env.DIST || 'dist', LABEL = process.env.LABEL || 'run', RATE = +(process.env.CPU || 4);
const OUT = process.env.OUT; mkdirSync(OUT, { recursive: true });
const fx = JSON.parse(readFileSync(process.env.FIXTURE || '/tmp/perf-session.json', 'utf8'));
fx.test = true; // Mocked responses only; never publish a test session.
const fx2 = structuredClone(fx); fx2.updatedAt = '2099-01-01T00:00:00.000Z';
fx2.lesson.nodes.push({ id: 'zz_new', label: '新加节点（渐入测试）', shape: 'rectangle', color: 'green', diagram: 'module', step: 1 });
fx2.lesson.edges.push({ id: 'zz_new_e', from: 'station_001', to: 'zz_new', label: '新加连线', diagram: 'module', step: 1 });
delete fx2.layouts;
const srv = await startPreview(DIST);
let cur = fx, snapshotReads = 0;
const subscribers = new Set();
// A loopback-only transport preserves the real local EventSource contract.
// Static assets proxy to this worktree's exact DIST, snapshots stay in memory.
const server = createServer((request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (pathname === '/api/events') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    response.write(': connected\n\n'); subscribers.add(response);
    response.on('close', () => subscribers.delete(response)); return;
  }
  if (pathname.startsWith('/api/')) {
    if (pathname === '/api/session/current') snapshotReads++;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(pathname === '/api/session/current' ? cur : [])); return;
  }
  const proxy = httpRequest(new URL(request.url, srv.base), { method: request.method, headers: request.headers }, upstream => {
    response.writeHead(upstream.statusCode, upstream.headers); upstream.pipe(response);
  });
  proxy.on('error', error => { response.writeHead(502); response.end(error.message); });
  request.pipe(proxy);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
let b;
const res = { metadata: { cpu: RATE, reduced: !!process.env.REDUCED, viewport: { width:1180, height:820 }, fixture:process.env.FIXTURE || '/tmp/perf-session.json', dist:DIST, transport:'native-local-sse' } };
try {
b = await chromium.launch();
const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: process.env.REDUCED ? 'reduce' : 'no-preference' });
const p = await ctx.newPage();
await p.addInitScript(() => { window.__long = []; new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true }); });
await p.goto(base, { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && document.querySelectorAll('.dl-pr-dot').length > 0 && document.querySelector('canvas'), null, { timeout: 120000 });
await p.evaluate(() => document.fonts.ready);
await cameraSettled(p);
const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
// 逐帧采样：帧间隔 + 镜头 + 指定元素 opacity；可选截小图
await p.evaluate(() => {
  window.__rec = (ms, watch, shots) => new Promise(r => { const out = [], t0 = performance.now(); let last = t0;
    const f = now => { const st = window.__dlApi.getAppState(); const el = watch ? window.__dlApi.getSceneElements().find(e => e.id === watch) : null;
      const motion = window.__dlMotion?.lastFrame();
      const row = { t: Math.round(now - t0), dt: Math.round(now - last), sx: Math.round(st.scrollX), sy: Math.round(st.scrollY), z: Math.round(st.zoom.value * 1000) / 1000, op: el ? el.opacity : undefined,
        motion: motion ? { t: motion.t, dots: motion.dots.map(dot => ({ x: dot.x, y: dot.y })) } : null, motionActive: window.__dlMotion?.active() ?? 0 };
      if (shots) { const c = document.querySelector('canvas.excalidraw__canvas.static') || document.querySelector('canvas'); const o = document.createElement('canvas'); o.width = 472; o.height = 328; o.getContext('2d').drawImage(c, 0, 0, o.width, o.height); row.img = o.toDataURL('image/jpeg', 0.7); }
      out.push(row); last = now; if (now - t0 < ms) requestAnimationFrame(f); else r(out); };
    f(t0); });
});
const shots = !!process.env.FRAMES, SHOT = process.env.SHOT || 'point';
const summarize = rows => { const dts = rows.slice(1).map(r => r.dt).sort((a, b) => a - b);
  const cams = new Set(rows.map(r => `${r.sx},${r.sy},${r.z}`)).size;
  const moving = rows.filter((r, i) => i && (r.sx !== rows[i - 1].sx || r.sy !== rows[i - 1].sy || r.z !== rows[i - 1].z));
  return { frames: rows.length, cameraStates: cams, cameraMoveFrames: moving.length, cameraLastMoveMs: moving.at(-1)?.t ?? 0,
    p50: dts[dts.length >> 1] ?? 0, p95: dts[Math.floor(dts.length * 0.95)] ?? 0, max: dts.at(-1) ?? 0 }; };
const ensureToc = () => openCourseToc(p);
const act = async (name, loc) => {
  // Reveal the popup directory before resolving its row or subpoint.
  if (name !== 'toFlow' && name !== 'toModule') await ensureToc();
  assert.equal(await loc.count(), 1, `${name}: expected one real UI target`);
  await loc.scrollIntoViewIfNeeded();
  const bb = await loc.boundingBox(); assert.ok(bb, `${name}: target must be visible`);
  const m0 = await p.evaluate(() => { window.__long.length = 0; return performance.now(); });
  const rec = p.evaluate(([s]) => window.__rec(1200, null, s), [shots && name === SHOT]);
  await p.touchscreen.tap(bb.x + bb.width / 2, bb.y + bb.height / 2);
  const rows = await rec; await cameraSettled(p);
  const long = await p.evaluate(m => window.__long.filter(x => x[0] >= m).map(x => Math.round(x[1])), m0);
  res[name] = { ...summarize(rows), longCount: long.length, longTotal: long.reduce((a, x) => a + x, 0), longMax: Math.max(0, ...long) };
  if (shots && name === SHOT) rows.forEach((r, i) => r.img && writeFileSync(`${OUT}/${LABEL}-${SHOT}-${String(i).padStart(2, '0')}-t${r.t}.jpg`, Buffer.from(r.img.split(',')[1], 'base64')));

};
await act('step', p.locator('.dl-toc-row:not(.dl-toc-sub)').nth(2));
await act('step2', p.locator('.dl-toc-row:not(.dl-toc-sub)').nth(3));
await act('point', p.locator('.dl-toc-sub').nth(4));
await act('toFlow', p.locator('.dl-diagram-tab').nth(1));
await act('flowStep', p.locator('.dl-toc-row:not(.dl-toc-sub)').nth(5));
await act('toModule', p.locator('.dl-diagram-tab').nth(0));
// 连续快速切步：三次点击间隔 120ms，看最终镜头是否落到最后一步、帧是否堆积
{ const rows = p.evaluate(() => window.__rec(1800)); const m0 = await p.evaluate(() => { window.__long.length = 0; return performance.now(); });
  for (const i of [1, 2, 3]) { await ensureToc(); const loc = p.locator('.dl-toc-row:not(.dl-toc-sub)').nth(i); await loc.scrollIntoViewIfNeeded(); const bb = await loc.boundingBox(); await p.touchscreen.tap(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.waitForTimeout(120); }
  const r = await rows; const long = await p.evaluate(m => window.__long.filter(x => x[0] >= m).map(x => Math.round(x[1])), m0);
  res.rapid = { ...summarize(r), longTotal: long.reduce((a, x) => a + x, 0), longMax: Math.max(0, ...long) }; }
await cameraSettled(p);
res.rapid.finalTag = await p.locator('.dl-pr-card').getAttribute('data-tag');
assert.equal(res.rapid.finalTag, String(fx.lesson.steps[3].id), '连续切步必须停在最后一次选择');
assert.equal(await p.locator('button.dl-demo').count(), 0, '独立演示按钮已删除；动作运动由 teaching-actions-browser 验证');
// 后续渐入验收仍回到原脚本的模块图。
const moduleTab = p.locator('.dl-diagram-tab[data-diagram="module"]');
if (await moduleTab.count() && await moduleTab.getAttribute('aria-selected') !== 'true') await moduleTab.tap();
await cameraSettled(p);
// 实时更新：回到模块图后发布内存快照修订，经真实本地SSE通知触发读取。
{
  // Observe until opacity reaches its actual dimmed/full target and is stable.
  // Scene onChange records the zero endpoint even if CPU throttling coalesces
  // the first visible rAF. Frame samples independently show intermediate motion.
  const rec = p.evaluate(() => new Promise((resolve, reject) => {
    const api = window.__dlApi, rows = [], events = [], start = performance.now();
    const initial = api.getAppState(), beforeCamera = { sx:initial.scrollX, sy:initial.scrollY, z:initial.zoom.value };
    let lastOpacity, changedAt = start;
    const target = () => { const dim = window.__dlDim?.(); return dim?.on && dim.keep && !dim.keep.includes('zz_new') ? dim.target : 100; };
    const inspect = (elements, state, source) => {
      const node = elements.find(element => element.id === 'zz_new');
      if (!node) return;
      if (node.opacity !== lastOpacity) { lastOpacity = node.opacity; changedAt = performance.now(); }
      const row = { t: Math.round(performance.now() - start), op: node.opacity,
        sx: state.scrollX, sy: state.scrollY, z: state.zoom.value };
      if (source === 'change') { if (events.at(-1)?.op !== row.op) events.push(row); }
      else rows.push(row);
    };
    const unsubscribe = api.onChange((elements, state) => inspect(elements, state, 'change'));
    const frame = () => {
      inspect(api.getSceneElements(), api.getAppState(), 'frame');
      if (lastOpacity === target() && performance.now() - changedAt >= 200) {
        unsubscribe(); resolve({ rows, events, expectedFinal: target(), beforeCamera }); return;
      }
      if (performance.now() - start > 30000) { unsubscribe(); reject(new Error('new node did not reach final opacity within30s')); return; }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }));
  const readsBefore = snapshotReads;
  assert.ok(subscribers.size > 0, 'local EventSource must be connected before publishing');
  cur = fx2;
  for (const subscriber of subscribers) subscriber.write('event: lesson-updated\ndata: {}\n\n');
  const { rows, events, expectedFinal, beforeCamera } = await rec;
  res.appear = { firstSeenMs: rows[0]?.t ?? null, opacity: rows.map(row => row.op), t: rows.map(row => row.t), events, expectedFinal, beforeCamera, snapshotReads: snapshotReads - readsBefore,
    cameraStates: new Set([beforeCamera, ...rows, ...events].map(row => `${row.sx},${row.sy},${row.z}`)).size };
}

} finally {
  await b?.close();
  for (const subscriber of subscribers) subscriber.end();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  srv.stop();
  writeFileSync(`${OUT}/anim-${LABEL}.json`, JSON.stringify(res, null, 1));
}
console.log(JSON.stringify(res));

const cameraActions = ['step', 'step2', 'point', 'toFlow', 'flowStep', 'toModule'];
const moved = cameraActions.filter(name => res[name]?.cameraStates > 1);
assert.ok(moved.length > 0, '必须触发至少一个实际镜头移动动作');
if (!process.env.REDUCED) for (const name of moved) assert.ok(res[name].cameraMoveFrames > 1, `${name}: 相机不能直接跳到终点`);
const opacity = [...(res.appear?.events ?? []).map(row => row.op), ...(res.appear?.opacity ?? [])];
assert.equal(res.appear?.opacity.at(-1), res.appear?.expectedFinal, '渐入必须到达最终透明度');
if (!process.env.REDUCED) {
  assert.ok(opacity.includes(0), '渐入必须从0开始');
  assert.ok(res.appear.opacity.some(op => op > 0 && op < res.appear.expectedFinal), '渐入必须有可见中间帧');
}
assert.equal(res.appear?.cameraStates, 1, '实时新增节点不能抢走镜头');
assert.ok(res.appear.snapshotReads >= 1, 'SSE修订必须触发真实快照读取');
