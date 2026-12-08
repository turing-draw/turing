// 高亮框呼吸灯（2026-11-13 21:20）：讲解切到的框、点中的框边框亮暗循环，取消/关掉讲解即停；
// 只是叠加层的合成动画，不逐帧改 Excalidraw 场景；prefers-reduced-motion 时退化为静态加粗高亮。
// 在实际构建的 stream 应用（demo 域名的打包自讲解）里跑；不连外网、不读凭据、不部署。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from 'playwright';
import { createLocalStreamRouter } from '../server/stream-local.mjs';
import { cameraSettled, canvasPoint, pointerClick } from './e2e/helpers.mjs';
import { buildStreamPreview } from './build-stream-preview.mjs';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { breatheShapes, cornerRadius, dashArray, darkCanvasInk, outline, resolveBreathePick } from '../src/lib/breathe.ts';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
import { routeLocalHost } from './lib/local-host-route.mjs';

// 纯函数：只给图形框呼吸，连线、文字、无描边的框不画；圆角与 Excalidraw 一致。
{
  const els = [
    { id: 'r', type: 'rectangle', x: 0, y: 0, width: 200, height: 60, strokeColor: '#1971c2', roundness: { type: 3 } },
    { id: 'e', type: 'ellipse', x: 10, y: 20, width: 40, height: 30, strokeColor: '#000000' },
    { id: 'd', type: 'diamond', x: 0, y: 0, width: 40, height: 20, strokeColor: '#000000' },
    { id: 'a', type: 'arrow', x: 0, y: 0, width: 40, height: 0, strokeColor: '#000000' },
    { id: 't', type: 'text', x: 0, y: 0, width: 40, height: 20, strokeColor: '#000000' },
    { id: 'g', type: 'rectangle', x: 0, y: 0, width: 40, height: 20, strokeColor: 'transparent' },
    { id: 'x', type: 'rectangle', x: 0, y: 0, width: 40, height: 20, strokeColor: '#000000', isDeleted: true },
  ];
  assert.deepEqual(breatheShapes(els, ['r', 'e', 'd', 'a', 't', 'g', 'x']).map(el => el.id), ['r', 'e', 'd']);
  assert.deepEqual(breatheShapes(els, ['e']).map(el => el.id), ['e'], '只画传进来的框');
  assert.deepEqual(breatheShapes(els, ['g']).map(el => el.id), [], '底描边 transparent 且无高亮色的框不画');
  assert.deepEqual(breatheShapes(els, ['g'], { g: { strokeColor: '#1971c2', strokeWidth: 4 } }).map(el => el.id), ['g'], '分组框底描边 transparent 但有高亮色时仍呼吸');
  assert.equal(cornerRadius(60, { type: 3 }), 15);
  assert.equal(cornerRadius(200, { type: 3 }), 32);
  assert.equal(cornerRadius(60, { type: 2 }), 15);
  assert.equal(cornerRadius(60, null), 0);
  assert.deepEqual(outline(els[0]), { tag: 'rect', attrs: { x: '0', y: '0', width: '200', height: '60', rx: '15', ry: '15' } });
  assert.deepEqual(outline(els[1]), { tag: 'ellipse', attrs: { cx: '30', cy: '35', rx: '20', ry: '15' } });
  assert.equal(outline(els[2]).attrs.points, '20,0 40,10 20,20 0,10');
  assert.equal(dashArray('dashed', 2), '8 10');
  assert.equal(dashArray('dotted', 2), '1.5 8');
  assert.equal(dashArray('solid', 2), undefined);
  const flat = { id: 'g', type: 'rectangle', customData: { dlFlattened: true } };
  const child = { id: 'n', type: 'rectangle' };
  assert.equal(resolveBreathePick('g', [flat, child], [{ id: 'g', children: ['n'] }]), 'n', '点中拍平组时呼吸其子节点');
  assert.equal(resolveBreathePick('n', [flat, child], [{ id: 'g', children: ['n'] }]), 'n');
  assert.equal(resolveBreathePick('g', [flat, child], []), null, '找不到子节点时不要给透明外框补描边');
  assert.equal(resolveBreathePick('inner', [{ id: 'inner', type: 'rectangle', customData: { dlInterior: true } }], []), 'inner', '普通内层组保持自身');
  assert.equal(resolveBreathePick(null, []), null);
  assert.equal(darkCanvasInk('#1971c2'), '#56a2e8');
  assert.equal(darkCanvasInk('#000000'), '#ededed');
  assert.equal(darkCanvasInk('#ffffff'), '#121212');
  assert.equal(darkCanvasInk('transparent'), 'transparent');
  console.log('PASS breathe 纯函数');
}

const deadline = setTimeout(() => { console.error('FAIL breathe browser: 70s deadline'); process.exit(1); }, 70000);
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
  const open = async (query, reducedMotion = 'no-preference') => {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 860 }, reducedMotion });
    await routeLocalHost(context, DEMO, port);
    await context.addInitScript(() => { window.EXCALIDRAW_ASSET_PATH = '/test-fonts/'; });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(`http://${DEMO}:${port}/${query}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && document.querySelector('.dl-pr-card'));
    await cameraSettled(page);
    return { page, context };
  };
  const state = page => page.evaluate(() => {
    const layer = document.querySelector('.dl-breathe'), style = getComputedStyle(layer);
    const ids = (document.querySelector('.canvas-wrap')?.getAttribute('data-breathe') ?? '').split(/\s+/).filter(Boolean);
    return { ids, shown: layer.style.display !== 'none', drawn: layer.querySelectorAll('g[data-id]').length,
      anim: style.animationName, duration: style.animationDuration, easing: style.animationTimingFunction, opacity: Number(style.opacity) };
  });
  // 把呼吸动画定在某一时刻读透明度（暗 0ms / 亮 900ms）。
  const opacityAt = (page, ms) => page.evaluate(ms => {
    const a = document.getAnimations().find(item => item.animationName === 'dl-breathe');
    if (!a) return null; a.pause(); a.currentTime = ms;
    const value = Number(getComputedStyle(document.querySelector('.dl-breathe')).opacity); a.play(); return value;
  }, ms);

  // 1) 讲解切到第 2 步第 1 个子点：子点 focus 里的框在呼吸，连线虚线规则不变。
  const self = JSON.parse(await readFile('src/static/turing-self.json', 'utf8'));
  const step = self.lesson.steps[1], point = step.points.find(p => p.focus?.some(id => self.lesson.nodes.some(n => n.id === id)));
  const pointIndex = step.points.indexOf(point) + 1;
  const { page, context } = await open(`?step=2&point=${pointIndex}`);
  await page.waitForFunction(() => document.querySelector('.canvas-wrap')?.hasAttribute('data-breathe'));
  let s = await state(page);
  const focusNodes = point.focus.filter(id => self.lesson.nodes.some(n => n.id === id) || (self.lesson.groups ?? []).some(g => g.id === id));
  assert.ok(s.shown && s.ids.length > 0, '切到子点后有框在呼吸');
  for (const id of s.ids) assert.ok(focusNodes.includes(id), `呼吸的 ${id} 属于子点 focus ${focusNodes}`);
  assert.equal(s.drawn, s.ids.length);
  assert.equal(s.anim, 'dl-breathe'); assert.equal(s.duration, '1.8s'); assert.equal(s.easing, 'ease-in-out');
  const dim = await opacityAt(page, 0), bright = await opacityAt(page, 900);
  assert.ok(dim < 0.2 && bright > 0.95, `亮暗循环明显：暗 ${dim} / 亮 ${bright}`);
  // 叠加层的 transform 跟着镜头：框中心在屏幕上与场景元素对齐。
  const aligned = await page.evaluate(id => {
    const el = window.__dlApi.getSceneElements().find(e => e.id === id), st = window.__dlApi.getAppState();
    const box = document.querySelector(`.dl-breathe g[data-id="${id}"] .dl-breathe-core`).getBoundingClientRect();
    const z = st.zoom.value, cx = (el.x + el.width / 2 + st.scrollX) * z + st.offsetLeft, cy = (el.y + el.height / 2 + st.scrollY) * z + st.offsetTop;
    return Math.hypot(box.x + box.width / 2 - cx, box.y + box.height / 2 - cy);
  }, s.ids[0]);
  assert.ok(aligned < 2, `呼吸轮廓与框对齐（偏差 ${aligned.toFixed(2)}px）`);
  assert.equal(await page.evaluate(() => document.querySelectorAll('.dl-breathe-halo').length), 0, '没有外扩光晕');
  // 画布保留原描边，叠加层画高亮描边：合成边框本身会亮暗，而不是同色描边叠在已加粗的边上。
  const stroke = await page.evaluate(id => {
    const el = window.__dlApi.getSceneElements().find(e => e.id === id);
    const overlay = document.querySelector(`.dl-breathe g[data-id="${id}"] .dl-breathe-core`);
    return { sceneW: el.strokeWidth, sceneC: el.strokeColor, overlayW: Number(overlay.getAttribute('stroke-width')), overlayC: overlay.getAttribute('stroke') };
  }, s.ids[0]);
  assert.ok(stroke.overlayW >= stroke.sceneW, `叠加层描边不细于原边框（画布 ${stroke.sceneW} / 叠加 ${stroke.overlayW}）`);
  const borderLuma = async (ms) => {
    await opacityAt(page, ms);
    const clip = await page.evaluate(id => {
      const el = window.__dlApi.getSceneElements().find(e => e.id === id), st = window.__dlApi.getAppState(), z = st.zoom.value;
      const x = (el.x + st.scrollX) * z + st.offsetLeft, y = (el.y + st.scrollY) * z + st.offsetTop, w = el.width * z;
      const pad = Math.max(6, 8 * z);
      return { x: Math.max(0, Math.floor(x + w * 0.25)), y: Math.max(0, Math.floor(y - pad)), width: Math.max(12, Math.floor(w * 0.5)), height: Math.max(8, Math.ceil(pad * 2)) };
    }, s.ids[0]);
    const buf = await page.screenshot({ clip, type: 'png' });
    return page.evaluate(async b64 => {
      const img = new Image();
      await new Promise((ok, err) => { img.onload = ok; img.onerror = err; img.src = 'data:image/png;base64,' + b64; });
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let sum = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) { sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; n++; }
      return sum / n;
    }, buf.toString('base64'));
  };
  const dimLuma = await borderLuma(0), brightLuma = await borderLuma(900);
  assert.ok(Math.abs(brightLuma - dimLuma) > 4, `合成边框像素有明显亮暗差（暗 ${dimLuma.toFixed(1)} / 亮 ${brightLuma.toFixed(1)}）`);
  // 呼吸时不改场景、也不重画 Excalidraw 静态画布：2 秒内 onChange 0 次、静态画布逐元素绘制 0 次。
  // 探针：__dlDirectDraw 由打过补丁的 Excalidraw 在静态画布每画一个元素时调用一次（平移时应 > 0，证明探针有效）。
  const probe = (pan) => page.evaluate(pan => new Promise(done => {
    const api = window.__dlApi, g = globalThis, original = g.__dlDirectDraw;
    let changes = 0, draws = 0; const off = api.onChange(() => { changes++; });
    g.__dlDirectDraw = (...args) => { draws++; return original(...args); };
    const s0 = api.getAppState(); let k = 0; const times = []; let last = performance.now(); const start = last;
    const tick = now => { times.push(now - last); last = now;
      if (pan) api.updateScene({ appState: { scrollX: s0.scrollX + Math.sin(++k / 15) * 60 } });
      if (now - start < 2000) requestAnimationFrame(tick);
      else { off(); g.__dlDirectDraw = original; if (pan) api.updateScene({ appState: { scrollX: s0.scrollX } });
        times.shift(); times.sort((a, b) => a - b); done({ changes, draws, p50: times[Math.floor(times.length / 2)] }); } };
    requestAnimationFrame(tick);
  }), pan);
  const idle = await probe(false);
  assert.equal(idle.changes, 0, `呼吸期间没有场景状态更新（onChange ${idle.changes} 次）`);
  assert.equal(idle.draws, 0, `呼吸期间不重画静态画布（逐元素绘制 ${idle.draws} 次）`);
  const panned = await probe(true);
  assert.ok(panned.draws > 0, '探针有效：平移时静态画布确实在画');
  // 帧间隔：呼吸开着与临时关掉动画相比，中位帧间隔不明显变长。
  const breathingFrame = idle.p50;
  await page.addStyleTag({ content: '.dl-breathe{animation:none!important}' });
  const still = await probe(false);
  assert.ok(breathingFrame <= still.p50 * 1.25 + 2, `呼吸不拖慢帧（中位 ${breathingFrame.toFixed(1)}ms，关动画 ${still.p50.toFixed(1)}ms）`);
  await page.evaluate(() => document.querySelectorAll('style').forEach(el => { if (el.textContent.includes('.dl-breathe{animation:none')) el.remove(); }));
  console.log('PASS 讲解子点的框呼吸', s.ids.join(','), `暗 ${dim} 亮 ${bright}`);

  // 2) 点中一个框：只有这个框呼吸；点空白取消选中后停止。
  const target = self.lesson.nodes.find(n => !s.ids.includes(n.id) && n.shape !== 'text')?.id;
  const box = await canvasPoint(page, target).catch(() => null);
  if (box) {
    await pointerClick(page, box);
    // 点框会把讲解切到这个框所在的步骤：这个框在呼吸（同步高亮的其他框也一起呼吸）。
    await page.waitForFunction(id => (document.querySelector('.canvas-wrap')?.getAttribute('data-breathe') ?? '').split(' ').includes(id), target);
    const flow = await page.evaluate(() => document.querySelector('.canvas-wrap')?.getAttribute('data-edge-flow') ?? '');
    assert.ok(flow.length > 0, '点框后相关连线照常虚线流动');
    console.log('PASS 点中框呼吸', target);
    // 切到别的步骤：不在新高亮里的点中框不再呼吸。
    await page.locator('.canvas-wrap').focus();
    const before = await page.evaluate(() => document.querySelector('.dl-pr-card')?.dataset.step);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(b => document.querySelector('.dl-pr-card')?.dataset.step !== b, before);
    await page.waitForTimeout(400);
    const away = await state(page), nowId = await page.evaluate(() => document.querySelector('.dl-pr-card')?.dataset.step);
    const nowStep = self.lesson.steps.find(x => String(x.id) === nowId);
    const nowFocus = new Set([...(nowStep?.focus ?? []), ...(nowStep?.points ?? []).flatMap(p => p.focus ?? [])]);
    if (!nowFocus.has(target)) assert.ok(!away.ids.includes(target), `切步后 ${target} 停止呼吸（现在 ${away.ids}）`);
    console.log('PASS 切步后点中框停止呼吸');
    await pointerClick(page, await canvasPoint(page, target));
    await page.waitForFunction(id => (document.querySelector('.canvas-wrap')?.getAttribute('data-breathe') ?? '').split(' ').includes(id), target);
    await pointerClick(page, await canvasPoint(page, null));
    await page.waitForFunction(() => !document.querySelector('.canvas-wrap')?.hasAttribute('data-breathe') && document.querySelector('.dl-breathe').style.display === 'none');
    console.log('PASS 取消选中后停止呼吸');
  } else throw new Error(`找不到可点的框 ${target}`);
  await context.close();

  // 3) 整步 focus 覆盖大半张图时 renderStep 不画高亮（80% 规则），点中的框仍然呼吸。
  {
    const base = `http://127.0.0.1:${port}/api/streams/synthetic`;
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 860 } });
    await routeLocalHost(context, DEMO, port);
    await context.addInitScript(() => { window.EXCALIDRAW_ASSET_PATH = '/test-fonts/'; });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(`http://127.0.0.1:${port}/?stream=synthetic`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'awaiting-snapshot');
    const response = await fetch(base + '/publisher-events'); const reader = response.body.getReader();
    let buffer = '', cursor;
    while (!cursor) { const part = await reader.read(); buffer += new TextDecoder().decode(part.value); const m = /data: (.+)\n/.exec(buffer); if (m) cursor = JSON.parse(m[1]); }
    const lesson = { title: 'Breathe two boxes', nodes: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }], edges: [{ id: 'ab', from: 'a', to: 'b' }],
      steps: [{ id: 1, title: 'Both', narration: 'A and B', focus: ['a', 'b'] }] };
    const published = await fetch(base + '/publish', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, kind: 'snapshot', epoch: cursor.epoch, publisherId: 'test-publisher', baseRevision: cursor.courseRevision,
        courseRevision: teachingCourseRevision(lesson), session: { sessionId: 'test-breathe', lesson } }) });
    assert.equal(published.status, 202);
    await page.waitForFunction(() => window.__dlApi?.getSceneElements().some(el => el.id === 'b'));
    await cameraSettled(page);
    await pointerClick(page, await canvasPoint(page, 'a'));
    await page.waitForFunction(() => document.querySelector('.canvas-wrap')?.getAttribute('data-breathe') === 'a');
    console.log('PASS 高亮被覆盖率规则略去时，点中的框仍呼吸');
    await reader.cancel();
    await context.close();
  }

  // 4) 夜间：整层不再套 filter（避免和 opacity 动画叠在一起每帧重绘），描边色改为与画布滤镜相同的变换。
  {
    const { page, context } = await open(`?step=2&point=${pointIndex}&theme=dark`);
    await page.waitForFunction(() => document.querySelector('.canvas-wrap')?.hasAttribute('data-breathe') && document.documentElement.getAttribute('data-theme') === 'dark');
    const darkLook = await page.evaluate(() => {
      const layer = document.querySelector('.dl-breathe');
      const overlay = layer.querySelector('g[data-id] .dl-breathe-core');
      return { filter: getComputedStyle(layer).filter, stroke: overlay && overlay.getAttribute('stroke') };
    });
    assert.equal(darkLook.filter, 'none', `夜间呼吸灯不应再套整层 filter（现在是 ${darkLook.filter}）`);
    assert.match(darkLook.stroke, /^#[\da-f]{6}$/i);
    const edgeLook = await page.evaluate(() => {
      const flow = document.querySelector('.dl-edge-flow');
      const motion = document.querySelector('.dl-motion-layer');
      const dash = flow?.querySelector('.dl-edge-flow-dash');
      const edgeId = dash?.getAttribute('data-edge');
      const el = edgeId && window.__dlApi.getSceneElements().find(e => e.id === edgeId);
      return {
        flowFilter: flow ? getComputedStyle(flow).filter : 'missing',
        motionFilter: motion ? getComputedStyle(motion).filter : 'missing',
        dash: dash?.getAttribute('stroke') || null,
        source: el?.strokeColor || null,
      };
    });
    assert.equal(edgeLook.flowFilter, 'none', `夜间流动线不应再套整层 filter（现在是 ${edgeLook.flowFilter}）`);
    assert.equal(edgeLook.motionFilter, 'none', `夜间运动层不应再套整层 filter（现在是 ${edgeLook.motionFilter}）`);
    if (edgeLook.source && edgeLook.dash) {
      assert.equal(edgeLook.dash, darkCanvasInk(edgeLook.source), `夜间虚线应为预变换色（${edgeLook.source} → ${edgeLook.dash}）`);
    }
    const darkId = (await state(page)).ids[0];
    const lumaAt = async (ms) => {
      await opacityAt(page, ms);
      const clip = await page.evaluate(id => {
        const el = window.__dlApi.getSceneElements().find(e => e.id === id), st = window.__dlApi.getAppState(), z = st.zoom.value;
        const x = (el.x + st.scrollX) * z + st.offsetLeft, y = (el.y + st.scrollY) * z + st.offsetTop, w = el.width * z;
        const pad = Math.max(6, 8 * z);
        return { x: Math.max(0, Math.floor(x + w * 0.25)), y: Math.max(0, Math.floor(y - pad)), width: Math.max(12, Math.floor(w * 0.5)), height: Math.max(8, Math.ceil(pad * 2)) };
      }, darkId);
      const buf = await page.screenshot({ clip, type: 'png' });
      return page.evaluate(async b64 => {
        const img = new Image();
        await new Promise((ok, err) => { img.onload = ok; img.onerror = err; img.src = 'data:image/png;base64,' + b64; });
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let sum = 0, n = 0;
        for (let i = 0; i < data.length; i += 4) { sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; n++; }
        return sum / n;
      }, buf.toString('base64'));
    };
    const darkDim = await lumaAt(0), darkBright = await lumaAt(900);
    assert.ok(Math.abs(darkBright - darkDim) > 4, `夜间合成边框仍有明显亮暗差（暗 ${darkDim.toFixed(1)} / 亮 ${darkBright.toFixed(1)}）`);
    console.log('PASS 夜间描边预变换、整层无 filter');
    await context.close();
  }

  // 5) 减少动态效果：不做动画，整层常亮 = 静态加粗高亮。
  {
    const { page, context } = await open(`?step=2&point=${pointIndex}`, 'reduce');
    await page.waitForFunction(() => document.querySelector('.canvas-wrap')?.hasAttribute('data-breathe'));
    const r = await state(page);
    assert.equal(r.anim, 'none'); assert.equal(r.opacity, 1); assert.ok(r.shown && r.ids.length > 0);
    console.log('PASS reduced-motion 静态加粗高亮');
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('PASS breathe browser');
} finally {
  clearTimeout(deadline);
  await browser?.close();
  app?.close();
}
