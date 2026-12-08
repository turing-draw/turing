// 嵌入即点开子点（?embed=1 默认第 1 步第 1 个子点；?step=N&point=M）在实际构建的 stream 应用里的两种内容：
// 1) demo 域名的打包自讲解（浏览器保留 demo 域名，测试路由将传输隔离到本机）；
// 2) 实时流：内容晚到，等快照到了再点开；读者换了子点后，实时更新不把人拉回第 1 个子点。
// 3) 讲解卡不显示「本步结论」灰框：嵌入和独立访问都不显示。
// 都在跨源 iframe（另一个本机端口的宿主页）里跑。不连外网、不读凭据、不部署。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from 'playwright';
import { createLocalStreamRouter } from '../server/stream-local.mjs';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { cameraSettled, revealTocPoint } from './e2e/helpers.mjs';
import { buildStreamPreview } from './build-stream-preview.mjs';
import { resolveStart } from '../src/lib/embedParams.mjs';
import { isOverviewPoint } from '../src/lib/lesson.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
import { routeLocalHost } from './lib/local-host-route.mjs';

const deadline = setTimeout(() => { console.error('FAIL embed point browser: 55s deadline'); process.exit(1); }, 55000);
const DEMO = 'demo.turing.cztcode.com';
const errors = [];
const router = createLocalStreamRouter({ enabled: true });
let browser, app, host, reader;
const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)));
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
  const appPort = await listen(app);
  host = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const size = url.searchParams.has('hidden') ? 'width=0 height=0' : url.searchParams.has('short') ? 'width=1280 height=480' : 'width=1280 height=800';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset=utf-8><style>body{margin:0}iframe{border:0;display:block}</style><iframe id=f ${size} src="${url.searchParams.get('src')}"></iframe><div style="height:1500px"></div>`);
  });
  const hostPort = await listen(host);
  browser = await chromium.launch();
  const open = async (src, { hidden = false, short = false } = {}) => {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 860 } });
    await routeLocalHost(context, DEMO, appPort);
    await context.addInitScript(() => { window.EXCALIDRAW_ASSET_PATH = '/test-fonts/'; });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(`http://127.0.0.1:${hostPort}/?src=${encodeURIComponent(src)}${hidden ? '&hidden=1' : ''}${short ? '&short=1' : ''}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    const frame = await (await page.waitForSelector('#f', { state: 'attached' })).contentFrame();
    return { page, frame, context };
  };
  const card = frame => frame.evaluate(() => { const c = document.querySelector('.dl-pr-card'); return c ? { step: c.dataset.step, point: c.dataset.point } : null; });
  const waitCard = (frame, step, point, why) => frame.waitForFunction(([s, p]) => {
    const c = document.querySelector('.dl-pr-card');
    return c && c.dataset.step === s && c.dataset.point === p;
  }, [String(step), point ?? ''], { timeout: 15000 }).catch(error => { throw new Error(why, { cause: error }); });

  // 1) demo：打包的自讲解。
  const self = JSON.parse(await readFile('src/static/turing-self.json', 'utf8'));
  const demoBase = `http://${DEMO}:${appPort}/`;
  for (const [query, start] of [['?embed=1', { step: 1, point: 1 }], ['?embed=1&step=3&point=2', { step: 3, point: 2 }]]) {
    const target = resolveStart(self.lesson.steps, start);
    const { frame, context } = await open(demoBase + query);
    await waitCard(frame, target.stepId, target.pointId, `demo ${query} 应点开 ${target.stepId}/${target.pointId}`);
    await cameraSettled(frame);
    assert.ok(await frame.evaluate(() => !document.querySelector('.dl-stream-status')), 'demo 是打包内容，不连实时流');
    assert.equal(await frame.locator('.dl-takeaway').count(), 0, `demo ${query}: 嵌入时不显示本步结论`);
    console.log('PASS demo', query, '→', target.stepId, target.pointId);
    await context.close();
  }
  {
    // 嵌入矮 iframe（1280×480）保持桌面布局，并照样点开第 1 步第 1 个子点。
    const target = resolveStart(self.lesson.steps, { step: 1, point: 1 });
    const { frame, context } = await open(demoBase + '?embed=1', { short: true });
    await frame.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 15000 })
      .catch(error => { throw new Error(`demo 矮 iframe 1280×480 应点开 ${target.stepId}/${target.pointId}`, { cause: error }); });
    if (await frame.locator('.dl-pop, .dl-toc-fab').count()) throw new Error('demo 矮 iframe 应保持桌面布局，不出现窄屏底部卡或目录按钮');
    console.log('PASS demo 1280×480 iframe → 1/', target.pointId);
    await context.close();
  }
  {
    // 独立访问（不嵌入）同一子点：讲解卡打开，但也不显示本步结论。
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } });
    await routeLocalHost(context, DEMO, appPort);
    await context.addInitScript(() => { window.EXCALIDRAW_ASSET_PATH = '/test-fonts/'; });
    const standalone = await context.newPage();
    standalone.on('pageerror', error => errors.push(error.message));
    await standalone.goto(demoBase + '?step=1&point=1', { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await standalone.locator('.dl-pr-card').first().waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await standalone.locator('.dl-takeaway').count(), 0, 'demo 独立访问也不显示本步结论');
    console.log('PASS demo 独立访问不显示本步结论');
    await context.close();
  }
  {
    const { frame, context } = await open(demoBase + '?embed=1&step=0');
    await frame.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && document.querySelector('canvas'));
    await cameraSettled(frame);
    assert.equal(await card(frame), null, 'step=0 不应弹出第 1 步讲解卡');
    assert.equal(await frame.evaluate(() => document.querySelector('.app')?.dataset.overview), '1', 'step=0 应处于整图总览');
    console.log('PASS demo ?embed=1&step=0 → 整图总览');
    await context.close();
  }

  // 2) 实时流：iframe 先有尺寸、快照到之前被宿主收起成 0×0，内容晚到；快照到了且再次展开后才点开第 1 步第 1 个子点。
  const base = `http://127.0.0.1:${appPort}/api/streams/synthetic`;
  const { page, frame } = await open(`http://127.0.0.1:${appPort}/?stream=synthetic&embed=1`);
  await frame.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'awaiting-snapshot');
  await page.evaluate(() => { const f = document.getElementById('f'); f.width = 0; f.height = 0; });
  await frame.waitForFunction(() => innerWidth === 0);
  const hello = async () => {
    await reader?.cancel();
    const response = await fetch(base + '/publisher-events'); reader = response.body.getReader();
    let buffer = '';
    for (;;) { const part = await reader.read(); buffer += new TextDecoder().decode(part.value); const m = /data: (.+)\n/.exec(buffer); if (m) return JSON.parse(m[1]); }
  };
  let cursor = await hello();
  let lesson = {
    title: 'Embed point stream', nodes: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }],
    edges: [{ id: 'ab', from: 'a', to: 'b', label: 'first' }, { id: 'bc', from: 'b', to: 'c', label: 'second' }],
    steps: [
      { id: 1, title: 'Step one', narration: 'Overview of step one', focus: ['a', 'b'], points: [
        { id: 'p1', title: 'Point one', focus: ['a'], text: 'Alpha first.', gist: 'Alpha leads.' },
        { id: 'p2', title: 'Point two', focus: ['b'], text: 'Then beta.' }] },
      { id: 2, title: 'Step two', narration: 'Second step', focus: ['c'] },
    ],
  };
  let revision = teachingCourseRevision(lesson);
  const publish = async (fields) => {
    const response = await fetch(base + '/publish', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, kind: 'snapshot', epoch: cursor.epoch, publisherId: 'test-publisher', baseRevision: cursor.courseRevision, courseRevision: revision, ...fields }) });
    const result = await response.json(); assert.equal(response.status, 202, JSON.stringify(result)); cursor = { ...cursor, ...result };
  };
  await page.waitForTimeout(800);
  assert.equal(await card(frame), null, '快照没到之前不点开');
  await publish({ session: { sessionId: 'test-embed', lesson } });
  await frame.waitForFunction(() => window.__dlApi?.getSceneElements().some(el => el.id === 'c'));
  await page.waitForTimeout(500);
  assert.equal(await frame.evaluate(() => document.querySelector('.dl-pr-card, .dl-pop') ? 'open' : null), null, 'iframe 还是 0×0 时先不点开讲解');
  await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1280; f.height = 800; });
  const first = lesson.steps[0].points.filter(p => !isOverviewPoint(p))[0].id;
  await waitCard(frame, 1, first, '快照到达、尺寸到位后应点开第 1 步第 1 个子点');
  await cameraSettled(frame);
  assert.equal(await frame.locator('.dl-takeaway').count(), 0, 'stream 嵌入时不显示本步结论（p1 有 gist）');
  console.log('PASS stream 有尺寸 → 收起 0×0 → 晚到快照 → 展开 → 1/p1');
  // 读者换到第 2 个子点；之后的实时更新（含新增节点）不把人拉回去，也不动镜头。
  await frame.locator('.canvas-wrap').focus();
  await page.keyboard.press('ArrowDown');
  await waitCard(frame, 1, 'p2', '方向键应换到第 2 个子点');
  await cameraSettled(frame);
  const camera = (f = frame) => f.evaluate(() => { const s = window.__dlApi.getAppState(); return [s.scrollX, s.scrollY, Number(s.zoom.value)]; });
  const before = await camera();
  lesson = { ...lesson, nodes: [...lesson.nodes, { id: 'd', label: 'Delta' }], steps: lesson.steps.map(s => s.id === 1 ? { ...s, title: 'Step one (updated)' } : s) };
  revision = teachingCourseRevision(lesson);
  await publish({ session: { sessionId: 'test-embed', lesson } });
  await frame.waitForFunction(() => window.__dlApi.getSceneElements().some(el => el.id === 'd'));
  await page.waitForTimeout(800);
  assert.deepEqual(await card(frame), { step: '1', point: 'p2' }, '实时更新后仍停在读者选的子点');
  assert.deepEqual(await camera(), before, '实时更新不移动镜头');
  console.log('PASS stream 实时更新不拉回、不动镜头');
  // 可见 iframe 先收到合法空课程（steps: []），再收到正文快照：后一次是「保留镜头」的实时更新，自动点开仍要像点目录一样取景。
  const empty = { title: 'Embed empty first', nodes: [], edges: [], steps: [] };
  lesson = { ...lesson, title: 'Embed empty first' };
  revision = teachingCourseRevision(empty);
  // 新开的查看端要等发布端再发一次快照，所以两个 iframe 都先打开，再发空课程 → 正文：手动那个用 step=0，正文到了再点目录。
  const auto = await open(`http://127.0.0.1:${appPort}/?stream=synthetic&embed=1`);
  const manual = await open(`http://127.0.0.1:${appPort}/?stream=synthetic&embed=1&step=0`);
  for (const f of [auto.frame, manual.frame]) await f.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'awaiting-snapshot');
  await publish({ session: { sessionId: 'test-embed-empty', lesson: empty } });
  for (const f of [auto.frame, manual.frame]) await f.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase !== 'awaiting-snapshot');
  await cameraSettled(auto.frame);
  await auto.page.waitForTimeout(500);
  assert.equal((await card(auto.frame))?.point ?? '', '', '空课程不点开子点');
  revision = teachingCourseRevision(lesson);
  await publish({ session: { sessionId: 'test-embed-empty', lesson } });
  await waitCard(auto.frame, 1, first, '空快照后正文到达应点开第 1 步第 1 个子点');
  const settle = async f => { await cameraSettled(f); await page.waitForTimeout(1200); await cameraSettled(f); };
  await settle(auto.frame);
  await manual.frame.waitForFunction(() => window.__dlApi?.getSceneElements().some(el => el.id === 'd'));
  await cameraSettled(manual.frame);
  await revealTocPoint(manual.frame, first);
  await manual.frame.locator(`.dl-toc-sub[data-point="${first}"]`).click();
  await waitCard(manual.frame, 1, first, '手动点目录应点开第 1 个子点');
  await settle(manual.frame);
  const [autoCam, manualCam] = [await camera(auto.frame), await camera(manual.frame)];
  assert.ok(autoCam.every((v, i) => Math.abs(v - manualCam[i]) < 1e-3 * Math.max(1, Math.abs(v))), `空快照后自动点开的镜头应与点目录一致：${JSON.stringify([autoCam, manualCam])}`);
  console.log('PASS stream 空快照 → 正文：自动点开取景与点目录一致');
  assert.deepEqual(errors, []);
  console.log('PASS embed point browser: demo 打包内容与实时流在跨源 iframe 里打开即点开子点');
} finally {
  clearTimeout(deadline); await reader?.cancel().catch(() => {}); await browser?.close(); router.dispose();
  for (const server of [app, host]) if (server) { server.closeAllConnections(); await new Promise(done => server.close(done)); }
}
