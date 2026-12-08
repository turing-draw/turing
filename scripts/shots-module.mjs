// 模块标签截图：链路图放大到某个模块标签 → 点标签 → 跳到模块图并高亮目标。
// DIST=本地产物 或 URL；FIXTURE=带 module 字段的会话 JSON；OWNER=标签所属链路元素（默认 g_render_pool）→ ../review/module/
import { chromium } from 'playwright'; import { spawn } from 'node:child_process'; import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { freePort, spawnPreview } from './lib/preview.mjs';
const OUT = process.env.OUT || '../review/module', THEME = process.env.THEME || 'dark', OWNER = process.env.OWNER || 'g_render_pool'; mkdirSync(OUT, { recursive: true });
let U = process.env.URL, srv;
if (!U) { const PORT = await freePort(), DIST = process.env.DIST || 'dist';
  srv = spawnPreview(DIST, PORT);
  await new Promise(r => setTimeout(r, 2500)); U = `http://127.0.0.1:${PORT}/`;
  if ((await (await fetch(U)).text()) !== readFileSync(`${DIST}/index.html`, 'utf8')) { srv.kill(); throw new Error('端口上不是目标产物'); } }
const fx = readFileSync(process.env.FIXTURE || '/tmp/turing-shot-mod-session.json', 'utf8');
const VPS = { ipad: { width: 1180, height: 820, isMobile: true, hasTouch: true }, desktop: { width: 1440, height: 900 } };
const b = await chromium.launch(); const res = {};
for (const [vp, o] of Object.entries(VPS)) {
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: o.width, height: o.height }, deviceScaleFactor: 2, isMobile: !!o.isMobile, hasTouch: !!o.hasTouch });
  const p = await ctx.newPage(); await p.addInitScript(t => localStorage.setItem('draw-learn-theme', t), THEME);
  await p.route('**/api/**', q => { const u = new URL(q.request().url()); q.fulfill({ contentType: 'application/json', body: u.pathname === '/api/sessions' ? '[]' : u.pathname === '/api/rev' ? JSON.stringify({ ok: true, ...(({ sessionId, updatedAt }) => ({ sessionId, updatedAt }))(JSON.parse(fx)) }) : fx }); });
  await p.goto(U, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => window.__dlApi && document.querySelector('.dl-diagram-tab'), null, { timeout: 60000 });
  const tabs = p.locator('.dl-diagram-tab');
  if (o.hasTouch) await tabs.nth(1).tap(); else await tabs.nth(1).click();
  await p.waitForTimeout(3500);
  const chips = await p.evaluate(() => window.__dlApi.getSceneElements().filter(e => e.customData?.dlModuleChip && e.type === 'rectangle')
    .map(e => ({ owner: e.customData.dlOwner, target: e.customData.dlModuleTarget, name: e.customData.dlModuleName, bg: e.backgroundColor })));
  // 放大到标签所在分组
  await p.evaluate(owner => { const api = window.__dlApi; const els = api.getSceneElements().filter(e => e.id === owner || e.customData?.dlOwner === owner);
    api.scrollToContent(els, { fitToViewport: true, viewportZoomFactor: 0.8, animate: false }); }, OWNER);
  await p.waitForTimeout(800);
  await p.screenshot({ path: `${OUT}/${vp}-1-flow-chip.png` });
  const pt = await p.evaluate(owner => { const api = window.__dlApi, s = api.getAppState(), z = s.zoom.value;
    const c = api.getSceneElements().find(e => e.type === 'rectangle' && e.customData?.dlModuleChip && e.customData.dlOwner === owner);
    return c && { x: (c.x + c.width / 2 + s.scrollX) * z + s.offsetLeft, y: (c.y + c.height / 2 + s.scrollY) * z + s.offsetTop, target: c.customData.dlModuleTarget }; }, OWNER);
  if (!pt) throw new Error(`找不到 ${OWNER} 的模块标签`);
  if (o.hasTouch) await p.touchscreen.tap(pt.x, pt.y); else await p.mouse.click(pt.x, pt.y);
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${OUT}/${vp}-2-jump-flash.png` });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${OUT}/${vp}-3-jump-hold.png` });
  const after = await p.evaluate(t => { const api = window.__dlApi; const el = api.getSceneElements().find(e => e.id === t);
    return { diagram: window.__dlDiag?.current, target: t, strokeWidth: el?.strokeWidth, strokeColor: el?.strokeColor, selected: Object.keys(api.getAppState().selectedElementIds || {}).length }; }, pt.target);
  res[vp] = { chips, click: pt, after };
  await ctx.close();
}
await b.close(); srv?.kill(); writeFileSync(`${OUT}/module.json`, JSON.stringify(res, null, 1)); console.log(JSON.stringify(res, null, 1));
