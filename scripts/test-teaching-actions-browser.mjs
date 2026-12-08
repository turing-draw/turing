import { pickToc, waitNarration } from './e2e/helpers.mjs';
// Real App + native EventSource + loopback Node backend and Vite. No cloud/network mocks.
// TEACHING_MATRIX=1 runs the supplemental light/dark/landscape/4x-CPU matrix only.
// Default acceptance stays within the repository's 60-second per-script verify budget.
// Visibility is deliberately injected at document.visibilitychange; this is not real iPad/Safari QA.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { freePort } from './lib/preview.mjs';
import { cameraSettled, sceneStyles } from './e2e/helpers.mjs';
import { createLocalTeachingServer, teachingEvent, waitFor } from './test-teaching-action-endpoint.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';

const matrix = process.env.TEACHING_MATRIX === '1';
const evidence = process.env.TEACHING_OUT ? resolve(process.env.TEACHING_OUT) : null;
if (evidence) await mkdir(evidence, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), 'turing-teaching-browser-'));
const results = [], errors = [], remoteRequests = [], animationEvidence = [];
const fonts = resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts');
let h, vite, browser;
const sourceFiles = ['src/main.tsx', 'src/lib/TeachingActions.tsx', 'src/lib/teaching-actions.mjs', 'src/lib/local-events.mjs', 'src/style.css', 'server/index.mjs', 'server/teaching-revision.mjs', 'server/session-response.mjs', 'vite.config.ts'];
const sourceHash = async () => createHash('sha256').update((await Promise.all(sourceFiles.map(path => readFile(resolve(path), 'utf8')))).join('\n')).digest('hex');
const candidateHash = await sourceHash();
const record = async (name, test, page) => {
  const started = Date.now();
  try { await test(); results.push({ name, ok: true, ms: Date.now() - started }); console.log('PASS', name); }
  catch (error) {
    results.push({ name, ok: false, error: error.stack, ms: Date.now() - started });
    console.error('FAIL', name, error.stack);
    if (page && !page.isClosed()) {
      const diagnostic = await page.evaluate(() => ({ status: document.querySelector('.dl-teaching')?.getAttribute('data-status'),
        title: document.querySelector('.dl-teaching h3')?.textContent, motion: window.__dlMotion?.active(),
        visibility: document.visibilityState, documentIdentity: window.__documentIdentity, wall: Date.now(), monotonic: performance.now() })).catch(() => null);
      console.error('TEACHING_DIAGNOSTIC', JSON.stringify(diagnostic));
    }
    if (evidence && page && !page.isClosed()) await page.screenshot({ path: join(evidence, `FAIL-${name.replace(/[^a-z0-9-]/gi, '_')}.png`) }).catch(() => {});
  }
};
const camera = page => page.evaluate(() => { const s = window.__dlApi.getAppState(); return [s.scrollX, s.scrollY, s.zoom.value]; });
const reading = page => page.evaluate(() => ({
  step: document.querySelector('.dl-pr-card')?.dataset.step,
  point: document.querySelector('.dl-pr-card')?.dataset.point,
  diagram: window.__dlDiag?.current,
  scroll: [...document.querySelectorAll('.dl-toc-list,.dl-pop-scroll,.dl-pr-body')].map(el => [el.className, el.scrollTop]),
}));
const status = (page, wanted) => page.waitForFunction(wanted => document.querySelector('.dl-teaching')?.dataset.status === wanted, wanted, { timeout: 6000 });
const frame = (page, title) => page.waitForFunction(title => document.querySelector('.dl-teaching h3')?.textContent === title, title, { timeout: 6000 });
const stopped = page => page.waitForFunction(() => !window.__dlMotion?.active(), null, { timeout: 6000 });
const close = async page => { await page.evaluate(() => { if (window.__teachingSample) window.__teachingSample.running = false; }); const button = page.getByRole('button', { name: '关闭实时讲解', exact: true }); if (await button.count()) await button.click(); await stopped(page); };
const post = async payload => { const reply = await h.post('/api/teaching-action', payload); assert.equal(reply.status, 202, JSON.stringify(reply)); };
const clickStart = async page => { await status(page, 'ready'); await page.getByRole('button', { name: '开始', exact: true }).click(); };
const readyPage = async (viewport, reducedMotion = 'no-preference', theme = 'light', cpu = 1) => {
  const context = await browser.newContext({ locale: 'zh-CN', viewport, colorScheme: theme, reducedMotion });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      remoteRequests.push(url.origin + url.pathname); return route.abort();
    }
    const font = /^\/__teaching_test_assets\/fonts\/([\w-]+)\/([\w.-]+\.woff2)$/.exec(url.pathname);
    if (font) return route.fulfill({ path: join(fonts, font[1], font[2]), contentType: 'font/woff2' });
    return route.continue();
  });
  const page = await context.newPage(); page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.stack || error.message));
  await page.addInitScript(() => {
    window.EXCALIDRAW_ASSET_PATH = '/__teaching_test_assets/';
    window.__documentIdentity = crypto.randomUUID();
    window.__nativeEventSource = EventSource;
    window.__observedTeachingFrames = [];
    new MutationObserver(() => {
      const title = document.querySelector('.dl-teaching h3')?.textContent;
      if (title && window.__observedTeachingFrames.at(-1) !== title) window.__observedTeachingFrames.push(title);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto(vite.resolvedUrls.local[0], { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  await page.waitForFunction(() => window.__dlApi?.getSceneElements().some(el => el.id === 'send') && document.querySelector('.dl-pr-card'), null, { timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => EventSource === window.__nativeEventSource && /native code/.test(Function.prototype.toString.call(EventSource))), true, 'native browser EventSource is not mocked');
  await waitFor(() => h.streams.size > 0, 'native EventSource server connection');
  // 2026-11-10 批次 1：有课程时默认打开讲解；先回到目录再点子点。
  await pickToc(page,2,'detail');
  await waitNarration(page);
  await cameraSettled(page);
  assert.equal(await page.locator('.app').getAttribute('data-theme'), theme, 'requested light/dark theme is applied');
  if (cpu !== 1) { const cdp = await context.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu }); }
  return { page, context };
};
try {
  process.env.VITE_TURING_MODE = 'local';
  h = await createLocalTeachingServer();
  process.env.BACKEND_PORT = String(h.port);
  vite = await createServer({ configLoader: 'runner', envDir: temp, cacheDir: join(temp, 'vite-cache'),
    server: { host: '127.0.0.1', port: await freePort({}), strictPort: true } });
  await vite.listen();
  const executablePath = process.env.TEACHING_CHROME || (!existsSync(chromium.executablePath()) && existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}) });
  const devices = matrix ? [
    ['PC-dark', { width: 1440, height: 900 }, 'dark', 1],
    ['Pad-landscape-light', { width: 1024, height: 768 }, 'light', 1],
    ['Pad-landscape-dark', { width: 1024, height: 768 }, 'dark', 1],
    ['Pad-portrait-dark', { width: 820, height: 1180 }, 'dark', 1],
    ['PC-CPU4', { width: 1440, height: 900 }, 'light', 4],
    ['Pad-CPU4', { width: 820, height: 1180 }, 'light', 4],
  ] : [['PC', { width: 1440, height: 900 }, 'light', 1], ['Pad', { width: 820, height: 1180 }, 'light', 1]];
  for (const [name, viewport, theme, cpu] of devices) {
    const session = await h.create(`${name} synthetic teaching`);
    const { page, context } = await readyPage(viewport, 'no-preference', theme, cpu);
    const payload = teachingEvent(session, name + '-manual');
    await record(name + '-manual-three-frames-and-close', async () => {
      await page.evaluate(() => {
        for (const scroller of document.querySelectorAll('.dl-toc-list,.dl-pop-scroll,.dl-pr-body')) scroller.scrollTop = Math.min(120, scroller.scrollHeight - scroller.clientHeight);
        window.__dlApi.updateScene({ appState: { scrollX: 173, scrollY: 211, zoom: { value: 0.7 } } });
      });
      await page.waitForFunction(() => { const s = window.__dlApi.getAppState(); return s.scrollX === 173 && s.scrollY === 211 && s.zoom.value === 0.7; });
      const savedCamera = await camera(page), savedReading = await reading(page), beforeStyle = await sceneStyles(page);
      assert.equal(savedReading.step, '2'); assert.equal(savedReading.point, 'detail'); assert.ok(savedReading.scroll.some(([name, top]) => (name.includes('dl-pr-body')) && top > 0), 'visible narration has a nonzero scroll position');
      await post(payload); await status(page, 'ready');
      assert.equal(await page.locator('.dl-teaching h3').count(), 0, 'arrival must not autoplay');
      await page.waitForTimeout(200);
      assert.deepEqual(await camera(page), savedCamera, 'arrival does not move camera');
      await page.evaluate(() => {
        const sample = window.__teachingSample = { running: true, cameras: [], visibleDots: 0 };
        const tick = () => { if (!sample.running) return; const s = window.__dlApi.getAppState(); sample.cameras.push([s.scrollX, s.scrollY, s.zoom.value]);
          sample.visibleDots += (window.__dlMotion?.lastFrame().dots ?? []).filter(p => p.x >= 0 && p.x <= innerWidth && p.y >= 0 && p.y <= innerHeight).length; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
      });
      await page.getByRole('button', { name: '开始', exact: true }).click();
      await frame(page, payload.frames[0].title);
      // A real DOM click burst while disabled must not queue another Next.
      await page.locator('.dl-teaching footer button').evaluate(button => { for (let i = 0; i < 8; i++) button.click(); });
      await page.waitForFunction(() => window.__dlMotion?.active() > 0 && window.__dlMotion.lastFrame().dots.length > 0, null, { timeout: 6000 });
      const dots = await page.evaluate(() => window.__dlMotion.lastFrame().dots);
      assert.ok(dots.some(p => p.x >= 0 && p.x <= viewport.width && p.y >= 0 && p.y <= viewport.height), 'arrow dots project visibly inside viewport');
      assert.notDeepEqual(await camera(page), savedCamera, 'teaching camera actually moved');
      assert.notDeepEqual(await sceneStyles(page), beforeStyle, 'teaching changes element highlighting');
      if (evidence) await page.screenshot({ path: join(evidence, `${name}-teaching-arrow.png`) });
      await record(name + '-teaching-content-unobscured', async () => {
        const overlaps = await page.evaluate(() => {
          const obstructors = [...document.querySelectorAll('.dl-note-toolbar,.dl-zoom')].map(el => ({ name: el.className, rect: el.getBoundingClientRect() }));
          return [...document.querySelectorAll('.dl-teaching h3,.dl-teaching-body p,.dl-teaching footer span,.dl-teaching button')].flatMap(el => {
            const a = el.getBoundingClientRect();
            return obstructors.filter(({ rect: b }) => b.width > 0 && b.height > 0 && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)
              .map(b => ({ content: el.textContent, obstruction: b.name }));
          });
        });
        assert.deepEqual(overlaps, [], 'teaching text, progress and controls must not overlap fixed toolbars');
      }, page);
      await status(page, 'ready'); await stopped(page);
      const animation = await page.evaluate(() => { const s = window.__teachingSample; s.running = false; return { cameraMoveFrames: new Set(s.cameras.map(v => v.join('|'))).size, visibleDots: s.visibleDots }; });
      assert.ok(animation.cameraMoveFrames > 1, 'camera interpolates across multiple frames'); assert.ok(animation.visibleDots > 0); animationEvidence.push({ device: name, viewport, theme, cpu, ...animation });
      await page.waitForTimeout(180);
      assert.equal(await page.locator('.dl-teaching h3').textContent(), payload.frames[0].title, 'busy clicks and completion do not advance');
      await record(name + '-unrelated-and-identical-snapshots-preserve-teaching', async () => {
        const before = await camera(page), beforeReading = await reading(page);
        for (const sessionId of ['other-synthetic-session', session.sessionId]) {
          const fetched = page.waitForResponse(response => new URL(response.url()).pathname === '/api/session/current');
          h.sessionApi.broadcast('lesson-updated', { sessionId });
          const response = await fetched; assert.equal(response.status(), 200); await response.finished();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await page.locator('.dl-teaching').getAttribute('data-status'), 'ready', 'identical snapshot does not cancel the queue');
          assert.equal(await page.locator('.dl-teaching h3').textContent(), payload.frames[0].title);
          assert.equal(await page.locator('.dl-teaching').getByRole('button', { name: '下一步', exact: true }).isDisabled(), false);
          assert.deepEqual(await camera(page), before); assert.deepEqual(await reading(page), beforeReading);
        }
      }, page);
      await post(payload); // duplicate crosses the actual SSE transport again
      await page.locator('.dl-teaching').getByRole('button', { name: '下一步', exact: true }).click();
      await frame(page, payload.frames[1].title); await status(page, 'ready'); await stopped(page);
      assert.equal(await page.evaluate(() => window.__dlMotion.lastFrame().dots.length), 0, 'demo:[] does not inherit arrows');
      assert.equal(await page.locator('.dl-edge-flow-dash').count(), 0, '实时空 demo 也清除常驻动线');
      assert.equal(await page.locator('.dl-teaching-body').getByText(payload.frames[1].text, { exact: true }).count(), 1);
      assert.doesNotMatch(await page.locator('.dl-pr-card').textContent(), new RegExp(payload.frames[1].text), '阅读卡不重复实时正文');
      await page.waitForTimeout(180);
      assert.equal(await page.locator('.dl-teaching h3').textContent(), payload.frames[1].title, 'empty demo retains manual continuation');
      await page.locator('.dl-teaching').getByRole('button', { name: '下一步', exact: true }).click();
      await frame(page, payload.frames[2].title); await status(page, 'done'); await stopped(page);
      assert.equal(await page.locator('.dl-teaching footer button').isDisabled(), true, 'duplicate event did not append another batch');
      assert.deepEqual(await page.evaluate(() => window.__observedTeachingFrames), payload.frames.map(f => f.title), 'exact ordered frames, once each');
      await close(page); await cameraSettled(page);
      assert.deepEqual(await camera(page), savedCamera, 'close restores original camera');
      assert.deepEqual(await reading(page), savedReading, 'close restores reading step, point, selected diagram and scroll');
      if (evidence) await page.screenshot({ path: join(evidence, `${name}-restored.png`) });
    }, page);
    await close(page);
    if (!matrix) {
    await record(name + '-navigation-cancels-and-late-callback-stops', async () => {
      await post(teachingEvent(session, name + '-navigate')); await clickStart(page);
      await frame(page, payload.frames[0].title);
      await page.getByRole('tab', { name: '另一张图', exact: true }).click();
      await status(page, 'cancelled'); await stopped(page); await cameraSettled(page);
      assert.equal(await page.evaluate(() => window.__dlDiag.current), 'other');
      const after = await camera(page);
      await page.waitForTimeout(900);
      assert.deepEqual(await camera(page), after, 'late callback cannot move the new diagram');
      assert.equal(await page.evaluate(() => window.__dlMotion.active()), 0);
      await page.getByRole('tab', { name: '主图', exact: true }).click(); await close(page);
    }, page);
    await record(name + '-close-during-motion-and-escape', async () => {
      await close(page); await cameraSettled(page);
      await page.evaluate(() => window.__dlApi.updateScene({ appState: { scrollX: 187, scrollY: 223, zoom: { value: 0.7 } } }));
      await page.waitForFunction(() => { const s = window.__dlApi.getAppState(); return s.scrollX === 187 && s.scrollY === 223 && s.zoom.value === 0.7; });
      const before = await camera(page), beforeReading = await reading(page);
      await post(teachingEvent(session, name + '-close-busy')); await clickStart(page);
      await page.waitForFunction(() => window.__dlMotion?.active() > 0);
      await close(page); await cameraSettled(page);
      assert.deepEqual(await camera(page), before); assert.deepEqual(await reading(page), beforeReading);
      const restored = await camera(page); await page.waitForTimeout(700);
      assert.deepEqual(await camera(page), restored, 'late motion completion after close cannot move camera');
      await post(teachingEvent(session, name + '-escape')); await clickStart(page);
      await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.dl-teaching'));
      await stopped(page); await cameraSettled(page);
      assert.deepEqual(await camera(page), before, 'Escape restores original camera');
    }, page);
    }
    await context.close();
  }
  if (!matrix) {
  const session = await h.create('Cancellation synthetic course');
  const { page, context } = await readyPage({ width: 1440, height: 900 });
  await record('course-revision-replacement-cancels', async () => {
    await post(teachingEvent(session, 'replace-course')); await clickStart(page);
    session.title = session.lesson.title = 'Updated synthetic revision'; await h.sessionApi.saveSession(session); await h.refreshRevision(session);
    h.sessionApi.broadcast('lesson-updated', { sessionId: session.sessionId });
    await page.waitForFunction(() => document.querySelector('.dl-pr-bar')?.getAttribute('aria-description') === 'Updated synthetic revision');
    await status(page, 'cancelled'); await stopped(page);
    await close(page);
  }, page);
  await record('body-only-same-updatedAt-cancels-obsolete-action', async () => {
    const obsolete = teachingEvent(session, 'body-only-obsolete');
    await post(obsolete); await clickStart(page);
    const updatedAt = session.updatedAt, oldRevision = session.courseRevision;
    session.lesson.steps[1].points[0].text += ' Body-only browser edit.';
    await h.writeBodyOnly(session); const snapshot = await h.refreshRevision(session);
    assert.equal(snapshot.updatedAt, updatedAt); assert.notEqual(snapshot.courseRevision, oldRevision);
    h.sessionApi.broadcast('lesson-updated', { sessionId: session.sessionId });
    await status(page, 'cancelled'); await stopped(page);
    assert.equal((await h.post('/api/teaching-action', obsolete)).status, 409);
    await close(page); await post(teachingEvent(session, 'body-only-new')); await status(page, 'ready');
    assert.equal(await page.getByRole('button', { name: '开始', exact: true }).count(), 1);
    await close(page);
  }, page);
  await record('hidden-visibility-cancels-no-late-motion', async () => {
    await post(teachingEvent(session, 'hide')); await clickStart(page);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
    await status(page, 'cancelled'); await stopped(page); await cameraSettled(page);
    const after = await camera(page); await post(teachingEvent(session, 'arrived-hidden')); await page.waitForTimeout(900);
    assert.deepEqual(await camera(page), after); assert.equal(await page.evaluate(() => window.__dlMotion.active()), 0);
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
    assert.equal(await page.getByRole('button', { name: '开始', exact: true }).count(), 0, 'hidden arrivals are not queued for later replay');
    await close(page);
  }, page);
  await record('disconnect-cancels-reconnect-catches-up-without-replay', async () => {
    const documentIdentity = await page.evaluate(() => window.__documentIdentity);
    await post(teachingEvent(session, 'disconnect')); await clickStart(page);
    await h.stop(); await status(page, 'cancelled'); await stopped(page);
    session.title = session.lesson.title = 'Offline update caught up'; await h.sessionApi.saveSession(session);
    await h.restart(); await h.refreshRevision(session);
    assert.equal(h.streams.size, 0, 'publish a valid new-revision action before the viewer reconnects');
    await post(teachingEvent(session, 'missed-offline'));
    await page.waitForFunction(() => document.querySelector('.dl-pr-bar')?.getAttribute('aria-description') === 'Offline update caught up', null, { timeout: 8000 });
    await stopped(page);
    assert.equal(await page.evaluate(() => window.__documentIdentity), documentIdentity, 'reconnect catches up without page reload');
    assert.equal(await page.locator('.dl-teaching h3').count(), 0, 'reconnect did not replay cancelled or offline action');
    await close(page);
    await post(teachingEvent(session, 'after-reconnect')); await status(page, 'ready');
    assert.equal(await page.getByRole('button', { name: '开始', exact: true }).count(), 1, 'new action works after native reconnect');
    await close(page);
  }, page);
  if (!h.server.listening) await h.restart();
  await h.refreshRevision(session);
  await context.close();
  const switched = await readyPage({ width: 1440, height: 900 });
  await record('new-session-cancels-current-action', async () => {
    await post(teachingEvent(session, 'session-change')); await clickStart(switched.page);
    const next = await h.create('New session synthetic'); h.sessionApi.broadcast('lesson-updated', { sessionId: next.sessionId });
    await switched.page.waitForFunction(() => document.querySelector('.dl-pr-bar')?.getAttribute('aria-description') === 'New session synthetic');
    await status(switched.page, 'cancelled'); await stopped(switched.page); await close(switched.page);
  }, switched.page);
  await switched.context.close();
  const reducedSession = await h.create('Reduced motion synthetic');
  const reduced = await readyPage({ width: 820, height: 1180 }, 'reduce', 'dark');
  await record('reduced-motion-empty-demo-retains-manual-next', async () => {
    const payload = teachingEvent(reducedSession, 'reduce');
    await post(payload); await clickStart(reduced.page); await frame(reduced.page, payload.frames[0].title); await status(reduced.page, 'ready');
    await stopped(reduced.page); await reduced.page.waitForTimeout(180);
    assert.equal(await reduced.page.locator('.dl-teaching h3').textContent(), payload.frames[0].title);
    await reduced.page.locator('.dl-teaching').getByRole('button', { name: '下一步', exact: true }).click();
    await frame(reduced.page, payload.frames[1].title); await status(reduced.page, 'ready'); await stopped(reduced.page);
    await reduced.page.waitForTimeout(180);
    assert.equal(await reduced.page.locator('.dl-teaching h3').textContent(), payload.frames[1].title);
    assert.equal(await reduced.page.locator('.dl-teaching footer button').isDisabled(), false);
    await close(reduced.page);
  }, reduced.page);
  await reduced.context.close();
  }
  await record('candidate-did-not-change-during-browser-run', async () => { assert.equal(await sourceHash(), candidateHash, 'source changes invalidate browser evidence'); });
  await record('no-page-errors-or-remote-browser-requests', async () => { assert.deepEqual(errors, []); assert.deepEqual(remoteRequests, []); });
} finally {
  await browser?.close(); await vite?.close(); await h?.close(); await rm(temp, { recursive: true, force: true });
  if (evidence) await writeFile(join(evidence, matrix ? 'browser-matrix-results.json' : 'browser-results.json'), JSON.stringify({ mode: matrix ? 'matrix' : 'acceptance', candidateHash, sourceFiles, results, errors, remoteRequests, animationEvidence, limitations: ['Chromium synthetic PC/Pad, not real iPad Safari', 'visibilitychange is controlled document visibility injection; native EventSource and HTTP are real'] }, null, 2));
}
const failed = results.filter(result => !result.ok);
console.log(`Teaching-action browser ${matrix ? 'matrix' : 'acceptance'}: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
