// 首屏保留节点字号，用户可主动看全图。只使用本地课程 fixture。
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { freePort } from './lib/preview.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
const fixture = JSON.parse(await readFile('scripts/fixtures/e2e-lesson.json', 'utf8'));
const port = await freePort();
const server = await createServer({ envDir: false, server: { host: '127.0.0.1', port, strictPort: true } });
let browser;
try {
  await server.listen(); browser = await chromium.launch();
  const output = process.env.CH1_SHOTS;
  if (output) await mkdir(output, { recursive: true });
  for (const [width, height] of [[1440,900], [1024,768], [820,1180]]) {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width, height }, reducedMotion: 'reduce' });
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/session/current') return route.fulfill({ json: fixture });
      if (path === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } });
      return route.fulfill({ json: [] });
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0, null, { timeout: 30000 });
    await page.waitForTimeout(1000);
    const initial = await page.evaluate(() => window.__dlApi.getAppState().zoom.value);
    if (output) await page.screenshot({ path: `${output}/${width}x${height}-${process.env.BASELINE ? 'before' : 'after'}.png` });
    if (!process.env.BASELINE) {
      assert.ok(initial >= .6, `${width}x${height}: 节点 20px × ${initial} 应至少为 12px`);
      await page.getByRole('button', { name: '看全图' }).click();
      await page.waitForFunction(() => window.__dlApi.getAppState().zoom.value < .6, null, { timeout: 10000 });
      const fitted = await page.evaluate(() => window.__dlApi.getAppState().zoom.value);
      assert.ok(fitted < initial, '看全图应缩小大图');
      const outside = await page.evaluate(() => {
        const api = window.__dlApi, s = api.getAppState(), z = s.zoom.value;
        return api.getSceneElements().filter(el => {
          const points = el.points?.length ? el.points : [[0, 0], [el.width, el.height]];
          return points.some(([x, y]) => (el.x + x + s.scrollX) * z < -1 || (el.y + y + s.scrollY) * z < -1 ||
            (el.x + x + s.scrollX) * z > s.width + 1 || (el.y + y + s.scrollY) * z > s.height + 1);
        }).map(el => el.id);
      });
      assert.deepEqual(outside, [], '看全图后所有元素都在画布视口中');
      if (output) await page.screenshot({ path: `${output}/${width}x${height}-fit.png` });
    }
    console.log(`PASS overview ${width}x${height} initial=${initial}`);
    await page.close();
  }
} finally { await browser?.close(); await server.close(); }
