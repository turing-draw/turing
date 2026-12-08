// 连线前后截图：桌面 / 手机 × 链路图全图 + 指定分组附近放大（默认「渲染线程池」分组）。
// 用法：DIST=dist LABEL=after [PORT=…|PORT_RANGE=5241-5249] FIXTURE=会话.json [FOCUS=渲染线程池] [THEME=dark] OUT=../review/edges node scripts/shots-edges.mjs
// 去掉会话里预算好的 layouts，让浏览器用这份构建自己的 ELK 布局（前后对比口径一致）。
import { chromium } from 'playwright'; import { freePort, spawnPreview } from './lib/preview.mjs'; import { readFileSync, mkdirSync } from 'node:fs';
const OUT = process.env.OUT || '../review/edges', LABEL = process.env.LABEL || 'run', THEME = process.env.THEME || 'dark', FOCUS = process.env.FOCUS || '渲染线程池_executor：模板';
const PORT = await freePort(), DIST = process.env.DIST || 'dist'; mkdirSync(OUT, { recursive: true });
const srv = spawnPreview(DIST, PORT);
const U = `http://127.0.0.1:${PORT}/`;
for (let i = 0; i < 40; i++) { try { await fetch(U); break; } catch { await new Promise(r => setTimeout(r, 250)); } }
if ((await (await fetch(U)).text()) !== readFileSync(`${DIST}/index.html`, 'utf8')) { srv.kill(); throw new Error('端口上不是目标产物'); }
const raw = JSON.parse(readFileSync(process.env.FIXTURE, 'utf8')); delete raw.layouts; raw.ok = true; const fx = JSON.stringify(raw);
const VPS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844, isMobile: true, hasTouch: true } };
const b = await chromium.launch(); const res = {};
try {
  for (const [vp, o] of Object.entries(VPS)) {
    const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: o.width, height: o.height }, deviceScaleFactor: 2, isMobile: !!o.isMobile, hasTouch: !!o.hasTouch });
    const p = await ctx.newPage(); await p.addInitScript(t => localStorage.setItem('draw-learn-theme', t), THEME);
    await p.route('**/api/**', q => { const u = new URL(q.request().url()); q.fulfill({ contentType: 'application/json', body: u.pathname === '/api/sessions' ? '[]' : u.pathname === '/api/rev' ? JSON.stringify({ ok: true, sessionId: raw.sessionId, updatedAt: raw.updatedAt }) : fx }); });
    const t0 = Date.now();
    await p.goto(U, { waitUntil: 'networkidle' });
    await p.waitForFunction(() => window.__dlApi && document.querySelector('.dl-diagram-tab, .dl-diagram-select'), null, { timeout: 60000 });
    const tabs = p.locator('.dl-diagram-tab');
    if (await tabs.count()) { if (o.hasTouch) await tabs.nth(1).tap(); else await tabs.nth(1).click(); }
    else await p.locator('.dl-diagram-select').selectOption({ index: 1 });
    await p.waitForFunction(() => window.__dlApi.getSceneElements().filter(e => !e.isDeleted && e.type === 'arrow').length > 50, null, { timeout: 60000 });
    const flowMs = Date.now() - t0;
    await p.waitForTimeout(2500);
    await p.screenshot({ path: `${OUT}/${LABEL}-${vp}-flow.png` });
    const ok = await p.evaluate(focus => {
      const api = window.__dlApi, els = api.getSceneElements().filter(e => !e.isDeleted);
      const t = els.find(e => e.type === 'text' && (e.text || '').replace(/\s/g, '').includes(focus)); if (!t) return false;
      const box = els.filter(e => e.type === 'rectangle' && e.x <= t.x && e.y <= t.y && e.x + e.width >= t.x + t.width && e.y + e.height >= t.y + t.height).sort((a, c) => a.width * a.height - c.width * c.height)[0] || t;
      const pad = Math.max(box.width, box.height) * 0.6, X0 = box.x - pad, Y0 = box.y - pad, X1 = box.x + box.width + pad, Y1 = box.y + box.height + pad;
      const near = els.filter(e => e.x >= X0 && e.x + e.width <= X1 && e.y >= Y0 && e.y + e.height <= Y1 && e.type !== 'arrow');
      api.scrollToContent(near, { fitToViewport: true, animate: false }); return true;
    }, FOCUS);
    await p.waitForTimeout(1200);
    if (ok) await p.screenshot({ path: `${OUT}/${LABEL}-${vp}-focus.png` });
    res[vp] = { flowMs, focus: ok };
    await ctx.close();
  }
} finally { await b.close(); srv.kill(); }
console.log(JSON.stringify(res));
