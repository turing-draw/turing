import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startPreview } from '../lib/preview.mjs';

// A new exception must be justified here, and applies to all specs.
const ALLOWED_ERRORS = [];
const allowed = message => ALLOWED_ERRORS.some(pattern => pattern.test(message));

export async function createHarness({ dist = process.env.DIST || 'dist', fixture = process.env.FIXTURE || 'scripts/fixtures/e2e-lesson.json', base } = {}) {
  const data = JSON.parse(await readFile(resolve(fixture), 'utf8'));
  if (!data.ok || !data.lesson || !data.layouts || !data.sessionId) throw new Error(`无效的 e2e fixture：${fixture}`);
  const preview = base ? { base, stop() {} } : await startPreview(dist);
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { preview.stop(); throw error; }

  const scopes = new Set();
  return {
    fixture: data,
    base: preview.base,
    forSpec(name) {
      const contexts = new Map();
      const errors = [];
      const scope = {
        name,
        fixture: data,
        errors,
        get pages() { return [...contexts.keys()]; },
        base: preview.base,
        async openPage({ viewport = { width: 1180, height: 820 }, dpr = 1, touch = false, theme = 'light', locale = 'zh-CN', base = preview.base, storage = {}, fixture = data, initScript, keepAutoNarration = false, recordVideo, query = '' } = {}) {
          const storageState = { cookies: [], origins: [{ origin: new URL(base).origin,
            localStorage: Object.entries(storage).map(([name, value]) => ({ name, value: String(value) })) }] };
          const context = await browser.newContext({ locale, viewport, deviceScaleFactor: dpr, isMobile: touch, hasTouch: touch, colorScheme: theme, storageState, ...(recordVideo ? { recordVideo } : {}) });
          const page = await context.newPage();
          // 复现负载相关的时序问题：E2E_CPU_THROTTLE=4 让页面 CPU 慢 4 倍（Chromium CDP），默认不降速。
          const throttle = Number(process.env.E2E_CPU_THROTTLE || 0);
          if (throttle > 1) { const cdp = await context.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle }); }
          if (initScript) await page.addInitScript(initScript);
          contexts.set(page, context);
          page.setDefaultTimeout(10000);
          page.on('console', message => {
            if (message.type() === 'error' && !allowed(message.text())) errors.push(`console.error: ${message.text()}`);
          });
          page.on('pageerror', error => {
            const message = error.stack || error.message;
            if (!allowed(message)) errors.push(`pageerror: ${message}`);
          });
          await page.route('**/api/**', route => {
            const path = new URL(route.request().url()).pathname;
            if (path.startsWith('/api/streams/')) return route.fallback();
            if (path === '/api/session/current') return route.fulfill({ json: fixture });
            if (path === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } });
            if (path === '/api/sessions') return route.fulfill({ json: [] });
            return route.fulfill({ json: { ok: true, mode: 'cloud' } });
          });
          await page.goto(base + query, { waitUntil: 'domcontentloaded' });
          await page.waitForFunction(requireTabs => window.__dlApi?.getSceneElements().length > 0
            && window.__dlPick?.sceneHit && window.__dlDiag?.list?.length > 0
            && document.querySelector('canvas') && (!requireTabs || document.querySelector('.dl-diagram-tabs')),
          (fixture.lesson.diagrams?.length ?? 0) > 1, { timeout: 30000 });
          await page.evaluate(() => document.fonts.ready);
          if (!keepAutoNarration && fixture.lesson.steps?.length && viewport.width >= 700 && viewport.height >= 520) {
            await page.locator('.dl-pr-card').waitFor({ state: 'attached' });
          }
          return page;
        },
        async closePage(page) {
          const context = contexts.get(page);
          if (!context) return;
          contexts.delete(page);
          await context.close();
        },
        async close() {
          await Promise.allSettled([...contexts.values()].map(context => context.close()));
          contexts.clear();
          scopes.delete(scope);
        },
      };
      scopes.add(scope);
      return scope;
    },
    async close() {
      await Promise.allSettled([...scopes].map(scope => scope.close()));
      await browser.close();
      preview.stop();
    },
  };
}
