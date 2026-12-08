// 手机切图 tab 栏：是否需要横滑（scrollWidth > clientWidth）+ 顶部截图。DIST=... node scripts/shots-tabs.mjs → ../review/anim/tabs-*.png
import { chromium } from 'playwright'; import { spawn } from 'node:child_process'; import { readFileSync, mkdirSync } from 'node:fs';
import { freePort, spawnPreview } from './lib/preview.mjs';
const DIST = process.env.DIST || 'dist', PORT = await freePort(), OUT = '../review/anim'; mkdirSync(OUT, { recursive: true });
const fx = readFileSync(process.env.FIXTURE || '/tmp/perf-session.json', 'utf8');
const srv = spawnPreview(DIST, PORT);
await new Promise(r => setTimeout(r, 2500));
if ((await (await fetch(`http://127.0.0.1:${PORT}/`)).text()) !== readFileSync(`${DIST}/index.html`, 'utf8')) { srv.kill(); throw new Error('端口上不是目标产物'); }
const b = await chromium.launch(); const res = {};
for (const [w, h] of [[390, 844], [360, 780], [844, 390], [1180, 820]]) for (const theme of ['light', 'dark']) {
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme });
  const p = await ctx.newPage();
  await p.route('**/api/**', q => { const u = new URL(q.request().url()); q.fulfill({ contentType: 'application/json', body: u.pathname === '/api/sessions' ? '[]' : fx }); });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' }); await p.waitForTimeout(2500);
  const tag = `${w}x${h}-${theme}`;
  res[tag] = await p.evaluate(() => { const t = document.querySelector('.dl-diagram-tabs'); if (!t) return null; const r = t.getBoundingClientRect();
    return { scroll: t.scrollWidth, client: t.clientWidth, needsSwipe: t.scrollWidth > t.clientWidth + 1, inViewport: r.left >= 0 && r.right <= innerWidth,
      labels: [...t.querySelectorAll('.dl-diagram-tab')].map(b => { const s = [...b.querySelectorAll('span')].find(x => getComputedStyle(x).display !== 'none' && x.textContent); return s?.textContent; }) }; });
  await p.screenshot({ path: `${OUT}/tabs-${tag}.png`, clip: { x: 0, y: 0, width: w, height: Math.min(h, 220) } });
  if (w < 700 && theme === 'light') { await p.locator('.dl-diagram-tab').nth(1).tap(); await p.waitForTimeout(1500); await p.screenshot({ path: `${OUT}/tabs-${tag}-tap2.png` }); }
  await ctx.close();
}
await b.close(); srv.kill(); console.log(JSON.stringify(res, null, 1));
