// 本地预览只回放指定课程文件，不创建会话或访问后端。
// FIXTURE=../run/latest-lesson.json PHASE=before PORT_RANGE=... node scripts/shots-notes.mjs
import { chromium } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startPreview } from './lib/preview.mjs';
import { cameraSettled } from './e2e/helpers.mjs';

const fixturePath = process.env.FIXTURE;
const phase = process.env.PHASE;
if (!fixturePath || !['before', 'after'].includes(phase)) throw new Error('需指定 FIXTURE 和 PHASE=before|after');
const input = JSON.parse(await readFile(fixturePath, 'utf8'));
const lesson = input.lesson ?? input;
const fixture = { ok: true, sessionId: 'notes-review', test: true, lesson, title: lesson.title, updatedAt: '2026-11-04T00:00:00Z' };
const out = resolve(process.env.OUT || '../review/notes');
await mkdir(out, { recursive: true });
const preview = await startPreview(process.env.DIST || 'dist');
let browser;
try {
  browser = await chromium.launch();
  for (const [name, viewport, touch] of [
    ['desktop', { width: 1440, height: 900 }, false],
    ['ipad', { width: 820, height: 1180 }, true],
    ['phone', { width: 390, height: 844 }, true],
  ]) {
    const context = await browser.newContext({ locale: 'zh-CN', viewport, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch, colorScheme: 'light' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/session/current') return route.fulfill({ json: fixture });
      if (path === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } });
      if (path === '/api/events') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ready\n\n' });
      return route.fulfill({ json: [] });
    });
    await page.goto(preview.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__dlApi?.getSceneElements().some(e => e.id === 'station_001')
      && performance.getEntriesByName('dl:elk:module').length > 0, null, { timeout: 120000 });
    await page.evaluate(() => document.fonts.ready);
    await cameraSettled(page);
    await page.screenshot({ path: `${out}/${phase}-${name}-canvas.png` });

    const tocFab = page.locator('.dl-toc-fab');
    if (await tocFab.isVisible()) await tocFab.click();
    const intro = page.locator('.dl-toc-intro-toggle[data-step="3"]');
    await intro.scrollIntoViewIfNeeded();
    await intro.click();
    const scope = page.locator('.dl-toc-scope[data-step="3"]');
    if (await scope.count()) await scope.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${out}/${phase}-${name}-scope.png` });
    if (errors.length) throw new Error(`${name}: ${errors.join('; ')}`);
    await context.close();
    console.log(`${phase} ${name}: canvas, scope`);
  }
} finally {
  await browser?.close();
  preview.stop();
}
