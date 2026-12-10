// Browser regression: the real badge remains sharp when the canvas reaches 300%.
// PORT_RANGE=... node scripts/test-parallel-zoom.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { precomputeLayouts } from '../server/layout-precompute.mjs';
import { validateLesson } from '../src/lib/lesson.mjs';
import { freePort } from './lib/preview.mjs';
import { eventloopFixture } from './fixtures/eventloop-await.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';

// Bound standalone runs as well as runs launched by verify.
const deadline = setTimeout(() => { console.error('FAIL test-parallel-zoom: 超过 60 秒'); process.exit(1); }, 60_000);
const port = await freePort();
const temp = await mkdtemp(join(tmpdir(), 'dl-parallel-zoom-'));
const output = resolve(process.env.PARALLEL_SHOTS_DIR || join(temp, 'parallel-badge'));
const loopOutput = resolve(process.env.EVENTLOOP_SHOTS_DIR || join(temp, 'eventloop-await'));
const pyCheck = spawnSync('python3', ['-c', 'import PIL, numpy'], { encoding: 'utf8' });
if (pyCheck.status !== 0) {
  throw new Error(`test-parallel-zoom 缺少 Python 依赖 Pillow/numpy，请先安装：python3 -m pip install -r scripts/requirements-test.txt\n${pyCheck.stderr}`);
}
const fonts = resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts');
const lesson = structuredClone(eventloopFixture.lesson);
lesson.nodes.push({ id: 'work', label: '线程池处理请求', step: 1 }, { id: 'other', label: '其他任务', step: 1 });
lesson.groups.push({ id: 'pool', label: '工作线程池', children: ['work', 'other'], color: 'violet',
  parallel: { kind: 'pool', n: 8 }, step: 1 });
const fixture = { ...eventloopFixture, sessionId: 'parallel-zoom-test', lesson,
  layouts: await precomputeLayouts(validateLesson(lesson)) };
let server, browser;
try {
  // Runner and a temporary cache keep the shared node_modules tree read-only.
  server = await createServer({ configLoader: 'runner', envDir: temp, cacheDir: join(temp, 'vite-cache'),
    server: { host: '127.0.0.1', port, strictPort: true } });
  await server.listen();
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(() => { window.EXCALIDRAW_ASSET_PATH = '/__parallel_test_assets/'; });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1') return route.abort();
    const font = /^\/__parallel_test_assets\/fonts\/([\w-]+)\/([\w.-]+\.woff2)$/.exec(url.pathname);
    if (font) return route.fulfill({ path: join(fonts, font[1], font[2]), contentType: 'font/woff2' });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/events') return route.fulfill({ status: 204 });
    if (url.pathname === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } });
    if (url.pathname === '/api/sessions') return route.fulfill({ json: [] });
    return route.fulfill({ json: fixture });
  });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  await page.waitForFunction(() => ['pool', 'event-loop', 'finish'].every(owner =>
    window.__dlApi?.getSceneElements().some(el => el.customData?.dlParallelOf === owner && el.type === 'text')),
  null, { timeout: 45000 });
  const loadedFonts = await page.evaluate(async () => {
    const faces = await document.fonts.load('12px Excalifont', '×8await');
    await document.fonts.ready;
    return faces.filter(face => face.family === 'Excalifont' && face.status === 'loaded').length;
  });
  assert.ok(loadedFonts > 0, '从本地资源加载角标使用的 Excalifont 字体');

  // Check actual browser text measurements, not just the Node test's font stub.
  const geometry = await page.evaluate(() => {
    const scene = window.__dlApi.getSceneElements(), problems = [];
    const overlap = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    for (const owner of ['event-loop', 'finish']) {
      const marks = scene.filter(el => el.customData?.dlParallelOf === owner);
      const box = marks.find(el => el.type === 'rectangle' && el.id.includes('_badge'));
      if (!box || marks.length !== 4 || !marks.some(el => el.type === 'text' && el.text === 'await')) {
        problems.push(`${owner} 缺少完整 await 角标`); continue;
      }
      if (!marks.every(el => window.__dlDirectDraw?.(el))) problems.push(`${owner} 含非矢量直绘元素`);
      for (const el of scene.filter(el => !el.customData?.dlDecor && el.type === 'text')) {
        if (overlap(box, el)) problems.push(`${owner} 压住文字 ${el.id}`);
      }
      for (const line of scene.filter(el => !el.customData?.dlDecor && (el.type === 'arrow' || el.type === 'line'))) {
        const xs = line.points.map(p => line.x + p[0]), ys = line.points.map(p => line.y + p[1]);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        const pts = line.points.map(([x, y]) => ({ x: cx + (line.x + x - cx) * Math.cos(line.angle) - (line.y + y - cy) * Math.sin(line.angle),
          y: cy + (line.x + x - cx) * Math.sin(line.angle) + (line.y + y - cy) * Math.cos(line.angle) }));
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i], pad = line.strokeWidth / 2 + 4;
          const bounds = { x: Math.min(a.x, b.x) - pad, y: Math.min(a.y, b.y) - pad,
            width: Math.abs(a.x - b.x) + 2 * pad, height: Math.abs(a.y - b.y) + 2 * pad };
          if (overlap(box, bounds)) problems.push(`${owner} 压住连线 ${line.id}`);
        }
      }
    }
    return problems;
  });
  assert.deepEqual(geometry, [], '浏览器里的标题、文字和连线包围盒避让');

  for (const [owner, expected, directory] of [['pool', '×8', output], ['event-loop', 'await', loopOutput]]) {
    // Populate the old 100% cache before simulating a zoom gesture.
    await page.evaluate(owner => {
      const api = window.__dlApi, state = api.getAppState();
      const el = api.getSceneElements().find(item => item.customData?.dlParallelOf === owner && item.type === 'text');
      api.updateScene({ appState: { zoom: { value: 1 }, shouldCacheIgnoreZoom: false,
        scrollX: state.width / 2 - (el.x + el.width / 2), scrollY: state.height / 2 - (el.y + el.height / 2) } });
    }, owner);
    await page.waitForTimeout(500);
    const text = await page.evaluate(owner => {
      const api = window.__dlApi;
      const el = api.getSceneElements().find(item => item.customData?.dlParallelOf === owner && item.type === 'text');
      const state = api.getAppState(), zoom = 3;
      api.updateScene({ appState: { zoom: { value: zoom }, shouldCacheIgnoreZoom: true, scrollX: state.width / (2 * zoom) - (el.x + el.width / 2),
        scrollY: state.height / (2 * zoom) - (el.y + el.height / 2) } });
      return { type: el.type, text: el.text, direct: window.__dlDirectDraw?.(el) };
    }, owner);
    assert.deepEqual(text, { type: 'text', text: expected, direct: true }, `${owner} 徽标文字是直绘矢量文字`);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const crop = await page.evaluate(owner => {
      const api = window.__dlApi, state = api.getAppState();
      const el = api.getSceneElements().find(item => item.customData?.dlParallelOf === owner && item.type === 'text');
      const bg = api.getSceneElements().find(item => item.customData?.dlParallelOf === owner
        && (item.type === 'rectangle' || item.type === 'ellipse') && item.id.includes('_badge'));
      const zoom = state.zoom.value;
      const project = e => ({ x: (e.x + state.scrollX) * zoom + state.offsetLeft, y: (e.y + state.scrollY) * zoom + state.offsetTop,
        width: e.width * zoom, height: e.height * zoom });
      return { zoom, ignoreZoom: state.shouldCacheIgnoreZoom, text: project(el), badge: project(bg) };
    }, owner);
    assert.ok(crop.zoom >= 3, '实际画布缩放至少 300%');
    assert.equal(crop.ignoreZoom, true, '测量缩放过程中复用旧缓存的画面');
    const clipFor = box => ({ x: Math.floor(box.x - 2), y: Math.floor(box.y - 2), width: Math.ceil(box.width + 4), height: Math.ceil(box.height + 4) });
    const clip = clipFor(crop.text);
    assert.ok(clip.x >= 0 && clip.y >= 0 && clip.x + clip.width < 1180 && clip.y + clip.height < 820, '文字位于截图区域');
    await page.screenshot({ path: join(temp, 'native.png'), clip });
    await mkdir(directory, { recursive: true });
    if (owner === 'event-loop') await page.screenshot({ path: join(directory, 'zoom-300-badge.png'), clip: clipFor(crop.badge) });
    // Same zoom and viewport, forced fresh redraw: this is the zoom-sharp reference.
    await page.evaluate(() => {
      const api = window.__dlApi, state = api.getAppState();
      api.updateScene({ appState: { shouldCacheIgnoreZoom: false, zoom: { value: state.zoom.value + 0.000001 } } });
    });
    await page.waitForTimeout(900);
    await page.screenshot({ path: join(temp, 'reference.png'), clip });
    const blur = spawnSync('python3', ['-c', 'from PIL import Image, ImageFilter; import sys; Image.open(sys.argv[1]).filter(ImageFilter.GaussianBlur(2)).save(sys.argv[2])',
      join(temp, 'reference.png'), join(temp, 'blurred.png')], { encoding: 'utf8' });
    assert.equal(blur.status, 0, blur.stderr);
    const measured = spawnSync('python3', ['scripts/sharpness.py', temp], { encoding: 'utf8' });
    assert.equal(measured.status, 0, measured.stderr);
    const values = JSON.parse(measured.stdout), ratio = values['native.png'] / values['reference.png'];
    assert.ok(values['reference.png'] > 30, `参考图需要实际文字边缘：${JSON.stringify(values)}`);
    assert.ok(values['native.png'] >= values['blurred.png'] * 1.5, `文字边缘应明显强于模糊图：${JSON.stringify(values)}`);
    assert.ok(ratio >= 0.9, `缩放帧清晰度应达到重绘参考的 90%：${JSON.stringify(values)}`);
    await copyFile(join(temp, 'native.png'), join(directory, 'zoom-300.png'));
    await copyFile(join(temp, 'reference.png'), join(directory, 'zoom-300-reference.png'));
    console.log(`test-parallel-zoom ${owner} OK：300%，Laplacian ${values['native.png']} / 参考 ${values['reference.png']}，比例 ${ratio.toFixed(2)}；截图 ${directory}`);
  }
  assert.deepEqual(errors, []);
  await context.close();
} finally {
  await browser?.close();
  await server?.close();
  await rm(temp, { recursive: true, force: true });
  clearTimeout(deadline);
}
