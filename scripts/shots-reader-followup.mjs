// Local-only before/after evidence. No publisher, credentials, backend or KV.
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { freePort } from './lib/preview.mjs';
import { validateCourseSession, courseContentRevision } from '../src/lib/course-cache-schema.mjs';

const out = process.env.OUT;
if (!out) throw new Error('OUT is required');
const phase = process.env.PHASE || 'after';
const fixture = JSON.parse(await readFile('scripts/fixtures/authored-course.json', 'utf8'));
const session = validateCourseSession({ sessionId: 'reader-followup-test', lesson: fixture.lesson });
const courseRevision = await courseContentRevision(session.lesson);
const scope = { ownerId: 'synthetic-reader', streamId: 'reader-test' };
const envelope = { schemaVersion: 1, ...scope, epoch: 'test-epoch', courseRevision };
const clients = new Set();
let mode = 'live';
process.env.VITE_TURING_MODE = 'stream';
const server = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-reader-shots', server: { host: '127.0.0.1', port: await freePort(), strictPort: true },
  plugins: [{ name: 'reader-fixture', configureServer(vite) {
    vite.middlewares.use((req, res, next) => {
      const path = req.url?.split('?')[0];
      if (!path?.startsWith('/api/')) return next();
      if (mode === 'offline') { res.writeHead(503); res.end(); return; }
      if (path.endsWith('/context')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, schemaVersion: 1, ...scope, permissions: { read: true } })); return;
      }
      if (path.endsWith('/events')) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write(`event: turing-stream\ndata: ${JSON.stringify({ ...envelope, kind: 'hello', seq: 0, needsSnapshot: true })}\n\n`);
        res.write(`event: turing-stream\ndata: ${JSON.stringify({ ...envelope, kind: 'snapshot', seq: 1, session })}\n\n`);
        clients.add(res); res.on('close', () => clients.delete(res)); return;
      }
      res.setHeader('content-type', 'application/json'); res.end('{"ok":true}');
    });
  } }],
});
let browser;
const measurements = [];
try {
  await mkdir(out, { recursive: true });
  await server.listen();
  browser = await chromium.launch();
  const url = `http://127.0.0.1:${server.config.server.port}/?stream=reader-test`;
  for (const [width, height] of [[1440, 900], [1024, 768], [820, 1180], [390, 844]]) {
    for (const theme of ['light', 'dark']) {
      mode = 'live';
      const context = await browser.newContext({ locale: 'zh-CN', viewport: { width, height }, colorScheme: theme, hasTouch: width < 1300, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (/ELK 布局失败|回退 dagre|ELK layout failed|Falling back to dagre/i.test(message.text())) errors.push(message.text()); });
      await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort());
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'live' && window.__dlApi?.getSceneElements().length > 0);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(600);
      // Compact starts on the canvas; compare its explicitly opened first-step card.
      if (width < 700) {
        await page.locator('.dl-toc-fab').click();
        await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click();
      }
      assert.equal(await page.locator(width < 700 ? '.dl-pop-tag' : '.dl-reader-item.on').evaluate(el => el.dataset.tag || el.textContent.trim()), '1');
      const measure = async () => page.evaluate(() => {
        const rect = selector => { const b = document.querySelector(selector)?.getBoundingClientRect(); return b && { x: b.x, y: b.y, width: b.width, height: b.height }; };
        return { panel: rect('.dl-panel'), card: rect('.dl-pop'), canvas: rect('.excalidraw'), zoom: window.__dlApi.getAppState().zoom.value };
      });
      const initial = await measure();
      await page.screenshot({ path: `${out}/${phase}-${width}x${height}-${theme}-step.png` });
      if (phase === 'after' && width < 700) {
        assert.ok(initial.card.height <= 240, 'phone card should be at most 240px at 390x844');
        assert.ok(initial.card.y - 68 >= height / 2, 'continuous uncovered canvas should exceed half the viewport');
        await page.getByRole('button', { name: '继续阅读 ↓', exact: true }).click();
        assert.ok(await page.locator('.dl-pop-scroll').evaluate(el => el.scrollTop) > 0, 'continue reading scrolls the small card');
      }
      // Isolate #43: the previous mobile height rule must leave desktop/Pad pixels unchanged.
      if (phase === 'after' && width >= 700) {
        const pixels = await page.screenshot();
        const oldHeight = await page.addStyleTag({ content: '@media (width < 700px) and (orientation:portrait) { .canvas-wrap-full { --pop-limit:calc(35 * var(--vh)); } }' });
        assert.deepEqual(await measure(), initial, '#43 must not change PC/Pad geometry');
        assert.ok(pixels.equals(await page.screenshot()), '#43 must not change PC/Pad pixels');
        await oldHeight.evaluate(el => el.remove());
      }
      if (width >= 700) {
        await page.locator('.dl-toc-row[data-point="point_01_02"]').click();
        await page.screenshot({ path: `${out}/${phase}-${width}x${height}-${theme}-point.png` });
      }
      measurements.push({ width, height, theme, ...initial });
      // Real IndexedDB reload, with both context and SSE unavailable.
      if (phase === 'after') {
        mode = 'offline'; for (const client of clients) client.end();
        await page.route('**/api/streams/*/events', route => route.abort());
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'disconnected' && window.__dlApi?.getSceneElements().length > 0);
        if (width < 700) {
          await page.locator('.dl-toc-fab').click();
          await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click();
        }
        assert.equal(await page.locator('.dl-stream-status').getAttribute('data-state'), 'cached');
        assert.equal(await page.getByText(/等待本地发送/).count(), 0);
        assert.equal(await page.locator(width < 700 ? '.dl-pop-tag' : '.dl-reader-item.on').evaluate(el => el.dataset.tag || el.textContent.trim()), '1');
        const body = page.locator(width < 700 ? '.dl-pop-body' : '.dl-panel-narr .dl-pop-body');
        assert.equal(await body.evaluate(el => getComputedStyle(el).opacity), '1');
        await page.screenshot({ path: `${out}/${phase}-${width}x${height}-${theme}-offline.png` });
      }
      await context.close();
      assert.deepEqual(errors, [], 'local evidence must use ELK without browser errors');
      console.log(`PASS ${phase} ${width}x${height} ${theme}`);
    }
  }
  await writeFile(`${out}/${phase}-measurements.json`, JSON.stringify({ phase, courseRevision, measurements }, null, 2));
} finally {
  for (const client of clients) client.end();
  await browser?.close(); await server.close();
}
