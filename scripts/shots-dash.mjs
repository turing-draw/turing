// 虚线来源统计 + 对照截图：iPad 1180×820 DPR2，暗/亮 × 模块图/链路图，第 1 步。
// URL=云端或 DIST=本地产物；LABEL=before|after → ../review/dash/
import { chromium } from 'playwright'; import { spawn } from 'node:child_process'; import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { freePort, spawnPreview } from './lib/preview.mjs';
const OUT = process.env.OUT || '../review/dash', LABEL = process.env.LABEL || 'run'; mkdirSync(OUT, { recursive: true });
let U = process.env.URL, srv;
const fx = process.env.FIXTURE ? readFileSync(process.env.FIXTURE, 'utf8') : null;
if (!U) { const PORT = await freePort(), DIST = process.env.DIST || 'dist';
  srv = spawnPreview(DIST, PORT);
  await new Promise(r => setTimeout(r, 2500)); U = `http://127.0.0.1:${PORT}/`;
  if ((await (await fetch(U)).text()) !== readFileSync(`${DIST}/index.html`, 'utf8')) { srv.kill(); throw new Error('端口上不是目标产物'); } }
const b = await chromium.launch(); const res = {};
for (const theme of ['dark', 'light']) {
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme });
  const p = await ctx.newPage(); await p.addInitScript(t => localStorage.setItem('draw-learn-theme', t), theme);
  if (fx) await p.route('**/api/**', q => { const u = new URL(q.request().url()); q.fulfill({ contentType: 'application/json', body: u.pathname === '/api/sessions' ? '[]' : u.pathname === '/api/rev' ? JSON.stringify({ ok: true, ...(({ sessionId, updatedAt }) => ({ sessionId, updatedAt }))(JSON.parse(fx)) }) : fx }); });
  await p.goto(U, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => window.__dlApi && document.querySelector('.dl-diagram-tab'), null, { timeout: 60000 });
  await p.evaluate(t => { document.documentElement.dataset.theme = t; }, theme).catch(() => {});
  for (const [i, dname] of [[0, 'module'], [1, 'flow']]) {
    await p.locator('.dl-diagram-tab').nth(i).tap(); await p.waitForTimeout(2500);
    const stats = await p.evaluate(() => { const by = {}; const add = (k, s) => { by[k] ??= { solid: 0, dashed: 0, dotted: 0 }; by[k][s] = (by[k][s] || 0) + 1; };
      for (const e of window.__dlApi.getSceneElements()) { if (e.isDeleted || e.type === 'text') continue;
        const c = e.customData || {}; const src = c.dlHalo ? '前端·连线光晕' : c.dlHighlight ? '前端·高亮环' : c.dlGroup ? (e.strokeColor === 'transparent' ? (c.dlFlattened ? '数据·分组(拍平)' : '数据·分组(无描边色块)') : '数据·分组框') : e.type === 'arrow' ? '数据·连线' : e.type === 'line' ? '其它线' : '数据·节点';
        add(src, e.strokeStyle || 'solid'); }
      return by; });
    res[`${theme}-${dname}`] = stats;
    await p.screenshot({ path: `${OUT}/${LABEL}-${theme}-${dname}-fit.png` });
    if (dname === 'module') { // 贴近用户的视角：77%，Renderer 模块
      await p.evaluate(() => { const api = window.__dlApi; const g = api.getSceneElements().find(e => e.id === 'zone_004'); if (!g) return; const st = api.getAppState(), z = 0.77;
        api.updateScene({ appState: { zoom: { value: z }, scrollX: st.width / 2 / z - (g.x + g.width / 2), scrollY: st.height / 2 / z - (g.y + g.height / 2) } }); });
      await p.waitForTimeout(800); await p.screenshot({ path: `${OUT}/${LABEL}-${theme}-module-77.png` });
    }
  }
  await ctx.close();
}
await b.close(); srv?.kill();
writeFileSync(`${OUT}/dash-${LABEL}.json`, JSON.stringify(res, null, 1)); console.log(JSON.stringify(res, null, 1));
