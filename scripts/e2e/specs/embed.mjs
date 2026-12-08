// 官网 iframe 嵌入模式：?embed=1 手势和正式版一致（滚轮平移、Ctrl/⌘+滚轮缩放画布）、小尺寸保持桌面布局、首屏整图居中；?theme= 只作用于当次打开。
// ?step=0 只显示整图、不弹出第 1 步讲解卡；?chrome=0 隐藏目录/设置/状态点和缩放；嵌入总览收紧边距贴边铺满。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cameraSettled, revealTocPoint, uiSettled } from '../helpers.mjs';
import { resolveStart } from '../../../src/lib/embedParams.mjs';

export const name = 'embed';
export const tier = 'fast';
export const timeoutMs = 180000;

// 宿主页由本 spec 起的 loopback 小服务器提供（另一端口 = 跨源，和官网嵌入一致）。
// 不用 page.route 伪造：被 fulfill 的页面算公网源，Chromium 本地网络访问检查会拦下它嵌 127.0.0.1 的 iframe。
const hostPage = (src, { hidden = false, short = false, width, height } = {}) => {
  const w = hidden ? 0 : width ?? 1280;
  const h = hidden ? 0 : height ?? (short ? 480 : 800);
  return `<!doctype html><meta charset=utf-8>
<style>body{margin:0}iframe{border:0;display:block;margin:0 40px}</style>
<div style="height:60px">官网</div>
<iframe id=f width=${w} height=${h} src="${src}"></iframe>
<div style="height:2400px">下文</div>`;
};

async function startHost() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const width = url.searchParams.get('width'), height = url.searchParams.get('height');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(hostPage(url.searchParams.get('src'), {
      hidden: url.searchParams.has('hidden'), short: url.searchParams.has('short'),
      width: width ? Number(width) : undefined, height: height ? Number(height) : undefined,
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise(resolve => server.close(resolve)) };
}

async function openHost(host, page, src, { hidden = false, short = false, width, height } = {}) {
  const q = new URLSearchParams({ src });
  if (hidden) q.set('hidden', '1');
  if (short) q.set('short', '1');
  if (width) q.set('width', String(width));
  if (height) q.set('height', String(height));
  await page.goto(`${host.base}?${q}`, { waitUntil: 'domcontentloaded' });
  const frame = await (await page.waitForSelector('#f', { state: 'attached' })).contentFrame();
  await frame.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && document.querySelector('canvas'), null, { timeout: 30000 });
  await frame.evaluate(() => document.fonts.ready);
  return frame;
}

// 整张图（所有元素外框）在 iframe 画布上的屏幕位置，和取景安全区比较。
const fitReport = frame => frame.evaluate(() => {
  const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const el of api.getSceneElements()) {
    if (el.isDeleted) continue;
    // 与 pointFraming.elementBounds 一致：线条按折点算（折点可为负，x+width 不是右沿）。
    const points = el.points?.length ? el.points : [[0, 0], [el.width, el.height]];
    for (const [px, py] of points) {
      minX = Math.min(minX, el.x + px); maxX = Math.max(maxX, el.x + px); minY = Math.min(minY, el.y + py); maxY = Math.max(maxY, el.y + py);
    }
  }
  const box = { left: (minX + s.scrollX) * z, right: (maxX + s.scrollX) * z, top: (minY + s.scrollY) * z, bottom: (maxY + s.scrollY) * z };
  const i = window.__dlViewInsets ?? { left: 0, right: 0, top: 0, bottom: 0 };
  const pad = window.__dlOverviewPad ?? { top: 84, bottom: 28, side: 28 };
  const safe = {
    left: (i.left ?? 0) + (pad.side ?? 0),
    right: s.width - (i.right ?? 0) - (pad.side ?? 0),
    top: Math.max(pad.top ?? 84, i.top ?? 0),
    bottom: s.height - Math.max(pad.bottom ?? 28, i.bottom ?? 0),
  };
  return { zoom: z, box, safe, width: s.width, height: s.height, pad };
});

function assertFitted(r, label, size = { width: 1280, height: 800 }) {
  const tol = 3;
  assert.ok(r.width === size.width && r.height === size.height, `${label}: 画布应为 iframe 尺寸 ${size.width}x${size.height}：${r.width}x${r.height}`);
  assert.ok(r.box.left >= r.safe.left - tol && r.box.right <= r.safe.right + tol && r.box.top >= r.safe.top - tol && r.box.bottom <= r.safe.bottom + tol,
    `${label}: 整张图应完整落在安全区内：${JSON.stringify(r)}`);
  const cx = (r.box.left + r.box.right) / 2 - (r.safe.left + r.safe.right) / 2;
  const cy = (r.box.top + r.box.bottom) / 2 - (r.safe.top + r.safe.bottom) / 2;
  assert.ok(Math.abs(cx) <= tol && Math.abs(cy) <= tol, `${label}: 整张图应在安全区居中（偏移 ${cx.toFixed(1)}, ${cy.toFixed(1)}）`);
  const fill = Math.max((r.box.right - r.box.left) / (r.safe.right - r.safe.left), (r.box.bottom - r.box.top) / (r.safe.bottom - r.safe.top));
  assert.ok(fill >= 0.9, `${label}: 应缩放到装满安全区的一边（占比 ${fill.toFixed(2)}），不是停在固定下限`);
}


function isFittedReport(r, size = { width: 1280, height: 800 }, tol = 3) {
  if (!(r.width === size.width && r.height === size.height)) return false;
  if (!(r.box.left >= r.safe.left - tol && r.box.right <= r.safe.right + tol && r.box.top >= r.safe.top - tol && r.box.bottom <= r.safe.bottom + tol)) return false;
  const cx = (r.box.left + r.box.right) / 2 - (r.safe.left + r.safe.right) / 2;
  const cy = (r.box.top + r.box.bottom) / 2 - (r.safe.top + r.safe.bottom) / 2;
  if (!(Math.abs(cx) <= tol && Math.abs(cy) <= tol)) return false;
  const fill = Math.max((r.box.right - r.box.left) / (r.safe.right - r.safe.left), (r.box.bottom - r.box.top) / (r.safe.bottom - r.safe.top));
  return fill >= 0.9;
}

async function waitFitted(frame, label, size = { width: 1280, height: 800 }) {
  // cameraSettled can return before a late-size overview fit (or a follow-up inset refit) starts.
  // Require the same geometry as assertFitted after the camera has gone still; keep waiting if it drifts.
  const deadline = Date.now() + 8000;
  let last;
  while (Date.now() < deadline) {
    await cameraSettled(frame);
    last = await fitReport(frame);
    if (isFittedReport(last, size)) return;
    const prev = `${last.zoom}|${last.box.left}|${last.box.top}|${last.safe.left}|${last.safe.right}|${last.width}|${last.height}`;
    await frame.waitForFunction(prev => {
      const api = window.__dlApi, s = api?.getAppState();
      if (!s) return false;
      const z = Number(s.zoom.value);
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const el of api.getSceneElements()) {
        if (el.isDeleted) continue;
        const points = el.points?.length ? el.points : [[0, 0], [el.width, el.height]];
        for (const [px, py] of points) {
          minX = Math.min(minX, el.x + px); maxX = Math.max(maxX, el.x + px); minY = Math.min(minY, el.y + py); maxY = Math.max(maxY, el.y + py);
        }
      }
      const boxLeft = (minX + s.scrollX) * z, boxTop = (minY + s.scrollY) * z;
      const i = window.__dlViewInsets ?? { left: 0, right: 0, top: 0, bottom: 0 };
      const pad = window.__dlOverviewPad ?? { top: 84, bottom: 28, side: 28 };
      const safeLeft = (i.left ?? 0) + (pad.side ?? 0);
      const safeRight = s.width - (i.right ?? 0) - (pad.side ?? 0);
      return `${z}|${boxLeft}|${boxTop}|${safeLeft}|${safeRight}|${s.width}|${s.height}` !== prev;
    }, prev, { timeout: Math.max(50, Math.min(500, deadline - Date.now())) }).catch(() => {});
  }
  const cx = last ? ((last.box.left + last.box.right) / 2 - (last.safe.left + last.safe.right) / 2).toFixed(1) : '?';
  const cy = last ? ((last.box.top + last.box.bottom) / 2 - (last.safe.top + last.safe.bottom) / 2).toFixed(1) : '?';
  throw new Error(`${label}: 等待整图居中适配超时（偏移 ${cx}, ${cy}）${last ? ` ${JSON.stringify(last)}` : ''}`);
}

export async function run(h) {
  // 1) 参数：theme 只作用于当次，不改保存的设置；嵌入模式下讲解卡片和步骤条照常显示。
  const top = await h.openPage({ viewport: { width: 393, height: 852 }, touch: true,
    storage: { 'draw-learn-theme': 'light', 'turing.locale': 'zh' }, query: '?embed=1&theme=dark&lang=en' });
  await top.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && window.__dlApi.getAppState().theme === 'dark', null, { timeout: 5000 })
    .catch(error => { throw new Error('?theme=dark 应覆盖已保存的亮色', { cause: error }); });
  assert.equal(await top.evaluate(() => localStorage.getItem('draw-learn-theme')), 'light', '?theme 不应改写用户保存的主题');
  assert.equal(await top.evaluate(() => document.documentElement.dataset.embed), '1');
  // ?lang=en 覆盖已保存的中文，只作用于当次：界面英文，localStorage 不变。
  assert.equal(await top.evaluate(() => document.documentElement.lang), 'en', '?lang=en 应切到英文界面');
  await top.getByRole('button', { name: 'Settings', exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await top.evaluate(() => localStorage.getItem('turing.locale')), 'zh', '?lang 不应改写用户保存的语言');
  await top.locator('.dl-pr-card').waitFor({ state: 'visible' });
  await top.locator('.dl-pr-bar').waitFor({ state: 'visible' });
  assert.equal(await top.locator('.dl-zoom button').count(), 3, '手机嵌入缩放区包含看全图、缩小和放大');
  const touchTargets = await top.locator('.dl-zoom button').evaluateAll(els => els.map(el => {
    const r = el.getBoundingClientRect(); return { width: r.width, height: r.height };
  }));
  assert.ok(touchTargets.every(r => r.width >= 44 && r.height >= 44), `手机嵌入缩放按钮至少 44px：${JSON.stringify(touchTargets)}`);
  const zoomBox = await top.locator('.dl-zoom').boundingBox();
  assert.ok(zoomBox.x >= 8 && zoomBox.x + zoomBox.width <= 393 - 8 && zoomBox.y + zoomBox.height <= 852 - 8,
    `手机嵌入缩放条留在安全区内：${JSON.stringify(zoomBox)}`);
  assert.ok(zoomBox.y <= 16, `手机嵌入缩放条应在左上角：${JSON.stringify(zoomBox)}`);
  await h.closePage(top);
  const light = await h.openPage({ theme: 'dark', locale: 'en-US', query: '?theme=light&lang=zh' });
  await light.waitForFunction(() => document.documentElement.dataset.theme === 'light' && window.__dlApi.getAppState().theme === 'light', null, { timeout: 5000 })
    .catch(error => { throw new Error('?theme=light 应覆盖系统暗色', { cause: error }); });
  assert.equal(await light.evaluate(() => localStorage.getItem('draw-learn-theme')), null);
  assert.equal(await light.evaluate(() => document.documentElement.lang), 'zh-CN', '?lang=zh 应覆盖英文浏览器语言');
  assert.equal(await light.evaluate(() => localStorage.getItem('turing.locale')), null);
  assert.equal(await light.evaluate(() => document.documentElement.dataset.embed), undefined, '不带 embed 不进嵌入模式');
  await h.closePage(light);

  // 2) 1280x800 iframe：首屏整图居中；滚轮平移画布（和正式版一致），不滚动宿主页面。
  const host = await startHost();
  try { await iframeChecks(h, host); } finally { await host.close(); }
}

async function iframeChecks(h, host) {
  const fixture = structuredClone(h.fixture);
  fixture.updatedAt = '2099-01-01T00:00:00.000Z';
  // 默认 fixture 没有 gist：给第 1 步第 1 个子点补一条，确认讲解卡在嵌入和独立访问都不渲染「本步结论」。
  {
    const first = resolveStart(fixture.lesson.steps, { step: 1, point: 1 });
    const step = fixture.lesson.steps.find(s => s.id === first.stepId);
    (first.pointId ? step.points.find(p => p.id === first.pointId) : step).gist = '嵌入测试用的本步结论';
  }
  const page = await h.openPage({ fixture, viewport: { width: 1600, height: 1100 } });
  const frame = await openHost(host, page, `${h.base}?embed=1&step=0`); // step=0：整图总览
  await cameraSettled(frame);
  assert.equal(await frame.locator('.dl-pr-card, .dl-pop, .dl-pr-bar').count(), 0, 'step=0 不应弹出第 1 步讲解卡或步骤条');
  assert.equal(await frame.evaluate(() => document.querySelector('.app')?.dataset.overview), '1', 'step=0 应处于整图总览');
  assert.equal(await frame.locator('.dl-toc-row.on:visible, .dl-pr-dot.on:visible').count(), 0, '总览时不应把当前步留在第 1 步');
  assertFitted(await fitReport(frame), 'iframe 首屏');
  await frame.evaluate(() => {
    window.__wheels = [];
    window.addEventListener('wheel', e => { window.__wheels.push(e); }, { capture: true, passive: true });
  });
  const cam = () => frame.evaluate(() => { const s = window.__dlApi.getAppState(); return `${s.scrollX}|${s.scrollY}|${Number(s.zoom.value)}`; });
  const before = await cam();
  await page.mouse.move(40 + 200, 60 + 400);
  await page.mouse.wheel(0, 400);
  // 嵌入模式和正式版一致：滚轮/触控板双指平移画布，不滚动宿主页面。
  await frame.waitForFunction(b => { const s = window.__dlApi.getAppState(); return `${s.scrollX}|${s.scrollY}|${Number(s.zoom.value)}` !== b; }, before, { timeout: 5000 })
    .catch(error => { throw new Error('嵌入模式滚轮应平移画布', { cause: error }); });
  await uiSettled(frame);
  assert.equal(await page.evaluate(() => scrollY), 0, '嵌入模式滚轮不应滚动宿主页面');
  const panned = await cam();
  assert.equal(panned.split('|')[2], before.split('|')[2], '嵌入模式普通滚轮只平移不缩放');
  const wheels = await frame.evaluate(() => window.__wheels.map(e => ({ canvas: !!e.target?.closest?.('.excalidraw') })));
  assert.ok(wheels.length > 0 && wheels.every(w => w.canvas), `wheel 事件应落在画布上：${JSON.stringify(wheels)}`);
  // 宿主页面回到顶部，确认指针仍在 iframe 画布上，再发 Ctrl+滚轮（Chromium 里触控板捏合就是它）。
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(() => scrollY === 0);
  await frame.evaluate(() => { window.__wheels = []; });
  await page.mouse.move(40 + 200, 60 + 400);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -200); await page.keyboard.up('Control');
  await uiSettled(frame);
  const ctrl = await frame.evaluate(() => window.__wheels.map(e => ({ ctrl: e.ctrlKey, prevented: e.defaultPrevented, canvas: !!e.target?.closest?.('.excalidraw') })));
  assert.ok(ctrl.length > 0 && ctrl.every(w => w.ctrl && w.canvas), `Ctrl+滚轮应落在 iframe 画布上：${JSON.stringify(ctrl)}`);
  assert.notEqual((await cam()).split('|')[2], panned.split('|')[2], '嵌入模式 Ctrl+滚轮（触控板捏合）应缩放画布');
  // 全屏按钮：宿主没回 fullscreen-state 时不显示；宿主回了才显示，点击发请求，按宿主回执切换。
  assert.equal(await frame.locator('.dl-fs-toggle').count(), 0, '宿主未接入时不应显示全屏按钮');
  assert.equal(await frame.locator('.dl-zoom button').count(), 3, '无全屏支持时缩放区有三个按钮');
  await page.evaluate(() => {
    const f = document.getElementById('f');
    window.__fsReq = [];
    const reply = on => f.contentWindow.postMessage({ source: 'turing-host', type: 'fullscreen-state', on }, '*');
    window.addEventListener('message', e => {
      if (e.source !== f.contentWindow || e.data?.source !== 'turing' || e.data?.type !== 'fullscreen') return;
      window.__fsReq.push(e.data.on); reply(e.data.on);
    });
    reply(false);
  });
  const fs = frame.locator('.dl-fs-toggle');
  await fs.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await frame.locator('.dl-zoom button').count(), 4, '全屏支持时缩放区保留四个按钮');
  assert.deepEqual(await frame.locator('.dl-zoom > *').evaluateAll(els => els.map(el => el.getAttribute('aria-label') ?? el.className)),
    ['看全图', '缩小', 'dl-zoom-value', '放大', '全屏'], '嵌入全屏按钮排在放大按钮之后');
  assert.equal(await fs.getAttribute('aria-pressed'), 'false');
  await fs.click();
  await frame.waitForFunction(() => document.querySelector('.dl-fs-toggle')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5000 });
  await fs.click();
  await frame.waitForFunction(() => document.querySelector('.dl-fs-toggle')?.getAttribute('aria-pressed') === 'false', null, { timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.__fsReq), [true, false], '点击应向宿主请求进入、再退出全屏');
  // 嵌入全屏下无浮层可关时，按 Esc 通知宿主退出全屏。
  await fs.click();
  await frame.waitForFunction(() => document.querySelector('.dl-fs-toggle')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5000 });
  await frame.locator('.canvas-wrap').focus();
  await page.keyboard.press('Escape');
  await frame.waitForFunction(() => document.querySelector('.dl-fs-toggle')?.getAttribute('aria-pressed') === 'false', null, { timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.__fsReq), [true, false, true, false], '全屏且无浮层时按 Esc 应请求宿主退出全屏');
  // 总览时方向键向右进入第 1 步并打开讲解卡（不再停留在总览）。
  await frame.locator('.canvas-wrap').focus();
  await page.keyboard.press('ArrowRight');
  await frame.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 8000 })
    .catch(error => { throw new Error('嵌入总览按右键应进入第 1 步并打开讲解卡', { cause: error }); });
  assert.notEqual(await frame.evaluate(() => document.querySelector('.app')?.dataset.overview), '1', '进入步骤后应离开总览');
  // 从总览进入步骤后再返回，应回到无讲解卡的整图总览，而不是打开第 1 步卡片。
  await frame.locator('.canvas-wrap').focus();
  await page.keyboard.press('Backspace');
  await frame.waitForFunction(() => document.querySelector('.app')?.dataset.overview === '1', null, { timeout: 8000 })
    .catch(error => { throw new Error('从步骤返回应回到整图总览', { cause: error }); });
  assert.equal(await frame.locator('.dl-pr-card, .dl-pop, .dl-pr-bar').count(), 0, '返回总览后不应弹出第 1 步讲解卡或步骤条');
  await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1100; f.height = 700; });
  await frame.waitForFunction(() => window.__dlApi.getAppState().width === 1100, null, { timeout: 5000 });
  await waitFitted(frame, '从步骤返回总览后再改 iframe 尺寸', { width: 1100, height: 700 });
  assertFitted(await fitReport(frame), '从步骤返回总览后再改 iframe 尺寸', { width: 1100, height: 700 });
  assert.equal(await frame.locator('.dl-pr-card, .dl-pop, .dl-pr-bar').count(), 0, '改尺寸后仍应保持无卡总览');
  await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1280; f.height = 800; });
  await frame.waitForFunction(() => window.__dlApi.getAppState().width === 1280, null, { timeout: 5000 });

  // 3) iframe 初始尺寸为 0（懒加载/未展开的容器），之后才给尺寸：仍应整图居中。
  const hidden = await openHost(host, page, `${h.base}?embed=1&step=0`, { hidden: true });
  await hidden.waitForFunction(() => { const s = window.__dlApi.getAppState(); return s.width === 0 && s.height === 0; }, null, { polling: 50 });
  // 隐藏期间先来一次实时更新（原位重绘、保留镜头）：不能因此把首屏总览记成已取景。
  const applied = await hidden.evaluate(() => window.__dlLive?.applied ?? 0);
  fixture.lesson.steps[0].title += '（实时更新）';
  // 同时新增一个节点，走实时渐入路径（待取的首屏总览不能因此被跳过）。
  fixture.lesson.nodes.push({ id: 'embed_live_node', label: '实时新增节点', shape: 'rectangle', color: 'gray', diagram: fixture.lesson.nodes[0].diagram, step: 1 });
  fixture.updatedAt = '2099-01-01T00:00:09.000Z';
  await hidden.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await hidden.waitForFunction(n => (window.__dlLive?.applied ?? 0) > n, applied, { timeout: 12000 })
    .catch(error => { throw new Error('隐藏期间的实时更新应已应用', { cause: error }); });
  // The late-size overview fit uses whatever bbox is current when the iframe first becomes visible.
  // Wait until the live-added node has a stable box while the iframe is still 0x0, or the first
  // (and only) overview fit will be computed without it and leave a persistent center offset.
  await hidden.waitForFunction(() => {
    const el = window.__dlApi.getSceneElements().find(e => e.id === 'embed_live_node');
    const s = window.__dlApi.getAppState();
    return !!(el && !el.isDeleted && s.width === 0 && s.height === 0);
  }, null, { timeout: 8000 }).catch(error => { throw new Error('隐藏期间的实时新增节点应已进入场景且尺寸仍为 0', { cause: error }); });
  await hidden.evaluate(async () => {
    const box = () => {
      const el = window.__dlApi.getSceneElements().find(e => e.id === 'embed_live_node');
      return el ? `${el.x}|${el.y}|${el.width}|${el.height}` : '';
    };
    await new Promise((resolve, reject) => {
      let prev = '', same = 0, unchangedSince = performance.now();
      const start = performance.now();
      const tick = () => {
        const cur = box();
        const now = performance.now();
        if (cur && cur === prev) same++;
        else { same = 0; unchangedSince = now; prev = cur; }
        if (cur && same >= 4 && now - unchangedSince >= 200) resolve();
        else if (now - start >= 8000) reject(new Error('实时新增节点的包围盒未稳定'));
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  });
  await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1280; f.height = 800; });
  await hidden.waitForFunction(() => window.__dlApi.getAppState().width === 1280, null, { timeout: 5000 });
  await waitFitted(hidden, 'iframe 尺寸晚到');
  assertFitted(await fitReport(hidden), 'iframe 尺寸晚到');
  assert.equal(await hidden.locator('.dl-pr-card, .dl-pop, .dl-pr-bar').count(), 0, 'iframe 尺寸晚到后 step=0 仍不应弹出讲解卡或步骤条');
  assert.equal(await hidden.evaluate(() => document.querySelector('.app')?.dataset.overview), '1');

  // 4) 普通模式不变：滚轮仍由画布处理（平移）。
  const plain = await openHost(host, page, h.base);
  await cameraSettled(plain);
  const p0 = await plain.evaluate(() => window.__dlApi.getAppState().scrollY);
  await page.mouse.move(40 + 200, 60 + 400);
  await page.mouse.wheel(0, 300);
  await plain.waitForFunction(y => window.__dlApi.getAppState().scrollY !== y, p0, { timeout: 5000 })
    .catch(error => { throw new Error('普通模式滚轮应平移画布', { cause: error }); });
  assert.equal(await page.evaluate(() => scrollY), 0, '普通模式滚轮不应滚动宿主页面');
  // 「看全图」之后改尺寸：重新取总览时沿用整图缩放，不退回首屏的 60% 下限。
  await plain.getByRole('button', { name: '看全图', exact: true }).click();
  await cameraSettled(plain);
  const full = await fitReport(plain);
  await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1200; f.height = 760; });
  await plain.waitForFunction(() => window.__dlApi.getAppState().width === 1200, null, { timeout: 5000 });
  await cameraSettled(plain);
  const resized = await fitReport(plain);
  const tol = 3, inside = r => r.box.left >= r.safe.left - tol && r.box.right <= r.safe.right + tol && r.box.top >= r.safe.top - tol && r.box.bottom <= r.safe.bottom + tol;
  assert.ok(inside(full), `看全图应装下整张图：${JSON.stringify(full)}`);
  assert.ok(inside(resized) && resized.zoom <= full.zoom + 1e-6, `看全图后改尺寸仍应装下整张图：${JSON.stringify({ full: full.zoom, resized })}`);
  // 普通模式无起始参数：走自动打开，不走 startApplied。iframe 初始 0×0 先不记账，尺寸到位后应弹出讲解卡。
  const latePlain = await openHost(host, page, h.base, { hidden: true });
  await latePlain.waitForFunction(() => { const s = window.__dlApi.getAppState(); return s.width === 0 && s.height === 0; }, null, { polling: 50 });
  assert.equal(await latePlain.evaluate(() => document.querySelector('.dl-pr-card, .dl-pop') ? 'open' : null), null, '0×0 时先不点开讲解');
  await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1280; f.height = 800; });
  await latePlain.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 8000 })
    .catch(error => { throw new Error('iframe 尺寸晚到后讲解卡片应照常显示', { cause: error }); });

  // 5) ?embed=1 默认点开第 1 步第 1 个子点；?step=2&point=2 点开对应子点。高亮、镜头、讲解卡和读者在目录里点同一个子点一致。
  const view = f => f.evaluate(() => {
    const s = window.__dlApi.getAppState(), card = document.querySelector('.dl-pr-card');
    const marks = window.__dlApi.getSceneElements().filter(e => !e.isDeleted && !/^[\w-]{21}$/.test(e.id)) // 随机 id 的装饰元素每次不同，只比课程元素
      .map(e => `${e.id}:${e.strokeColor}:${e.strokeWidth}:${e.opacity}`).sort().join('|');
    return { step: card?.dataset.step, point: card?.dataset.point, tag: card?.dataset.tag,
      cam: [s.scrollX, s.scrollY, Number(s.zoom.value)], marks, diagram: window.__dlDiag?.current };
  });
  const settled = async f => { await f.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 8000 }); await cameraSettled(f); await cameraSettled(f); };
  let firstClicked = null, lastClicked = null;
  for (const [query, start] of [['?embed=1', { step: 1, point: 1 }], ['?embed=1&step=2&point=2', { step: 2, point: 2 }], ['?embed=1&step=99&point=99', { step: 99, point: 99 }]]) {
    const target = resolveStart(fixture.lesson.steps, start);
    const auto = await openHost(host, page, `${h.base}${query}`);
    await settled(auto);
    const opened = await view(auto);
    assert.equal(opened.step, String(target.stepId), `${query}: 应点开第 ${target.stepId} 步`);
    assert.equal(opened.point, target.pointId ?? '', `${query}: 应点开子点 ${target.pointId}`);
    const manual = await openHost(host, page, `${h.base}?embed=1&step=0`);
    await cameraSettled(manual);
    await revealTocPoint(manual, target.pointId);
    await manual.locator(target.pointId ? `.dl-toc-sub[data-point="${target.pointId}"]` : `.dl-toc-row[data-step="${target.stepId}"]:not(.dl-toc-sub)`).click();
    await settled(manual);
    const clicked = await view(manual);
    firstClicked ??= clicked;
    lastClicked = clicked;
    assert.equal(opened.tag, clicked.tag, `${query}: 讲解卡应与点目录一致`);
    assert.equal(opened.diagram, clicked.diagram, `${query}: 所在图应一致`);
    assert.equal(opened.marks, clicked.marks, `${query}: 高亮应与点目录一致`);
    assert.ok(opened.cam.every((v, i) => Math.abs(v - clicked.cam[i]) < 1e-3 * Math.max(1, Math.abs(v))), `${query}: 镜头应与点目录一致：${JSON.stringify([opened.cam, clicked.cam])}`);
  }
  // 回归（2026-11-13，#181 全套里 step=99 镜头差 116 的间歇失败）：字体晚到、取景比点开晚一拍时，卡片避让曾拿取景前的镜头
  // 判断——要么取景前先平移一次（用掉每个子点一次的名额），要么取景后再平移 116。现在取景尚未开始（已请求、镜头还没动）时卡片只放临时位置不定格：
  // 镜头只走一段取景（每一帧缩放都在变，没有纯平移），最终与点目录一致。字体延迟 2.5s，连开 3 次。
  {
    const delayFonts = async route => { await new Promise(resolve => setTimeout(resolve, 2500)); await route.continue().catch(() => {}); };
    const context = page.context();
    await context.addInitScript(() => {
      if (!location.search.includes('embed=1&step=99')) return;
      const trace = window.__camTrace = [];
      const tick = () => { const s = window.__dlApi?.getAppState();
        if (s) { const cur = [s.scrollX, s.scrollY, Number(s.zoom.value)], last = trace.at(-1); if (!last || cur.some((v, i) => v !== last[i])) trace.push(cur); }
        if (trace.length < 2000) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    await context.route(/\.(woff2?|ttf)(\?|$)/, delayFonts);
    try {
      for (let i = 0; i < 3; i++) {
        const late = await openHost(host, page, `${h.base}?embed=1&step=99&point=99`);
        await settled(late);
        const v = await view(late), trace = await late.evaluate(() => window.__camTrace);
        const pans = trace.slice(1).filter((cur, k) => cur[2] === trace[k][2] && Math.hypot(cur[0] - trace[k][0], cur[1] - trace[k][1]) >= 1);
        assert.equal(pans.length, 0, `字体晚到 #${i}：取景之外不应再平移镜头（${pans.length} 帧纯平移）：${JSON.stringify(pans.slice(0, 3))}`);
        assert.ok(v.cam.every((x, k) => Math.abs(x - lastClicked.cam[k]) < 1e-3 * Math.max(1, Math.abs(x))), `字体晚到 #${i}：镜头应与点目录一致：${JSON.stringify([v.cam, lastClicked.cam])}`);
      }
    } finally { await context.unroute(/\.(woff2?|ttf)(\?|$)/, delayFonts); }
  }
  // 「本步结论」灰框：有 gist 也不再渲染，嵌入和独立访问都一样（只改显示，数据和协议不变）。
  const gistTarget = resolveStart(fixture.lesson.steps, { step: 1, point: 1 });
  const gistStep = fixture.lesson.steps.find(s => s.id === gistTarget.stepId);
  assert.ok((gistTarget.pointId ? gistStep.points.find(p => p.id === gistTarget.pointId).gist : gistStep.gist)?.trim(), 'fixture 第 1 步第 1 个子点应有 gist');
  const embedded = await openHost(host, page, `${h.base}?embed=1`);
  await settled(embedded);
  assert.equal(await embedded.locator('.dl-takeaway').count(), 0, '嵌入时不显示本步结论');
  await page.goto(`${h.base}?step=1&point=1`, { waitUntil: 'domcontentloaded' });
  await page.locator('.dl-pr-card').first().waitFor({ state: 'visible', timeout: 8000 })
    .catch(error => { throw new Error('独立访问应显示讲解卡', { cause: error }); });
  assert.equal(await page.locator('.dl-takeaway').count(), 0, '独立访问也不显示本步结论');
  // iframe 初始 0×0：尺寸到位后再点开子点。
  const late = await openHost(host, page, `${h.base}?embed=1`, { hidden: true });
  await late.waitForFunction(() => { const s = window.__dlApi.getAppState(); return s.width === 0 && s.height === 0; }, null, { polling: 50 });
  assert.equal(await late.evaluate(() => document.querySelector('.dl-pr-card, .dl-pop') ? 'open' : null), null, '0×0 时先不点开讲解');
  await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1280; f.height = 800; });
  await settled(late);
  const firstTarget = resolveStart(fixture.lesson.steps, { step: 1, point: 1 });
  const lateView = await view(late);
  assert.equal(lateView.point, firstTarget.pointId ?? '', 'iframe 尺寸晚到后应点开第 1 步第 1 个子点');
  assert.equal(lateView.marks, firstClicked.marks, 'iframe 尺寸晚到后高亮应与点目录一致');
  assert.ok(lateView.cam.every((v, i) => Math.abs(v - firstClicked.cam[i]) < 1e-3 * Math.max(1, Math.abs(v))), `iframe 尺寸晚到后镜头应与点目录一致：${JSON.stringify([lateView.cam, firstClicked.cam])}`);
  // 嵌入矮 iframe（1280×480，若按窄屏判定会切到 compact）仍用桌面布局，并照样点开第 1 步。
  const short = await openHost(host, page, `${h.base}?embed=1`, { short: true });
  await settled(short);
  const shortView = await view(short);
  assert.equal(shortView.point, firstTarget.pointId ?? '', '矮 iframe（1280×480）也应点开第 1 步第 1 个子点');
  assert.equal(await short.locator('.dl-pop, .dl-toc-fab').count(), 0, '嵌入矮 iframe 应保持桌面布局，不出现窄屏底部卡或目录按钮');
  assert.ok(await short.locator('.dl-pr-card').count(), '嵌入矮 iframe 应使用桌面讲解卡');

  // 6) chrome=0：隐藏目录、设置、状态点和缩放；嵌入总览整图贴边铺满，不裁切。
  const chromeOff = await openHost(host, page, `${h.base}?embed=1&step=0&chrome=0`);
  await cameraSettled(chromeOff);
  assert.equal(await chromeOff.evaluate(() => document.documentElement.dataset.chrome), '0');
  assert.equal(await chromeOff.locator('.dl-pr-card, .dl-pop, .dl-toc-fab, .dl-overview-toc, .dl-settings-btn, .dl-zoom, .dl-status-slot, .dl-stream-slot').count(), 0,
    'chrome=0 总览应隐藏讲解卡和浮动控件');
  const chromeFit = await fitReport(chromeOff);
  assertFitted(chromeFit, 'chrome=0 总览');
  assert.equal(chromeFit.pad?.top, 12, `嵌入总览应使用 12px 边距，实际 ${JSON.stringify(chromeFit.pad)}`);
  assert.ok(chromeFit.zoom <= 1 + 1e-6, `嵌入总览缩放不应超过 1.0：${chromeFit.zoom}`);
  // 四周相对 iframe 的实际边距应大约是 12px（允许镜头取整误差）。
  const edges = {
    left: chromeFit.box.left,
    right: chromeFit.width - chromeFit.box.right,
    top: chromeFit.box.top,
    bottom: chromeFit.height - chromeFit.box.bottom,
  };
  for (const [name, value] of Object.entries(edges)) {
    assert.ok(value >= 8 - 1, `${name} 边距过小可能被裁切：${value} ${JSON.stringify(chromeFit)}`);
  }
  assert.ok(Math.min(edges.left, edges.right, edges.top, edges.bottom) <= 16,
    `至少一边应贴到约 12px 边距内，实际 ${JSON.stringify(edges)}`);

  // chrome=0 进入步骤后，讲解卡可以出现，但目录/设置/缩放仍应隐藏。
  await chromeOff.locator('.canvas-wrap').focus();
  await page.keyboard.press('ArrowRight');
  await chromeOff.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 8000 })
    .catch(error => { throw new Error('chrome=0 总览按右键应打开讲解卡', { cause: error }); });
  assert.equal(await chromeOff.locator('.dl-pr-toc-btn, .dl-overview-toc, .dl-toc-fab, .dl-settings-btn, .dl-zoom, .dl-status-slot').count(), 0,
    'chrome=0 进入步骤后仍应隐藏目录和浮动控件');

  // ?embed=1&chrome=0（默认第 1 步）同样不显示目录按钮。
  const chromeStep = await openHost(host, page, `${h.base}?embed=1&chrome=0`);
  await chromeStep.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await chromeStep.locator('.dl-pr-toc-btn, .dl-overview-toc, .dl-toc-fab, .dl-settings-btn, .dl-zoom').count(), 0,
    'embed=1&chrome=0 默认打开讲解卡时也不显示目录和浮动控件');

  // 总览切到第二张图：仍保持总览，整图装进安全区，不走入口 0.6 镜头以免裁切。
  {
    const switchFrame = await openHost(host, page, `${h.base}?embed=1&step=0&chrome=0`);
    await cameraSettled(switchFrame);
    if (await switchFrame.locator('.dl-diagram-tab').count() >= 2) {
      await switchFrame.locator('.dl-diagram-tab').nth(1).click();
      await cameraSettled(switchFrame);
      assert.equal(await switchFrame.evaluate(() => document.querySelector('.app')?.dataset.overview), '1', '总览切图后仍应处于总览');
      assert.equal(await switchFrame.locator('.dl-pr-card, .dl-pop, .dl-pr-bar').count(), 0, '总览切图后不应弹出讲解卡');
      const switched = await fitReport(switchFrame);
      assertFitted(switched, '总览切到第二张图');
      assert.ok(switched.box.right <= switched.width + 3 && switched.box.bottom <= switched.height + 3,
        `总览切图后整张图不应被裁切：${JSON.stringify(switched)}`);
    }
  }

  // 第一步带 frames 时，总览也不应套用首步焦点去加粗描边。
  const framedLesson = structuredClone(fixture);
  const firstStep = framedLesson.lesson.steps[0];
  const focusId = firstStep.focus?.[0] || firstStep.points?.[0]?.focus?.[0] || framedLesson.lesson.nodes[0]?.id;
  assert.ok(focusId, 'fixture 应有可聚焦的节点，才能验证总览不套用 frames 焦点');
  firstStep.frames = [{ id: 'embed-overview-frame', title: '总览不应套用', text: '总览不应套用', focus: [focusId] }];
  const framedPage = await h.openPage({ fixture: framedLesson, viewport: { width: 1600, height: 1100 }, keepAutoNarration: true });
  try {
    const framedFrame = await openHost(host, framedPage, `${h.base}?embed=1&step=0`);
    await cameraSettled(framedFrame);
    assert.equal(await framedFrame.evaluate(() => document.querySelector('.app')?.dataset.overview), '1');
    const thick = await framedFrame.evaluate(id => window.__dlApi.getSceneElements()
      .filter(e => !e.isDeleted && (e.id === id || e.strokeWidth >= 4))
      .map(e => ({ id: e.id, strokeWidth: e.strokeWidth })), focusId);
    assert.equal(await framedFrame.locator('.dl-pr-card, .dl-pop').count(), 0);
    assert.ok(thick.every(el => el.strokeWidth < 4), `总览不应套用第一步 frames 把描边加粗：${JSON.stringify(thick)}`);
  } finally { await h.closePage(framedPage); }

  // 总览时点击图中对象（不经过目录）也应离开总览并打开讲解卡。
  {
    const clickFrame = await openHost(host, page, `${h.base}?embed=1&step=0`);
    await cameraSettled(clickFrame);
    const pos = await clickFrame.evaluate(() => {
      const el = window.__dlApi.getSceneElements().find(e => !e.isDeleted && e.id === 'station_002');
      if (!el) return null;
      const s = window.__dlApi.getAppState(), z = Number(s.zoom.value);
      return { x: (el.x + (el.width || 40) / 2 + s.scrollX) * z, y: (el.y + (el.height || 40) / 2 + s.scrollY) * z };
    });
    assert.ok(pos, 'fixture 应有 station_002 供点击');
    await clickFrame.locator('.canvas-wrap').click({ position: pos });
    await clickFrame.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 8000 })
      .catch(error => { throw new Error('总览点击图中对象应打开讲解卡', { cause: error }); });
    assert.notEqual(await clickFrame.evaluate(() => document.querySelector('.app')?.dataset.overview), '1', '点击对象后应离开总览');
    await clickFrame.locator('.canvas-wrap').focus();
    await page.keyboard.press('Backspace');
    await clickFrame.waitForFunction(() => document.querySelector('.app')?.dataset.overview === '1', null, { timeout: 8000 })
      .catch(error => { throw new Error('点击对象进入步骤后返回，应一次回到整图总览', { cause: error }); });
    assert.equal(await clickFrame.locator('.dl-pr-card, .dl-pop, .dl-pr-bar').count(), 0, '点击对象后再返回，第一次就不应弹出讲解卡');
  }

  // 桌面总览打开目录后，关闭按钮不能被设置按钮挡住。
  {
    const tocFrame = await openHost(host, page, `${h.base}?embed=1&step=0`);
    await cameraSettled(tocFrame);
    await tocFrame.locator('.dl-overview-toc').click();
    await tocFrame.locator('#dl-toc-panel').waitFor({ state: 'visible', timeout: 5000 });
    assert.ok(await tocFrame.evaluate(() => document.activeElement?.closest('#dl-toc-panel')), '打开目录后焦点应进入目录面板');
    await tocFrame.locator('.dl-toc-collapse').click();
    await tocFrame.locator('#dl-toc-panel').waitFor({ state: 'hidden', timeout: 5000 })
      .catch(error => { throw new Error('点击目录关闭按钮应关掉目录，而不是打开设置', { cause: error }); });
    assert.equal(await tocFrame.locator('#dl-settings-menu').count(), 0, '关闭目录时不应点到设置按钮');
    await tocFrame.locator('.dl-overview-toc').click();
    await tocFrame.locator('#dl-toc-panel').waitFor({ state: 'visible', timeout: 5000 });
    await tocFrame.locator('#dl-toc-panel').press('ArrowDown');
    assert.equal(await tocFrame.evaluate(() => document.querySelector('.app')?.dataset.overview), '1', '目录打开时方向键不应进入第 1 步');
    assert.equal(await tocFrame.locator('#dl-toc-panel').isVisible(), true, '目录打开时方向键不应关掉目录并开始讲解');
    await tocFrame.locator('#dl-toc-panel').press('Escape');
    await tocFrame.locator('#dl-toc-panel').waitFor({ state: 'hidden', timeout: 5000 })
      .catch(error => { throw new Error('桌面总览打开目录后按 Esc 应关闭目录', { cause: error }); });
    assert.equal(await tocFrame.locator('#dl-settings-menu').count(), 0, 'Esc 关闭目录时不应打开设置');
  }

  // 进入步骤后先改 iframe 尺寸再返回总览：应按新尺寸重新取整图，不能恢复旧镜头裁切。
  {
    const stale = await openHost(host, page, `${h.base}?embed=1&step=0`, { width: 1280, height: 800 });
    await cameraSettled(stale);
    await stale.locator('.canvas-wrap').focus();
    await page.keyboard.press('ArrowRight');
    await stale.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 8000 });
    await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1024; f.height = 768; });
    await stale.waitForFunction(() => window.__dlApi.getAppState().width === 1024, null, { timeout: 5000 });
    await stale.locator('.canvas-wrap').focus();
    await page.keyboard.press('Backspace');
    await stale.waitForFunction(() => document.querySelector('.app')?.dataset.overview === '1', null, { timeout: 8000 })
      .catch(error => { throw new Error('改尺寸后再返回应回到总览', { cause: error }); });
    await waitFitted(stale, '进入步骤后先改尺寸再返回总览', { width: 1024, height: 768 });
    assertFitted(await fitReport(stale), '进入步骤后先改尺寸再返回总览', { width: 1024, height: 768 });
    assert.equal(await stale.locator('.dl-pr-card, .dl-pop, .dl-pr-bar').count(), 0, '改尺寸后返回总览仍不应弹出讲解卡');
  }

  // 总览时把 iframe 从桌面尺寸收到 compact 断点，仍应按整图取景，不能退到 0.6 入口镜头。
  {
    const short = await openHost(host, page, `${h.base}?embed=1&step=0`, { width: 1280, height: 800 });
    await waitFitted(short, '缩小前的桌面总览');
    assertFitted(await fitReport(short), '缩小前的桌面总览');
    await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1280; f.height = 480; });
    await short.waitForFunction(() => window.__dlApi.getAppState().height === 480, null, { timeout: 5000 });
    await waitFitted(short, '总览跨 compact 断点改尺寸', { width: 1280, height: 480 });
    assertFitted(await fitReport(short), '总览跨 compact 断点改尺寸', { width: 1280, height: 480 });
  }

  // 嵌入改 iframe 尺寸：用户未操作时重新适配；已缩放/平移或换过步则保持视角。
  {
    const fresh = await openHost(host, page, `${h.base}?embed=1&step=0`, { width: 1280, height: 800 });
    await cameraSettled(fresh);
    const camOf = f => f.evaluate(() => { const s = window.__dlApi.getAppState(); return `${s.scrollX}|${s.scrollY}|${Number(s.zoom.value)}`; });
    await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1100; f.height = 700; });
    await fresh.waitForFunction(() => window.__dlApi.getAppState().width === 1100, null, { timeout: 5000 });
    await waitFitted(fresh, '未操作时改尺寸应重新适配', { width: 1100, height: 700 });
    assertFitted(await fitReport(fresh), '未操作时改尺寸应重新适配', { width: 1100, height: 700 });

    // 默认 embed=1 会自动定位第 1 步，这不是用户操作：改尺寸仍应重新取景。
    const autoStart = await openHost(host, page, `${h.base}?embed=1`, { width: 1280, height: 800 });
    await settled(autoStart);
    const beforeAuto = await camOf(autoStart);
    await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1100; f.height = 700; });
    await autoStart.waitForFunction(() => window.__dlApi.getAppState().width === 1100, null, { timeout: 5000 });
    await cameraSettled(autoStart);
    assert.notEqual(await camOf(autoStart), beforeAuto, '默认打开第 1 步后、用户未操作时改尺寸应重新取景');

    // 默认定位之后手动切到另一张图，算换步：再改尺寸应保持视角。
    // 当前 tab 用 class "on" 和 aria-selected，没有 aria-current；:not([aria-current]) 会误点到当前图，切图未发生、标记未置上。
    const switched = await openHost(host, page, `${h.base}?embed=1`, { width: 1280, height: 800 });
    await settled(switched);
    const beforeDiag = await switched.evaluate(() => document.querySelector('.dl-diagram-tab.on')?.getAttribute('data-diagram'));
    const otherTab = switched.locator('.dl-diagram-tab:not(.on)').first();
    assert.ok(await otherTab.count(), 'fixture 应有至少两张图，才能覆盖手动切图');
    await otherTab.click();
    await switched.waitForFunction(id => document.querySelector('.dl-diagram-tab.on')?.getAttribute('data-diagram') !== id, beforeDiag, { timeout: 8000 })
      .catch(error => { throw new Error('应切到另一张图', { cause: error }); });
    await cameraSettled(switched);
    const afterSwitch = await camOf(switched);
    await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1100; f.height = 700; });
    await switched.waitForFunction(() => window.__dlApi.getAppState().width === 1100, null, { timeout: 5000 });
    await uiSettled(switched);
    assert.equal(await camOf(switched), afterSwitch, '手动切图后再改 iframe 尺寸应保持当前视角');

    const zoomed = await openHost(host, page, `${h.base}?embed=1&step=0`, { width: 1280, height: 800 });
    await cameraSettled(zoomed);
    await page.mouse.move(40 + 200, 60 + 400);
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -200); await page.keyboard.up('Control');
    await uiSettled(zoomed);
    const afterZoom = await camOf(zoomed);
    await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1024; f.height = 768; });
    await zoomed.waitForFunction(() => window.__dlApi.getAppState().width === 1024, null, { timeout: 5000 });
    await uiSettled(zoomed);
    assert.equal(await camOf(zoomed), afterZoom, '已经缩放后再改 iframe 尺寸应保持当前视角');

    for (const [text, factor] of [['缩小', 1 / 1.2], ['放大', 1.2]]) {
      const buttonZoom = await openHost(host, page, `${h.base}?embed=1&step=0`, { width: 1280, height: 800 });
      await cameraSettled(buttonZoom);
      const zoom = Number((await camOf(buttonZoom)).split('|')[2]);
      await buttonZoom.getByRole('button', { name: text, exact: true }).click();
      await cameraSettled(buttonZoom);
      const afterButton = await camOf(buttonZoom), actual = Number(afterButton.split('|')[2]);
      assert.ok(Math.abs(actual - zoom * factor) < 1e-6, `嵌入「${text}」按 1.2 倍调整缩放：${zoom} → ${actual}`);
      const value = buttonZoom.locator('.dl-zoom-value');
      assert.deepEqual(await value.evaluate(el => [el.tagName, el.tabIndex, el.getAttribute('role')]), ['SPAN', -1, null], '嵌入百分比仍是不可聚焦的普通文本');
      assert.equal((await value.innerText()).trim(), `${Math.round(actual * 100)}%`);
      await value.click(); await cameraSettled(buttonZoom);
      assert.equal(await camOf(buttonZoom), afterButton, '嵌入点击百分比不改变镜头');
      await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1100; f.height = 700; });
      await buttonZoom.waitForFunction(() => window.__dlApi.getAppState().width === 1100, null, { timeout: 5000 });
      await cameraSettled(buttonZoom); await uiSettled(buttonZoom);
      assert.equal(await camOf(buttonZoom), afterButton, `嵌入「${text}」记为手动操作，改尺寸不被自动取景拉回`);
    }

    // 缩放后再点「看全图」，应清掉操作标记，随后改尺寸重新贴边。
    const afterFit = await openHost(host, page, `${h.base}?embed=1&step=0`, { width: 1280, height: 800 });
    await cameraSettled(afterFit);
    await page.mouse.move(40 + 200, 60 + 400);
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -200); await page.keyboard.up('Control');
    await uiSettled(afterFit);
    await afterFit.getByRole('button', { name: '看全图', exact: true }).click();
    await cameraSettled(afterFit);
    await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1100; f.height = 700; });
    await afterFit.waitForFunction(() => window.__dlApi.getAppState().width === 1100, null, { timeout: 5000 });
    await waitFitted(afterFit, '看全图后改尺寸应重新适配', { width: 1100, height: 700 });
    assertFitted(await fitReport(afterFit), '看全图后改尺寸应重新适配', { width: 1100, height: 700 });

    const stepped = await openHost(host, page, `${h.base}?embed=1&step=0`, { width: 1280, height: 800 });
    await cameraSettled(stepped);
    await stepped.locator('.canvas-wrap').focus();
    await page.keyboard.press('ArrowRight');
    await stepped.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 8000 });
    await cameraSettled(stepped);
    const afterStep = await camOf(stepped);
    await page.evaluate(() => { const f = document.getElementById('f'); f.width = 1100; f.height = 700; });
    await stepped.waitForFunction(() => window.__dlApi.getAppState().width === 1100, null, { timeout: 5000 });
    await uiSettled(stepped);
    assert.equal(await camOf(stepped), afterStep, '已经换步后再改 iframe 尺寸应保持当前视角');
  }

  // 1440×900、800×500、iPad 1180×820：截图核对整图贴边、没有被裁掉。



  // 截图默认写到仓库 review/e2e（e2e 失败截图同一处），可用 EMBED_FIT_SHOTS 或 E2E_OUT 覆盖；不要默认写 /workspace。
  const shotDir = resolve(process.env.EMBED_FIT_SHOTS || process.env.E2E_OUT || 'review/e2e');
  await mkdir(shotDir, { recursive: true });
  const sizes = [
    { name: '1440x900', width: 1440, height: 900 },
    { name: '800x500', width: 800, height: 500 },
    { name: 'ipad-1180x820', width: 1180, height: 820 },
  ];
  for (const size of sizes) {
    await page.setViewportSize({ width: Math.max(size.width + 120, 400), height: Math.max(size.height + 100, 400) });
    const shotFrame = await openHost(host, page, `${h.base}?embed=1&step=0&chrome=0`, { width: size.width, height: size.height });
    await cameraSettled(shotFrame);
    assert.equal(await shotFrame.locator('.dl-pr-card, .dl-pop, .dl-toc-fab, .dl-overview-toc, .dl-settings-btn, .dl-zoom').count(), 0, `${size.name}: chrome=0 不应出现控件或讲解卡`);
    const report = await fitReport(shotFrame);
    assertFitted(report, size.name, size);
    const shotEdges = { left: report.box.left, right: report.width - report.box.right, top: report.box.top, bottom: report.height - report.box.bottom };
    for (const [name, value] of Object.entries(shotEdges)) {
      assert.ok(value >= 7, `${size.name} ${name} 边距过小，图可能被裁切：${value} ${JSON.stringify(report)}`);
    }
    const file = `${shotDir}/embed-fit-${size.name}.png`;
    await page.locator('#f').screenshot({ path: file });
    await writeFile(`${shotDir}/embed-fit-${size.name}.json`, JSON.stringify({ ...report, edges: shotEdges }, null, 2));
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}
