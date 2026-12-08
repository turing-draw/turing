// 响应式验收截图：必验 1440×900 / 1024×768 / 820×1180 × 日夜。
// 必须显式指定 URL、OUT；可选 COMMIT/DEPLOY_ID 绑定待验版本。手机尺寸可拍但不作为本轮门禁。
import { chromium } from 'playwright'; import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
const U = process.env.URL;
const out = process.env.OUT;
if (!U) throw new Error('必须设置 URL（待验候选产物地址，勿默认生产）');
if (!out) throw new Error('必须设置 OUT（独立截图目录）');
const version = process.env.COMMIT || process.env.DEPLOY_ID || process.env.VERSION || '';
if (!version) throw new Error('必须设置 COMMIT 或 DEPLOY_ID，绑定本次待验版本');
mkdirSync(out, { recursive: true });
const dataDir = process.env.DATA_DIR || 'dist/_data';
const curPath = resolve(dataDir, 'current.json'), idxPath = resolve(dataDir, 'index.json');
if (!existsSync(curPath) || !existsSync(idxPath)) throw new Error(`缺少本地代答数据：${dataDir}/current.json 与 index.json`);
const cur = readFileSync(curPath, 'utf8'), idx = readFileSync(idxPath, 'utf8');
const required = [[1440, 900, 'desktop'], [1024, 768, 'ipad-land'], [820, 1180, 'ipad']];
const optionalPhone = process.env.INCLUDE_PHONE === '1' ? [[390, 844, 'phone'], [844, 390, 'phone-land']] : [];
const sizes = [...required, ...optionalPhone];
const b = await chromium.launch(); const res = { url: U, version, out, required: required.map(s => s[2]), ok: true, failures: [] };
const rect = (p, q) => p.evaluate(q => [...document.querySelectorAll(q)].filter(e => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && e.getClientRects().length; }).map(e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom }; })[0] || null, q);
const ov = (a, c) => a && c ? Math.round(Math.max(0, Math.min(a.r, c.r) - Math.max(a.x, c.x)) * Math.max(0, Math.min(a.b, c.b) - Math.max(a.y, c.y))) : 0;
writeFileSync(`${out}/version.json`, JSON.stringify({ url: U, version, at: new Date().toISOString() }, null, 2));
for (const [w, h, name] of sizes) for (const theme of ['light', 'dark']) {
  const touch = w < 1300;
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: touch, hasTouch: touch, colorScheme: theme });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push(String(e).slice(0, 120)));
  await p.route('**/api/**', q => { const u = new URL(q.request().url()); q.fulfill({ status: 200, contentType: 'application/json', body: u.pathname === '/api/sessions' ? idx : cur }); });
  await p.goto(U, { waitUntil: 'networkidle' }); await p.waitForTimeout(2000);
  const tag = `${name}-${w}x${h}-${theme}`; await p.screenshot({ path: `${out}/${tag}-0.png` });
  const tap = async loc => { const bb = await loc.boundingBox(); if (!bb) return false; if (touch) await p.touchscreen.tap(bb.x + bb.width / 2, bb.y + bb.height / 2); else await loc.click(); await p.waitForTimeout(1200); return true; };
  let rows = p.locator('.dl-toc-row:not(.dl-toc-sub)');
  if (!(await rows.count()) || !(await rows.nth(2).isVisible())) await tap(p.locator('.dl-toc-fab').first().or(p.getByText('目录').first()).first());
  rows = p.locator('.dl-toc-row:not(.dl-toc-sub)'); const n = await rows.count();
  if (n > 2) await tap(rows.nth(2));
  await p.waitForTimeout(600);
  const toc = await rect(p, '.dl-toc'), pop = await rect(p, '.dl-pop'), zoom = await rect(p, '.layer-ui__wrapper__footer-left, .zoom-actions');
  const off = r => r ? r.x < -1 || r.y < -1 || r.r > w + 1 || r.b > h + 1 : false;
  const row = { n, pop: !!pop, ov_toc_pop: ov(toc, pop), ov_zoom_pop: ov(zoom, pop), off: { toc: off(toc), pop: off(pop) }, errs };
  res[tag] = row;
  const gate = required.some(([rw, rh]) => rw === w && rh === h);
  if (gate) {
    if (errs.length) { res.ok = false; res.failures.push(`${tag}: page errors`); }
    if (row.ov_toc_pop > 0 || row.ov_leg_pop > 0) { res.ok = false; res.failures.push(`${tag}: overlap`); }
    if (row.off.pop || row.off.toc) { res.ok = false; res.failures.push(`${tag}: off-screen`); }
  }
  await p.screenshot({ path: `${out}/${tag}-1.png` });
  const fab = p.locator('.dl-toc-fab'); if (await fab.count() && await fab.first().isVisible()) { await tap(fab.first()); res[tag].drawer = { pop: !!(await rect(p, '.dl-pop')), mask: !!(await rect(p, '.dl-drawer-mask')), off: off(await rect(p, '.dl-toc')) }; await p.screenshot({ path: `${out}/${tag}-2.png` }); }
  await ctx.close();
}
await b.close();
writeFileSync(`${out}/result.json`, JSON.stringify(res, null, 2));
console.log(JSON.stringify(res));
if (!res.ok) process.exitCode = 1;
