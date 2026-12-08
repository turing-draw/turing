// 官网嵌入回归（11-13 22:00）：宿主页 iframe loading=lazy、离视口 2500px 时浏览器提前加载，跨源 iframe 在屏外不出渲染帧；
// 滚到可见后第一张讲解卡必须贴着它的锚点（作者框），且和一开始就可见的同尺寸 iframe 位置一致，不能停在左下角。
// 本地构建（dist-stream）+ 跨源宿主页；不连外网、不读凭据、不部署。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from 'playwright';
import { cameraSettled } from './e2e/helpers.mjs';
import { buildStreamPreview } from './build-stream-preview.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
import { routeLocalHost } from './lib/local-host-route.mjs';

const deadline = setTimeout(() => { console.error('FAIL embed lazy card: 55s deadline'); process.exit(1); }, 55000);
const DEMO = 'demo.turing.cztcode.com';
const errors = [];
let browser, app, host;
const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)));
try {
  const streamDirectory = await buildStreamPreview();
  app = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const font = /^\/test-fonts\/fonts\/([\w-]+)\/([\w.-]+\.woff2)$/.exec(path);
    const file = font ? resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts', font[1], font[2]) : resolve(streamDirectory, path === '/' ? 'index.html' : '.' + path);
    if (!font && !file.startsWith(resolve(streamDirectory) + '/')) { res.writeHead(404); res.end(); return; }
    try { const body = await readFile(file); res.writeHead(200, { 'content-type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' })[extname(file)] ?? 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  const appPort = await listen(app);
  host = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const gap = Number(url.searchParams.get('gap') ?? 0);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // 和官网报告的复现页一致：先 gap px 空白，再放 loading=lazy 的 1440×900 iframe。
    res.end(`<!doctype html><meta charset=utf-8><style>body{margin:0}iframe{border:0;display:block}</style><div style="height:${gap}px"></div>` +
      `<iframe id=f loading=lazy src="${url.searchParams.get('src')}" style="width:1440px;height:900px"></iframe><div style="height:600px"></div>`);
  });
  const hostPort = await listen(host);
  browser = await chromium.launch();
  const open = async (gap, src) => {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1480, height: 960 } });
    await routeLocalHost(context, DEMO, appPort);
    await context.addInitScript(() => { window.EXCALIDRAW_ASSET_PATH = '/test-fonts/'; });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${hostPort}/?gap=${gap}&src=${encodeURIComponent(src)}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    return { page, context };
  };
  // 卡片相对 iframe 的位置、锚点（作者 anchor）屏幕框、两者间距。
  const measure = frame => frame.evaluate(() => {
    const card = document.querySelector('.dl-pr-card'), wrap = document.querySelector('.canvas-wrap');
    if (!card || !wrap) return null;
    const c = card.getBoundingClientRect(), w = wrap.getBoundingClientRect();
    const s = window.__dlApi.getAppState(), z = Number(s.zoom.value);
    const ids = new Set(window.__dlDeckFocus ?? []);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of window.__dlApi.getSceneElements()) if (ids.has(el.id)) {
      minX = Math.min(minX, el.x); minY = Math.min(minY, el.y); maxX = Math.max(maxX, el.x + el.width); maxY = Math.max(maxY, el.y + el.height);
    }
    const a = { x: (minX + s.scrollX) * z + s.offsetLeft, y: (minY + s.scrollY) * z + s.offsetTop, width: (maxX - minX) * z, height: (maxY - minY) * z };
    const gap = Math.hypot(Math.max(0, c.left - (a.x + a.width), a.x - c.right), Math.max(0, c.top - (a.y + a.height), a.y - c.bottom));
    return { card: { x: Math.round(c.left - w.left), y: Math.round(c.top - w.top), w: Math.round(c.width), h: Math.round(c.height) }, anchor: a, gap: Math.round(gap),
      side: card.dataset.side, cam: [Math.round(s.scrollX), Math.round(s.scrollY), +z.toFixed(3)], step: card.dataset.step, point: card.dataset.point, };
  });
  const settledCard = async page => {
    const frame = await (await page.waitForSelector('#f', { state: 'attached' })).contentFrame();
    await frame.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.point, null, { timeout: 20000 });
    await cameraSettled(frame);
    await page.waitForTimeout(600);
    return { frame, m: await measure(frame) };
  };

  // 默认起点（第 1 步第 1 个子点）和官网现在用的嵌入起点 ?step=8&point=1。
  for (const query of ['', '&step=8&point=1']) {
    const src = `http://${DEMO}:${appPort}/?embed=1&theme=light&lang=zh${query}`;
    // 对照：iframe 一开始就在视口里。
    const ctl = await open(0, src);
    const control = (await settledCard(ctl.page)).m;
    if (process.env.SHOT_DIR) await ctl.page.screenshot({ path: `${process.env.SHOT_DIR}/control-local${query ? '-step8' : ''}.png` });
    await ctl.context.close();
    // 复现：2500px 空白后的 lazy iframe，等 1.5s 再滚到 iframe，再等 5s。
    const lazy = await open(2500, src);
    // 复现前提：iframe 在屏外已经加载、点开了讲解卡，但不出渲染帧，镜头还停在取景前（默认 0,0,100%）。
    // 用定时轮询（不靠 rAF，屏外 rAF 不跑），前提不满足就明确失败，免得初始化挪到可见后、去掉修复也假通过。
    const early = await (await lazy.page.waitForSelector('#f', { state: 'attached' })).contentFrame();
    await early.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.point && window.__dlApi?.getSceneElements().length > 0, null, { polling: 100, timeout: 20000 })
      .catch(error => { throw new Error(`${query || '默认起点'}: 屏外 lazy iframe 应提前加载并点开讲解卡`, { cause: error }); });
    const unframed = () => early.evaluate(() => { const s = window.__dlApi.getAppState(); return s.scrollX === 0 && s.scrollY === 0 && Number(s.zoom.value) === 1; });
    assert.ok(await unframed(), `${query || '默认起点'}: 复现前提——屏外不出帧，镜头应还没取景`);
    // 屏外停够原判稳窗口（镜头 120ms 不变 + 进入本步 250ms）后再滚到可见，和官网的 1.5s 一致。
    await lazy.page.waitForTimeout(1500);
    assert.ok(await unframed(), `${query || '默认起点'}: 复现前提——屏外 1.5s 后镜头仍未取景`);
    await lazy.page.evaluate(() => document.getElementById('f').scrollIntoView({ block: 'start' }));
    await lazy.page.waitForTimeout(5000);
    const { frame, m: after } = await settledCard(lazy.page);
    if (process.env.SHOT_DIR) await lazy.page.screenshot({ path: `${process.env.SHOT_DIR}/lazy-local${query ? '-step8' : ''}.png` });
    const label = query || '默认起点';
    assert.deepEqual([after.step, after.point], [control.step, control.point], `${label}: 同一个起点子点`);
    assert.deepEqual(after.cam, control.cam, `${label}: 镜头取景一致`);
    assert.ok(Math.abs(after.card.x - control.card.x) <= 8 && Math.abs(after.card.y - control.card.y) <= 8,
      `${label}: 滚到可见后卡片应与一开始就可见的 iframe 一致（贴着作者框），实际 ${JSON.stringify(after.card)}，对照 ${JSON.stringify(control.card)}`);
    assert.ok(after.gap <= control.gap + 8, `${label}: 卡片离高亮 ${after.gap}px，对照 ${control.gap}px`);
    console.log('PASS', label, JSON.stringify(after.card));
    // 修复不改变「切子点时卡片固定、只移镜头」：↓ 换子点后卡片屏幕位置不变。
    await frame.locator('.canvas-wrap').focus();
    await lazy.page.keyboard.press('ArrowDown');
    await frame.waitForFunction(p => document.querySelector('.dl-pr-card')?.dataset.point !== p, after.point);
    await cameraSettled(frame); await lazy.page.waitForTimeout(600);
    const next = await measure(frame);
    if (next.step === after.step) assert.deepEqual([next.card.x, next.card.y], [after.card.x, after.card.y], `${label}: 同一步内切子点卡片不动`);
    console.log('PASS', label, '↓ 切子点', next.step, next.point, next.step === after.step ? '卡片不动' : '(换步)');
    await lazy.context.close();
  }
  assert.deepEqual(errors, []);
  console.log('PASS embed lazy card: 屏外提前加载的 lazy iframe 滚到可见后讲解卡贴着锚点');
} finally {
  clearTimeout(deadline); await browser?.close();
  for (const server of [app, host]) if (server) { server.closeAllConnections(); await new Promise(done => server.close(done)); }
}
