import { openCourseToc, waitNarration } from './e2e/helpers.mjs';
// 低端设备性能测量：Chromium CPU 4x 降速 + 触屏 iPad 视口；/api 用固定课程代答，前后构建同口径对比。
// 用法：DIST=dist LABEL=before node scripts/perf-cloud.mjs   （FIXTURE=课程 JSON，默认 /tmp/perf-session.json）
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { validateLesson } from '../src/lib/lesson.mjs';
import { precomputeLayouts } from '../server/layout-precompute.mjs';
import { freePort, spawnPreview } from './lib/preview.mjs';
const DIST = process.env.DIST || 'dist', LABEL = process.env.LABEL || 'run', PORT = await freePort();
const OUT = process.env.OUT || '../review/perf', RATE = +(process.env.CPU || 4), RUNS = +(process.env.RUNS || 3);
const fx = JSON.parse(readFileSync(process.env.FIXTURE || '/tmp/perf-session.json', 'utf8'));
// The real cloud payload already contains these; enrich older benchmark fixtures
// before serving them so the measurement exercises the deployed path.
if (!fx.layouts && fx.lesson) fx.layouts = await precomputeLayouts(validateLesson(fx.lesson));
const fixture = JSON.stringify(fx);
mkdirSync(OUT, { recursive: true });
const jsAll = readdirSync(`${DIST}/assets`).filter(f => f.endsWith('.js'));
const sizeOf = f => { const b = readFileSync(`${DIST}/assets/${f}`); return { raw: b.length, gz: gzipSync(b).length }; };
const srv = spawnPreview(DIST, PORT);
await new Promise(r => setTimeout(r, 2500));
{ const served = await (await fetch(`http://127.0.0.1:${PORT}/`)).text(); const want = readFileSync(`${DIST}/index.html`, 'utf8'); if (served !== want) { srv.kill(); throw new Error(`端口 ${PORT} 上不是 ${DIST} 的预览（可能有残留进程）`); } }
const U = `http://127.0.0.1:${PORT}/`;
const b = await chromium.launch();
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const runs = [];
for (let run = 0; run < RUNS; run++) {
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => {
    const P = window.__perf = { long: [], ev: [] };
    new PerformanceObserver(l => l.getEntries().forEach(e => P.long.push([e.startTime, e.duration]))).observe({ type: 'longtask', buffered: true });
    new PerformanceObserver(l => l.getEntries().forEach(e => e.interactionId && P.ev.push([e.startTime, e.duration, e.name]))).observe({ type: 'event', durationThreshold: 16, buffered: true });
  });
  const p = await ctx.newPage(); const errs = []; const jsReq = new Set(); let revCalls = 0, fullCalls = 0;
  p.on('pageerror', e => errs.push(String(e).slice(0, 160)));
  p.on('request', r => { const u = new URL(r.url()); if (u.pathname.endsWith('.js')) jsReq.add(u.pathname.split('/').pop()); });
  await p.route('**/api/**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/rev') { revCalls++; return route.fulfill({ json: { ok: true, sessionId: fx.sessionId, updatedAt: fx.updatedAt } }); }
    if (u.pathname === '/api/session/current') { fullCalls++; return route.fulfill({ body: fixture, contentType: 'application/json' }); }
    if (u.pathname === '/api/sessions') return route.fulfill({ json: [] });
    if (u.pathname === '/api/health') return route.fulfill({ json: { ok: true, mode: 'cloud' } });
    return route.fulfill({ status: 204 });
  });
  const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE }); await cdp.send('Performance.enable');
  if (run === 0) await b.startTracing(p, { path: `${OUT}/trace-${LABEL}.json`, screenshots: false });
  const t0 = Date.now();
  await p.goto(U, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => window.__dlDiag && document.querySelectorAll('.dl-pr-dot').length > 0 && document.querySelector('canvas'), null, { timeout: 120000, polling: 100 });
  const readyWall = Date.now() - t0;
  await p.waitForTimeout(1500);
  const load = await p.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const m = Object.fromEntries(performance.getEntriesByType('measure').filter(e => e.name.startsWith('dl:')).map(e => [e.name, Math.round(e.duration)]));
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime;
    const L = window.__perf.long; return { fcp: Math.round(fcp || 0), dcl: Math.round(nav.domContentLoadedEventEnd), measures: m, longCount: L.length, longTotal: Math.round(L.reduce((a, x) => a + x[1], 0)), longMax: Math.round(Math.max(0, ...L.map(x => x[1]))) };
  });
  // Opening the popup directory / full text is preparation, outside the measured tap.
  const showTab = async t => { if (t === 'toc') await openCourseToc(p); else await waitNarration(p); };
  const tap = async (loc, tab) => { if (tab) await showTab(tab); await loc.scrollIntoViewIfNeeded().catch(() => {}); await p.waitForTimeout(400); const bb = await loc.boundingBox().catch(() => null); if (!bb) { errs.push(`perf: 找不到可点元素 ${loc}`); return null; }
    const mark = await p.evaluate(() => { window.__perf.ev.length = 0; window.__perf.long.length = 0; return performance.now(); });
    await p.touchscreen.tap(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.waitForTimeout(2500);
    return p.evaluate(m => { const P = window.__perf; return { inp: Math.round(Math.max(0, ...P.ev.map(e => e[1]))), long: Math.round(P.long.filter(x => x[0] >= m).reduce((a, x) => a + x[1], 0)), switchMs: Math.round(window.__dlDiag?.lastSwitchMs || 0) }; }, mark); };
  const inter = {};
  inter.step = await tap(p.locator('.dl-toc-row:not(.dl-toc-sub)').nth(2), 'toc');
  inter.point = await tap(p.locator('.dl-toc-sub').nth(4), 'toc');
  inter.toFlow = await tap(p.locator('.dl-diagram-tab').nth(1));
  inter.flowStep = await tap(p.locator('.dl-toc-row:not(.dl-toc-sub)').nth(5), 'toc');
  inter.link = await tap(p.locator('.dl-link:visible').first(), 'narr');
  inter.toModule = await tap(p.locator('.dl-diagram-tab').nth(0));
  inter.canvas = await tap(p.locator('canvas:not(.dl-motion-layer)').last());
  if (run === 0) await b.stopTracing();
  const m0 = await cdp.send('Performance.getMetrics'); const rc0 = revCalls, fc0 = fullCalls;
  await p.evaluate(() => { window.__perf.long.length = 0; }); await p.waitForTimeout(20000);
  const m1 = await cdp.send('Performance.getMetrics');
  const td = n => (m1.metrics.find(x => x.name === n).value - m0.metrics.find(x => x.name === n).value);
  const idle = { revCalls: revCalls - rc0, fullCalls: fullCalls - fc0, scriptMs: Math.round(td('ScriptDuration') * 1000), taskMs: Math.round(td('TaskDuration') * 1000), long: await p.evaluate(() => window.__perf.long.length) };
  const heap = Math.round((await p.evaluate(() => performance.memory?.usedJSHeapSize || 0)) / 1e6);
  runs.push({ readyWall, load, inter, idle, heapMB: heap, errs, firstJs: [...jsReq] });
  await ctx.close();
}
await b.close(); srv.kill();
const firstJs = runs[0].firstJs.filter(f => jsAll.includes(f));
const sum = (fs, k) => fs.reduce((a, f) => a + sizeOf(f)[k], 0);
const keys = Object.keys(runs[0].inter);
const summary = {
  label: LABEL, cpu: `${RATE}x`, runs: RUNS,
  jsAll: { files: jsAll.length, rawKB: Math.round(sum(jsAll, 'raw') / 1024), gzKB: Math.round(sum(jsAll, 'gz') / 1024) },
  jsFirstScreen: { files: firstJs.length, rawKB: Math.round(sum(firstJs, 'raw') / 1024), gzKB: Math.round(sum(firstJs, 'gz') / 1024) },
  readyMs: median(runs.map(r => r.readyWall)), fcpMs: median(runs.map(r => r.load.fcp)),
  loadLongTotalMs: median(runs.map(r => r.load.longTotal)), loadLongMaxMs: median(runs.map(r => r.load.longMax)),
  measures: Object.fromEntries(Object.keys(runs[0].load.measures).map(k => [k, median(runs.map(r => r.load.measures[k] ?? 0))])),
  inp: Object.fromEntries(keys.map(k => [k, median(runs.map(r => r.inter[k]?.inp ?? -1))])),
  interLong: Object.fromEntries(keys.map(k => [k, median(runs.map(r => r.inter[k]?.long ?? -1))])),
  idle20s: runs[runs.length - 1].idle, heapMB: median(runs.map(r => r.heapMB)), errs: runs.flatMap(r => r.errs),
};
writeFileSync(`${OUT}/perf-${LABEL}.json`, JSON.stringify({ summary, runs }, null, 1));
console.log(JSON.stringify(summary, null, 1));
