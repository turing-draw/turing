// 云端真实课程验收：必验桌面/平板视口 × 日夜；须显式 URL/OUT/版本，默认不打生产。
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'fs';
const U = process.env.URL;
const out = process.env.OUT;
if (!U) throw new Error('必须设置 URL（待验候选产物地址，勿默认生产）');
if (!out) throw new Error('必须设置 OUT（独立截图目录）');
const version = process.env.COMMIT || process.env.DEPLOY_ID || process.env.VERSION || '';
if (!version) throw new Error('必须设置 COMMIT 或 DEPLOY_ID，绑定本次待验版本');
if (/^https:\/\/turing\.your-subdomain\.workers\.dev\/?$/i.test(U) && process.env.ALLOW_PRODUCTION_SHOTS !== '1') {
  throw new Error('默认禁止对生产站截图；预览请设 URL，确需生产时设 ALLOW_PRODUCTION_SHOTS=1');
}
mkdirSync(out, { recursive: true });
const sizes = [[1440, 900, 'desktop'], [1024, 768, 'ipad-land'], [820, 1180, 'ipad']];
if (process.env.INCLUDE_PHONE === '1') sizes.push([390, 844, 'phone']);
const b = await chromium.launch(); const res = { url: U, version, out, ok: true, failures: [] };
writeFileSync(`${out}/version.json`, JSON.stringify({ url: U, version, at: new Date().toISOString() }, null, 2));
for (const [w, h, name] of sizes) for (const theme of ['light', 'dark']) {
  const touch = w < 1300, tag = `${name}-${w}x${h}-${theme}`;
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: touch, hasTouch: touch, colorScheme: theme });
  const p = await ctx.newPage(); const errs = [], bad = [];
  p.on('pageerror', e => errs.push(String(e).slice(0, 160))); p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); });
  p.on('response', r => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });
  const tap = async loc => { await loc.scrollIntoViewIfNeeded().catch(() => {}); await p.waitForTimeout(300); const bb = await loc.boundingBox(); if (!bb) return false; if (touch) await p.touchscreen.tap(bb.x + bb.width / 2, bb.y + bb.height / 2); else await loc.click(); await p.waitForTimeout(1300); return true; };
  await p.goto(U, { waitUntil: 'networkidle' }); await p.waitForTimeout(3000);
  const r = res[tag] = { title: await p.title() };
  r.diag0 = await p.evaluate(() => window.__dlDiag && { cur: window.__dlDiag.current, n: window.__dlDiag.list?.length });
  r.tabs = await p.locator('.dl-diagram-tab').allInnerTexts();
  await p.screenshot({ path: `${out}/${tag}-0-module.png` });
  const tabs = p.locator('.dl-diagram-tab'); if (await tabs.count() > 1) await tap(tabs.nth(1));
  r.diag1 = await p.evaluate(() => window.__dlDiag?.current);
  await p.screenshot({ path: `${out}/${tag}-1-flow.png` });
  let rows = p.locator('.dl-toc-row:not(.dl-toc-sub)');
  if (!(await rows.count()) || !(await rows.nth(3).isVisible())) await tap(p.locator('.dl-toc-fab').first());
  rows = p.locator('.dl-toc-row:not(.dl-toc-sub)'); r.steps = await rows.count();
  if (r.steps > 4) await tap(rows.nth(4)); await p.waitForTimeout(600);
  r.pop = await p.locator('.dl-pop').count(); r.popTitle = (await p.locator('.dl-pop').first().innerText().catch(() => '')).split('\n').slice(0, 3).join(' | ');
  r.diag2 = await p.evaluate(() => window.__dlDiag?.current);
  await p.screenshot({ path: `${out}/${tag}-2-step.png` });
  r.errs = errs; r.bad = bad;
  if (name !== 'phone') {
    if (errs.length) { res.ok = false; res.failures.push(`${tag}: page errors`); }
    if (bad.some(x => x.startsWith('5'))) { res.ok = false; res.failures.push(`${tag}: 5xx`); }
    if (!r.title) { res.ok = false; res.failures.push(`${tag}: empty title`); }
  }
  await ctx.close();
}
await b.close();
writeFileSync(`${out}/result.json`, JSON.stringify(res, null, 2));
console.log(JSON.stringify(res, null, 1));
if (!res.ok) process.exitCode = 1;
