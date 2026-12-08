// 直绘 vs Excalidraw 原位图缓存的静态外观对比：同一构建，日/夜 × 模块图/链路图(点一步，含淡化) × 放大到 1.0，像素差。
// 用法：DIST=dist node scripts/direct-draw-compare.mjs；输出 ../review/direct-draw/
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { freePort, spawnPreview } from './lib/preview.mjs';
const DIST = process.env.DIST || 'dist', PORT = await freePort(), OUT = '../review/direct-draw'; mkdirSync(OUT, { recursive: true });
const fixture = readFileSync(process.env.FIXTURE || '/tmp/perf-session.json', 'utf8'); const fx = JSON.parse(fixture);
const srv = spawnPreview(DIST, PORT);
await new Promise(r => setTimeout(r, 2500));
if ((await (await fetch(`http://127.0.0.1:${PORT}/`)).text()) !== readFileSync(`${DIST}/index.html`, 'utf8')) { srv.kill(); throw new Error('端口上不是目标构建'); }
const b = await chromium.launch(); const res = {};
for (const theme of ['light', 'dark']) for (const mode of ['direct', 'cache']) {
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme });
  const p = await ctx.newPage();
  if (mode === 'cache') await p.addInitScript(() => Object.defineProperty(globalThis, '__dlDirectDraw', { get: () => () => false, set() {} }));
  await p.route('**/api/**', route => { const u = new URL(route.request().url());
    if (u.pathname === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fx.sessionId, updatedAt: fx.updatedAt } });
    if (u.pathname === '/api/session/current') return route.fulfill({ body: fixture, contentType: 'application/json' });
    return route.fulfill({ json: { ok: true } }); });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => window.__dlApi && document.querySelector('canvas'), null, { timeout: 120000 }); await p.waitForTimeout(3000);
  await p.screenshot({ path: `${OUT}/${theme}-${mode}-module.png` });
  await p.locator('.dl-diagram-tab').nth(1).tap(); await p.waitForTimeout(2500);
  const steps = p.locator('.dl-toc-step, [data-step]'); if (await steps.count() > 2) { await steps.nth(2).tap().catch(() => {}); await p.waitForTimeout(2500); }
  await p.screenshot({ path: `${OUT}/${theme}-${mode}-flow.png` });
  await p.evaluate(() => { const a = window.__dlApi, s = a.getAppState(); const z = s.zoom.value, x = s.width / 3, y = s.height / 2; a.updateScene({ appState: { zoom: { value: 1 }, scrollX: s.scrollX + x / 1 - x / z, scrollY: s.scrollY + y / 1 - y / z } }); });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${OUT}/${theme}-${mode}-zoom1.png` });
  await ctx.close();
}
await b.close(); srv.kill();
