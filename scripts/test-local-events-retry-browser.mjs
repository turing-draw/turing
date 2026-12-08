// One HTTP 503 must not lose the only update, for current and pinned sessions.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { freePort } from './lib/preview.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';

const deadline = setTimeout(() => { console.error('FAIL local SSE retry browser: 60s deadline'); process.exit(1); }, 60_000);
process.env.VITE_TURING_MODE = 'local';
const temp = await mkdtemp(join(tmpdir(), 'turing-local-retry-'));
let server, browser;
const failures = [];
try {
  server = await createServer({ configLoader: 'runner', envDir: temp, cacheDir: join(temp, 'vite-cache'),
    server: { host: '127.0.0.1', port: await freePort(), strictPort: true } });
  await server.listen(); browser = await chromium.launch();
  for (const pinned of [false, true]) {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    let reads = 0, notifications = 0, failNext = false, version = 'v1';
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.__retrySources = [];
      window.EventSource = class extends EventTarget {
        constructor() { super(); window.__retrySources.push(this); }
        close() {}
      };
    });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1') return route.abort();
      if (url.pathname === '/api/session/current') {
        reads++;
        assert.equal(url.searchParams.get('session'), pinned ? 'test-retry' : null);
        if (failNext) { failNext = false; return route.fulfill({ status: 503, json: { ok: false } }); }
        return route.fulfill({ json: { ok: true, test: true, sessionId: 'test-retry', updatedAt: version,
          lesson: { title: version, nodes: [{ id: 'a', label: 'A', step: 1 }], edges: [],
            steps: [{ id: 1, title: '合成步骤', narration: version, focus: ['a'] }] } } });
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: [] });
      return route.continue();
    });
    try {
      await page.goto(server.resolvedUrls.local[0] + (pinned ? '?session=test-retry' : ''), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await page.waitForFunction(() => document.querySelector('.dl-pr-bar')?.getAttribute('aria-description') === 'v1');
      assert.equal(reads, 1);
      version = 'v2'; failNext = true;
      notifications++;
      await page.evaluate(() => window.__retrySources[0].dispatchEvent(new Event('lesson-updated')));
      // No open, visibility change, second notification or SSE disconnect is generated.
      await page.waitForFunction(() => document.querySelector('.dl-pr-bar')?.getAttribute('aria-description') === 'v2', null, { timeout: 8000 });
      assert.equal(reads, 3, 'initial + one 503 + autonomous retry');
      assert.equal(notifications, 1);
      assert.equal(await page.evaluate(() => window.__retrySources.length), 1, 'SSE remains connected');
      assert.deepEqual(errors, []);
      console.log(`PASS local SSE 503 recovery: ${pinned ? 'pinned' : 'current'}, 3 reads, one notification, no reconnect`);
    } catch (error) { failures.push(error); console.error(`FAIL ${pinned ? 'pinned' : 'current'}: ${error.message}; reads=${reads}`); }
    finally { await page.close(); }
  }
  assert.equal(failures.length, 0, 'both session modes must recover from the sole failed notification');
} finally {
  await browser?.close(); await server?.close(); await rm(temp, { recursive: true, force: true }); clearTimeout(deadline);
}
