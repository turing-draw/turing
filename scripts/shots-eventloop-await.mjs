// Run with PORT_RANGE=...; outputs synthetic before/after screenshots outside the worktree.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { precomputeLayouts } from '../server/layout-precompute.mjs';
import { validateLesson } from '../src/lib/lesson.mjs';
import { freePort } from './lib/preview.mjs';
import { eventloopFixture as fixture } from './fixtures/eventloop-await.mjs';

const output = resolve(process.env.OUT || '../review/eventloop-await');
const label = process.env.LABEL || 'after';
const temp = await mkdtemp(join(tmpdir(), 'eventloop-shots-'));
const port = await freePort();
fixture.layouts = await precomputeLayouts(validateLesson(fixture.lesson));
let server, browser;
try {
  await mkdir(output, { recursive: true });
  server = await createServer({ configLoader: 'runner', envDir: temp, cacheDir: join(temp, 'vite-cache'),
    server: { host: '127.0.0.1', port, strictPort: true } });
  await server.listen();
  browser = await chromium.launch();
  const report = [];
  for (const viewport of [
    { name: 'desktop', width: 1440, height: 900, touch: false },
    { name: 'ipad', width: 1180, height: 820, touch: true },
    { name: 'phone', width: 390, height: 844, touch: true },
  ]) {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 2, isMobile: viewport.touch, hasTouch: viewport.touch, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/events') return route.fulfill({ status: 204 });
      if (path === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } });
      if (path === '/api/sessions') return route.fulfill({ json: [] });
      return route.fulfill({ json: fixture });
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__dlApi?.getSceneElements().some(element => element.id === 'finish'), null, { timeout: 120000 });
    await page.waitForTimeout(2000);
    const owners = await page.evaluate(() => [...new Set(window.__dlApi.getSceneElements()
      .filter(element => element.customData?.dlParallelOf).map(element => element.customData.dlParallelOf))]);
    if (label === 'after') assert.deepEqual([...owners].sort(), ['event-loop', 'finish'], `${viewport.name} 节点和分组都有角标`);
    await page.screenshot({ path: join(output, `${label}-${viewport.name}.png`) });
    assert.deepEqual(errors, [], `${viewport.name} 页面错误`);
    report.push({ viewport: viewport.name, badgeOwners: owners, errors });
    await context.close();
  }
  await writeFile(join(output, `${label}-report.json`), JSON.stringify(report, null, 2));
  console.log(`${label}: ${JSON.stringify(report)}`);
} finally {
  await browser?.close();
  await server?.close();
  await rm(temp, { recursive: true, force: true });
}
