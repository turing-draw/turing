// 缩放清晰时间线：手势最后一次缩放后，逐帧（rAF）截静态画布中心 600×400 区域，和同一视口强制清晰重绘的参照比，
// 得到「缩放后多久变清晰」。同时记录手势期间帧间隔（不截图）。
// 用法：DIST=dist LABEL=x DPR=2,3 [CPU=4] [DIRECT=0 切回 Excalidraw 位图缓存做对比] node scripts/zoom-sharp.mjs；之后 python3 scripts/blur-timeline.py ../review/zoom-sharp
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { freePort, spawnPreview } from './lib/preview.mjs';
const DIST = process.env.DIST || 'dist', LABEL = process.env.LABEL || 'run', PORT = await freePort(), RATE = +(process.env.CPU || 4);
const OUT = process.env.OUT || '../review/zoom-sharp'; mkdirSync(OUT, { recursive: true });
const fixture = readFileSync(process.env.FIXTURE || '/tmp/perf-session.json', 'utf8'); const fx = JSON.parse(fixture);
const srv = spawnPreview(DIST, PORT);
await new Promise(r => setTimeout(r, 2500));
{ const served = await (await fetch(`http://127.0.0.1:${PORT}/`)).text(); const want = readFileSync(`${DIST}/index.html`, 'utf8'); if (served !== want) { srv.kill(); throw new Error(`端口 ${PORT} 上不是 ${DIST} 的预览（可能有残留进程）`); } }
const b = await chromium.launch(); const res = {};
for (const dpr of (process.env.DPR || '2,3').split(',').map(Number)) {
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, deviceScaleFactor: dpr, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  if (process.env.DIRECT === '0') await p.addInitScript(() => Object.defineProperty(globalThis, '__dlDirectDraw', { get: () => () => false, set() {} }));
  await p.route('**/api/**', route => { const u = new URL(route.request().url());
    if (u.pathname === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fx.sessionId, updatedAt: fx.updatedAt } });
    if (u.pathname === '/api/session/current') return route.fulfill({ body: fixture, contentType: 'application/json' });
    return route.fulfill({ json: { ok: true } }); });
  const cdp = await ctx.newCDPSession(p);
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => window.__dlDiag && window.__dlApi && document.querySelector('canvas'), null, { timeout: 120000 });
  await p.waitForTimeout(4000);
  await p.evaluate(() => {
    const crop = () => { const c = document.querySelector('canvas.excalidraw__canvas.static') || document.querySelector('canvas');
      const o = document.createElement('canvas'); o.width = 600; o.height = 400;
      o.getContext('2d').drawImage(c, c.width / 2 - 300, c.height / 2 - 200, 600, 400, 0, 0, 600, 400); return o.toDataURL('image/png'); };
    window.__crop = crop;
    // 逐帧采样，t 从调用时算；同时记 zoom 和是否忽略缩放缓存
    window.__burst = (n, t0 = performance.now()) => new Promise(r => { const out = []; const f = () => { const st = window.__dlApi.getAppState(); out.push({ t: Math.round(performance.now() - t0), z: st.zoom.value, ignore: st.shouldCacheIgnoreZoom, img: crop() }); if (out.length < n && performance.now() - t0 < 1500) requestAnimationFrame(f); else r(out); }; requestAnimationFrame(f); });
    const F = window.__frames = []; let last = performance.now(); const loop = t => { F.push(t - last); last = t; requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  const r = res[`dpr${dpr}`] = {};
  const save = async (name, burst) => {
    burst.forEach((s, i) => writeFileSync(`${OUT}/${LABEL}-dpr${dpr}-${name}-${String(i).padStart(2, '0')}-t${s.t}.png`, Buffer.from(s.img.split(',')[1], 'base64')));
    // 参照：同一 zoom/scroll，强制按当前 zoom 重绘
    const ref = await p.evaluate(async () => { const st = window.__dlApi.getAppState(); window.__dlApi.updateScene({ appState: { shouldCacheIgnoreZoom: false, zoom: { value: st.zoom.value + 1e-6 } } });
      await new Promise(r => setTimeout(r, 900)); return window.__crop(); });
    writeFileSync(`${OUT}/${LABEL}-dpr${dpr}-${name}-ref.png`, Buffer.from(ref.split(',')[1], 'base64'));
    return burst.map(s => ({ t: s.t, z: Math.round(s.z * 1000) / 1000, ignore: s.ignore }));
  };
  // 双指张开 60→360px，30 步
  const cx = 420, cy = 420, pts = d => [{ x: cx - d / 2, y: cy, id: 1 }, { x: cx + d / 2, y: cy, id: 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(60) });
  await p.evaluate(() => { window.__frames.length = 0; });
  for (let i = 1; i <= 30; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(60 + i * 10) }); await p.waitForTimeout(16); }
  r.pinchFrames = await p.evaluate(() => { const s = window.__frames.slice().sort((a, b) => a - b); return { n: s.length, p50: Math.round(s[s.length >> 1]), p95: Math.round(s[Math.floor(s.length * 0.95)]), max: Math.round(s.at(-1)) }; });
  r.pinch = await save('pinch', await p.evaluate(() => window.__burst(14)));  // 手指仍按住
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(1200);
  // ctrl+滚轮（触控板捏合）6 次
  await p.evaluate(() => { window.__frames.length = 0; });
  for (let i = 0; i < 6; i++) await p.evaluate(([x, y]) => document.querySelector('canvas.interactive, canvas:last-of-type')?.dispatchEvent(new WheelEvent('wheel', { deltaY: -30, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true })), [cx, cy]);
  r.wheel = await save('wheel', await p.evaluate(() => window.__burst(14)));
  await ctx.close();
}
await b.close(); srv.kill();
writeFileSync(`${OUT}/${LABEL}.json`, JSON.stringify(res, null, 1)); console.log(JSON.stringify(res));
