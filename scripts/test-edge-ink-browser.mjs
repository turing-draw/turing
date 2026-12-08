// 夜间流动线 / 运动层：去掉整层 filter，描边在 JS 里做与呼吸灯相同的 invert/hue-rotate。
// 截图对照预变换与旧 filter 的颜色。不连外网、不读凭据、不部署。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { chromium } from 'playwright';
import { createLocalStreamRouter } from '../server/stream-local.mjs';
import { cameraSettled } from './e2e/helpers.mjs';
import { buildStreamPreview } from './build-stream-preview.mjs';
import { darkCanvasInk } from '../src/lib/breathe.ts';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
import { routeLocalHost } from './lib/local-host-route.mjs';

const out = process.env.SHOT_OUT || await mkdtemp(join(tmpdir(), 'edge-ink-shots-'));
await mkdir(out, { recursive: true });

const deadline = setTimeout(() => { console.error('FAIL edge-ink browser: 80s deadline'); process.exit(1); }, 80000);
const DEMO = 'demo.turing.cztcode.com';
const errors = [];
const router = createLocalStreamRouter({ enabled: true });
let browser, app;
try {
  const streamDirectory = await buildStreamPreview();
  app = createServer(async (req, res) => {
    if (await router(req, res)) return;
    const path = new URL(req.url, 'http://x').pathname;
    const font = /^\/test-fonts\/fonts\/([\w-]+)\/([\w.-]+\.woff2)$/.exec(path);
    const file = font ? resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts', font[1], font[2]) : resolve(streamDirectory, path === '/' ? 'index.html' : '.' + path);
    if (!font && !file.startsWith(resolve(streamDirectory) + '/')) { res.writeHead(404); res.end(); return; }
    try { const body = await readFile(file); res.writeHead(200, { 'content-type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' })[extname(file)] ?? 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  const port = await new Promise(done => app.listen(0, '127.0.0.1', () => done(app.address().port)));
  browser = await chromium.launch();
  const self = JSON.parse(await readFile('src/static/turing-self.json', 'utf8'));
  const step = self.lesson.steps[1], point = step.points.find(p => p.focus?.some(id => self.lesson.nodes.some(n => n.id === id)));
  const pointIndex = step.points.indexOf(point) + 1;
  const queryBase = `?step=2&point=${pointIndex}`;

  const open = async (query) => {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    await routeLocalHost(context, DEMO, port);
    await context.addInitScript(() => { window.EXCALIDRAW_ASSET_PATH = '/test-fonts/'; });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(`http://${DEMO}:${port}/${query}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && document.querySelector('.dl-pr-card'));
    await cameraSettled(page);
    await page.waitForFunction(() => document.querySelector('.dl-edge-flow-dash'), null, { timeout: 15000 });
    return { page, context };
  };

  const look = async (page) => page.evaluate(() => {
    const flow = document.querySelector('.dl-edge-flow');
    const motion = document.querySelector('.dl-motion-layer');
    const dash = flow?.querySelector('.dl-edge-flow-dash');
    const cover = flow?.querySelector('.dl-edge-flow-cover');
    const edgeId = dash?.getAttribute('data-edge');
    const el = edgeId && window.__dlApi.getSceneElements().find(e => e.id === edgeId);
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      flowFilter: flow ? getComputedStyle(flow).filter : 'missing',
      motionFilter: motion ? getComputedStyle(motion).filter : 'missing',
      dashStroke: dash?.getAttribute('stroke') || null,
      coverStroke: cover?.getAttribute('stroke') || null,
      sourceStroke: el?.strokeColor || null,
    };
  });

  const luma = async (page, box) => {
    const buf = await page.screenshot({ clip: { x: box.x, y: box.y, width: box.width, height: box.height }, type: 'png' });
    return page.evaluate(async b64 => {
      const img = new Image();
      await new Promise((ok, err) => { img.onload = ok; img.onerror = err; img.src = 'data:image/png;base64,' + b64; });
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
      return { r: r / n, g: g / n, b: b / n };
    }, buf.toString('base64'));
  };

  const { page: light, context: lightCtx } = await open(`${queryBase}&theme=light`);
  const lightLook = await look(light);
  assert.equal(lightLook.flowFilter, 'none', `亮色流动线不应有 filter（${lightLook.flowFilter}）`);
  assert.equal(lightLook.motionFilter, 'none', `亮色运动层不应有 filter（${lightLook.motionFilter}）`);
  assert.equal(lightLook.dashStroke, lightLook.sourceStroke, '亮色虚线描边应等于场景原色');
  await light.screenshot({ path: `${out}/light-flow-breathe.png` });
  await lightCtx.close();
  console.log('PASS 亮色无 filter，描边为原色', lightLook.dashStroke);

  const { page: dark, context: darkCtx } = await open(`${queryBase}&theme=dark`);
  const darkLook = await look(dark);
  assert.equal(darkLook.theme, 'dark');
  assert.equal(darkLook.flowFilter, 'none', `夜间流动线不应再套整层 filter（${darkLook.flowFilter}）`);
  assert.equal(darkLook.motionFilter, 'none', `夜间运动层不应再套整层 filter（${darkLook.motionFilter}）`);
  assert.ok(darkLook.sourceStroke, '应能读到原描边色');
  assert.equal(darkLook.dashStroke, darkCanvasInk(darkLook.sourceStroke), `夜间虚线应为预变换色（得到 ${darkLook.dashStroke}，期望 ${darkCanvasInk(darkLook.sourceStroke)}）`);
  await dark.screenshot({ path: `${out}/dark-flow-breathe.png` });
  console.log('PASS 夜间无 filter，描边预变换', darkLook.sourceStroke, '→', darkLook.dashStroke);

  const clip = await dark.evaluate(() => {
    const dash = document.querySelector('.dl-edge-flow-dash');
    const id = dash.getAttribute('data-edge');
    const el = window.__dlApi.getSceneElements().find(e => e.id === id), st = window.__dlApi.getAppState(), z = st.zoom.value;
    const pts = (el.points || []).map(([x, y]) => [el.x + x, el.y + y]);
    const mid = pts[Math.floor(pts.length / 2)] || pts[0];
    const sx = (mid[0] + st.scrollX) * z + st.offsetLeft, sy = (mid[1] + st.scrollY) * z + st.offsetTop;
    return { x: Math.max(0, Math.floor(sx - 24)), y: Math.max(0, Math.floor(sy - 24)), width: 48, height: 48, source: el.strokeColor };
  });
  const bakedShot = `${out}/dark-baked-clip.png`;
  await dark.screenshot({ clip, path: bakedShot });
  const baked = await luma(dark, clip);
  await dark.evaluate(() => {
    const flow = document.querySelector('.dl-edge-flow');
    for (const el of flow.querySelectorAll('.dl-edge-flow-dash, .dl-edge-flow-cover')) {
      el.setAttribute('data-baked', el.getAttribute('stroke') || '');
      const src = el.getAttribute('data-ink-src');
      if (src) el.setAttribute('stroke', src);
    }
    flow.style.filter = 'invert(93%) hue-rotate(180deg)';
  });
  await dark.waitForTimeout(80);
  const filteredShot = `${out}/dark-filter-clip.png`;
  await dark.screenshot({ clip, path: filteredShot });
  const filtered = await luma(dark, clip);
  const dist = Math.hypot(baked.r - filtered.r, baked.g - filtered.g, baked.b - filtered.b);
  console.log('COMPARE baked', baked, 'filter', filtered, 'delta', dist.toFixed(2));
  assert.ok(dist < 18, `预变换与旧 filter 的平均色差应很小（${dist.toFixed(2)}）`);
  // 还原预变换描边、去掉临时 filter，再拍全页对照
  await dark.evaluate(() => {
    const flow = document.querySelector('.dl-edge-flow');
    flow.style.filter = '';
    for (const el of flow.querySelectorAll('.dl-edge-flow-dash, .dl-edge-flow-cover')) {
      const bakedStroke = el.getAttribute('data-baked');
      if (bakedStroke) el.setAttribute('stroke', bakedStroke);
      el.removeAttribute('data-baked');
    }
  });
  await dark.screenshot({ path: `${out}/dark-flow-breathe-full.png` });
  await darkCtx.close();
  console.log('PASS 夜间预变换与旧 filter 颜色接近');
  if (errors.length) throw new Error('pageerror: ' + errors.join('\n'));
} finally {
  if (browser) await browser.close();
  if (app) await new Promise(done => app.close(done));
  clearTimeout(deadline);
}
console.log('edge-ink browser ok');
