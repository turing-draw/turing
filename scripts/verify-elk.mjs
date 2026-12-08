// ELK 布局验收：打开页面，切到第二张图，确认两张图都走 ELK（有 dl:elk:* 计时、无「回退 dagre」/Worker 报错）。
// 用法：URL=http://127.0.0.1:5180/ node scripts/verify-elk.mjs
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
const URL_ = process.env.URL || 'http://127.0.0.1:5180/';
const b = await chromium.launch(); const p = await b.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
const logs = []; p.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') logs.push(`${m.type()}: ${m.text()}`); });
p.on('pageerror', e => logs.push(`pageerror: ${e.message}`));
if (process.env.FIXTURE) {
  const fixture = JSON.parse(await readFile(process.env.FIXTURE, 'utf8'));
  // 强制浏览器对两张图计算 ELK，而不是读取预计算布局。
  delete fixture.layouts;
  await p.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session/current') return route.fulfill({ json: fixture });
    if (path === '/api/events') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ready\n\n' });
    if (path === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } });
    return route.fulfill({ json: [] });
  });
}
await p.goto(URL_, { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__dlDiag && document.querySelector('canvas'), null, { timeout: 120000 });
const tabs = p.locator('.dl-diagram-tab'); const n = await tabs.count();
if (n > 1) {
  await tabs.nth(1).click();
  await p.waitForFunction(i => window.__dlDiag?.current === window.__dlDiag?.list?.[i]?.id, 1, { timeout: 60000 });
  await p.waitForFunction(() => {
    const names = new Set(performance.getEntriesByType('measure').map(entry => entry.name));
    return window.__dlDiag.list.slice(0, 2).every(diagram => names.has(`dl:elk:${diagram.id}`));
  }, null, { timeout: 60000 });
}
const r = await p.evaluate(() => ({ diag: window.__dlDiag.current, list: window.__dlDiag.list.map(d => d.id), elk: performance.getEntriesByType('measure').filter(m => m.name.startsWith('dl:elk:')).map(m => `${m.name}=${Math.round(m.duration)}ms`), workers: performance.getEntriesByType('resource').filter(e => /elk-worker/.test(e.name)).length }));
const bad = logs.filter(l => l.startsWith('error: ') || l.startsWith('pageerror: ') || /dagre|Worker|ELK/i.test(l));
console.log(JSON.stringify({ url: URL_, tabs: n, ...r, bad, logs: logs.slice(0, 8) }, null, 1));
await b.close();
process.exit(bad.length || (process.env.FIXTURE && n < 2) || (n > 1 && r.elk.length < 2) ? 1 : 0);
