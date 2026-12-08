// 布局前后截图：iPad 横屏 / 桌面 / 手机 × 模块图 / 链路图（第 1 步全图）。
// URL=云端 或 DIST=本地产物；LABEL；FIXTURE=会话 JSON（默认 /tmp/turing-shot-session.json）；THEME=dark|light → ../review/layout/
import { chromium } from 'playwright'; import { spawn } from 'node:child_process'; import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { freePort, spawnPreview } from './lib/preview.mjs';
const OUT = process.env.OUT || '../review/layout', LABEL = process.env.LABEL || 'run', THEME = process.env.THEME || 'dark'; mkdirSync(OUT, { recursive: true });
let U = process.env.URL, srv;
if (!U) { const PORT = await freePort(), DIST = process.env.DIST || 'dist';
  srv = spawnPreview(DIST, PORT);
  await new Promise(r => setTimeout(r, 2500)); U = `http://127.0.0.1:${PORT}/`;
  if ((await (await fetch(U)).text()) !== readFileSync(`${DIST}/index.html`, 'utf8')) { srv.kill(); throw new Error('端口上不是目标产物'); } }
const fx = readFileSync(process.env.FIXTURE || '/tmp/turing-shot-session.json', 'utf8');
const VPS = { ipad: { width: 1180, height: 820, isMobile: true, hasTouch: true }, desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844, isMobile: true, hasTouch: true } };
const b = await chromium.launch(); const res = {};
for (const [vp, o] of Object.entries(VPS)) {
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: o.width, height: o.height }, deviceScaleFactor: 2, isMobile: !!o.isMobile, hasTouch: !!o.hasTouch });
  const p = await ctx.newPage(); await p.addInitScript(t => localStorage.setItem('draw-learn-theme', t), THEME);
  await p.route('**/api/**', q => { const u = new URL(q.request().url()); q.fulfill({ contentType: 'application/json', body: u.pathname === '/api/sessions' ? '[]' : u.pathname === '/api/rev' ? JSON.stringify({ ok: true, ...(({ sessionId, updatedAt }) => ({ sessionId, updatedAt }))(JSON.parse(fx)) }) : fx }); });
  await p.goto(U, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => window.__dlApi && document.querySelector('.dl-diagram-tab, .dl-diagram-select'), null, { timeout: 60000 });
  for (const [i, d] of [[0, 'module'], [1, 'flow']]) {
    const tabs = p.locator('.dl-diagram-tab');
    if (await tabs.count()) { if (o.hasTouch) await tabs.nth(i).tap(); else await tabs.nth(i).click(); }
    else await p.locator('.dl-diagram-select').selectOption({ index: i });
    await p.waitForTimeout(3500);
    res[`${vp}-${d}`] = await p.evaluate(() => { const els = window.__dlApi.getSceneElements().filter(e => !e.isDeleted); let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const e of els) { x0 = Math.min(x0, e.x); y0 = Math.min(y0, e.y); x1 = Math.max(x1, e.x + e.width); y1 = Math.max(y1, e.y + e.height); }
      return { w: Math.round(x1 - x0), h: Math.round(y1 - y0), zoom: +window.__dlApi.getAppState().zoom.value.toFixed(3) }; });
    await p.screenshot({ path: `${OUT}/${LABEL}-${vp}-${d}.png` });
  }
  await ctx.close();
}
await b.close(); srv?.kill(); writeFileSync(`${OUT}/layout-${LABEL}.json`, JSON.stringify(res, null, 1)); console.log(JSON.stringify(res));
