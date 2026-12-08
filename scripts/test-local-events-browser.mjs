import { pickToc, waitNarration } from './e2e/helpers.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
// Real App/applySession regression with gated HTTP snapshots and controllable SSE.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { freePort } from './lib/preview.mjs';
import { cameraSettled, canvasPoint, uiSettled } from './e2e/helpers.mjs';

const deadline = setTimeout(() => { console.error('FAIL local SSE browser: 60s deadline'); process.exit(1); }, 60_000);
process.env.VITE_TURING_MODE = 'local';
const temp = await mkdtemp(join(tmpdir(), 'turing-local-sse-'));
let server, browser;
const routes = [], waiting = new Map();
try {
  server = await createServer({ configLoader: 'runner', envDir: temp, cacheDir: join(temp, 'vite-cache'),
    server: { host: '127.0.0.1', port: await freePort(), strictPort: true } });
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error('PAGE ERROR', error.message); });
  page.on('console', message => { if (message.type() === 'error') console.error('CONSOLE', message.text()); });
  page.on('response', res => { if (res.status() >= 400) console.error('HTTP', res.status(), new URL(res.url()).pathname); });
  page.on('requestfailed', req => console.error('REQUEST FAILED', new URL(req.url()).pathname, req.failure()?.errorText));
  await page.addInitScript(() => {
    window.__sse = [];
    window.EventSource = class extends EventTarget {
      constructor() { super(); window.__sse.push(this); }
      close() {}
    };
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1') return route.abort();
    if (url.pathname === '/api/session/current') {
      let respond;
      const body = new Promise(resolve => { respond = resolve; });
      const index = routes.length;
      routes.push({ fulfill: ({ json }) => respond(json) });
      waiting.get(index)?.();
      return route.fulfill({ json: await body });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: [] });
    return route.continue();
  });
  const snapshot = (version, sessionId = 'test-local-sse') => ({ ok: true, test: true, sessionId, updatedAt: version,
    lesson: { title: version, nodes: [{ id: 'a', label: 'A', step: 1, diagram: 'a' }, { id: 'b', label: 'B', step: 2, diagram: 'b' }],
      edges: [], diagrams: [{ id: 'a', title: '图 A' }, { id: 'b', title: '图 B' }],
      steps: [{ id: 1, title: '第一步', focus: ['a'], narration: '导语一' },
        { id: 2, title: '第二步', focus: ['b'], narration: '导语二', points: [{ id: 'p', title: '子点', text: '子点正文', focus: ['b'] }] }] } });
  const request = async index => {
    if (!routes[index]) await new Promise(resolve => waiting.set(index, resolve));
    return routes[index];
  };
  const title = version => page.waitForFunction(version => document.querySelector('.dl-pr-bar')?.getAttribute('aria-description') === version, version);
  const emit = type => page.evaluate(type => window.__sse.at(-1).dispatchEvent(new Event(type)), type);
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  await request(0);
  await emit('open');
  await routes[0].fulfill({ json: snapshot('obsolete-first-fetch') });
  await request(1);
  assert.equal(await page.locator('.dl-pr-bar[aria-description]').count(), 0, 'open invalidates the pre-subscription response in real applySession');
  await routes[1].fulfill({ json: snapshot('caught-up') }); await title('caught-up');
  await page.waitForFunction(() => window.__dlApi?.getSceneElements().some(el => el.id === 'a'));
  // 2026-11-10：目录和讲解合成一列，别的步的子点要先点开那一步。
  await pickToc(page,2,'p');
  await waitNarration(page);
  await cameraSettled(page);
  const at = await canvasPoint(page);
  await page.evaluate(async ({ x, y }) => {
    const { deckPanCamera } = await import('/src/lib/deckPan.ts');
    const api = window.__dlApi;
    let tick, time = 0;
    deckPanCamera(api, { dx: 90, dy: 0 }, { raf: cb => { tick = cb; }, now: () => time, reduceMotion: false });
    document.elementFromPoint(x, y).addEventListener('wheel', () => {
      const before = api.getAppState().scrollX;
      time += 32; tick();
      window.__oldPanWrote = api.getAppState().scrollX !== before;
    }, { capture: true, once: true });
  }, at);
  await page.mouse.move(at.x, at.y); await page.keyboard.down('Control');
  await page.mouse.wheel(0, -80); await page.keyboard.up('Control');
  await page.waitForFunction(() => typeof window.__oldPanWrote === 'boolean');
  const oldPanWrote = await page.evaluate(() => window.__oldPanWrote);
  await cameraSettled(page);
  // Set a manual camera and preserve the active reading position on live updates.
  await page.evaluate(() => window.__dlApi.updateScene({ appState: { scrollX: 123, scrollY: 234, zoom: { value: 0.9 } } }));
  const state = () => page.evaluate(() => {
    const s = window.__dlApi.getAppState();
    return { camera: [s.scrollX, s.scrollY, s.zoom.value], diagram: window.__dlDiag.current,
      point: document.querySelector('.dl-pr-card')?.dataset.point, step: document.querySelector('.dl-pr-card')?.dataset.step };
  });
  const before = await state();
  assert.equal(before.point, 'p'); assert.equal(before.step, '2'); assert.equal(before.diagram, 'b');
  await emit('lesson-updated'); await request(2);
  await emit('lesson-updated'); await emit('lesson-updated');
  await routes[2].fulfill({ json: snapshot('obsolete-burst') }); await request(3);
  assert.equal(await page.locator('.dl-pr-bar').getAttribute('aria-description'), 'caught-up', 'superseded refresh does not apply');
  await routes[3].fulfill({ json: snapshot('latest-burst') }); await title('latest-burst');
  assert.equal(routes.length, 4, 'duplicate events coalesce into one trailing fetch');
  await cameraSettled(page);
  assert.deepEqual(await state(), before, 'live snapshot preserves step, point, hand-selected diagram and camera');
  // No lesson-updated notification: open alone must fetch a disconnected edit.
  await emit('open'); await request(4);
  await routes[4].fulfill({ json: snapshot('after-reconnect') }); await title('after-reconnect');
  // A current-session change supersedes an older in-flight response.
  await emit('lesson-updated'); await request(5);
  await emit('lesson-updated');
  await routes[5].fulfill({ json: snapshot('old-session') }); await request(6);
  assert.equal(await page.locator('.dl-pr-bar').getAttribute('aria-description'), 'after-reconnect');
  await routes[6].fulfill({ json: snapshot('new-session', 'test-new-current') }); await title('new-session');
  const deck = snapshot('deck-ready', 'test-new-current');
  const points = deck.lesson.steps[1].points;
  for (const id of ['p', 'removed', 'last']) {
    const point = { id, title: id, focus: ['b'], text: '一段足以滚动的正文。'.repeat(160) };
    if (id === 'p') points[0] = point;
    else points.push(point);
  }
  await emit('lesson-updated'); await (await request(7)).fulfill({ json: deck }); await title('deck-ready');
  await pickToc(page, 2, 'p'); await waitNarration(page);
  const body = page.locator('.dl-pr-body');
  // Hold the actual reader timeout while a real SSE update commits. rAF and all
  // other timers keep running. Record clearTimeout as well as the final position.
  await page.evaluate(() => {
    const schedule = window.setTimeout.bind(window), clear = window.clearTimeout.bind(window);
    window.__holdReaderDelay = 140;
    window.setTimeout = (fn, delay, ...args) => {
      if (delay !== window.__holdReaderDelay) return schedule(fn, delay, ...args);
      const timer = { id: schedule(() => {}, 0), cleared: false, fire: () => fn(...args) };
      window.__readerTimer = timer; window.__holdReaderDelay = null;
      return timer.id;
    };
    window.clearTimeout = id => {
      if (window.__readerTimer?.id === id) window.__readerTimer.cleared = true;
      clear(id);
    };
  });
  await body.evaluate(el => {
    const target = el.querySelector('[data-point="removed"]');
    el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top;
    el.dispatchEvent(new Event('scroll'));
    // An update need not cause another reader scroll before the queued callback.
    const hold = event => event.stopImmediatePropagation();
    el.addEventListener('scroll', hold, true);
    window.__releaseReaderScroll = () => el.removeEventListener('scroll', hold, true);
  });
  assert.ok(await page.evaluate(() => !!window.__readerTimer && !window.__readerTimer.cleared), '真实滚动已排队');
  const revised = structuredClone(deck);
  revised.lesson.steps[1].points.splice(1, 1);
  revised.updatedAt = revised.lesson.title = 'deck-revised';
  const cameraBefore = (await state()).camera;
  await emit('lesson-updated'); await (await request(8)).fulfill({ json: revised }); await title('deck-revised');
  assert.equal(await body.locator('[data-point="removed"]').count(), 0);
  const cleared = await page.evaluate(() => { const timer = window.__readerTimer; timer.fire(); return timer.cleared; });
  await cameraSettled(page);
  const afterDeletion = await state();
  await page.evaluate(() => window.__releaseReaderScroll());
  // Open the deck from another step so the glide check has its own starting position.
  await pickToc(page, 1); await pickToc(page, 2, 'p');
  await waitNarration(page);
  await body.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await uiSettled(page);
  await page.evaluate(() => { window.__readerTimer = null; window.__holdReaderDelay = 1520; });
  await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => !!window.__readerTimer);
  await page.keyboard.press('Escape');
  await page.locator('.dl-pr-card').waitFor({ state: 'detached' });
  const glideCleared = await page.evaluate(() => window.__readerTimer.cleared);
  assert.deepEqual({ oldPanWrote, point: afterDeletion.point, camera: afterDeletion.camera, cleared, glideCleared },
    { oldPanWrote: false, point: 'p', camera: cameraBefore, cleared: true, glideCleared: true },
    '手势接管取消旧镜头，删除待选段落保留当前子点与镜头，替换内容和关卡片分别清理计时器');
  assert.deepEqual(errors, []);
  console.log('PASS real App local SSE: subscribe race, coalescing, reconnect, current-session switch; step/point/manual diagram/camera preserved');
} finally {
  await browser?.close(); await server?.close(); await rm(temp, { recursive: true, force: true }); clearTimeout(deadline);
}
