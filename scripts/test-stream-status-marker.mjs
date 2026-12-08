// Browser proof for the compact stream marker's auth and storage failures.
// Uses the local stream build and loopback responses only. No production account.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { chromium } from 'playwright';
import { buildStreamPreview } from './build-stream-preview.mjs';
import { validateCourseSession, courseContentRevision } from '../src/lib/course-cache-schema.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
import { uiSettled } from './e2e/helpers.mjs';

// 原状态回归 + 三种触摸视口、中英双语的布局回归。
const deadline = setTimeout(() => { console.error('FAIL stream status marker: 90s deadline'); process.exit(1); }, 90000);
const streamDirectory = await buildStreamPreview();
let blockedRequests = 0;
let connectedRequests = 0, network = 'hold';
const held = new Set(), streams = new Set();
let markHeld;
const contextHeld = new Promise(resolve => { markHeld = resolve; });
const scope = { ownerId: 'synthetic-owner', streamId: 'connected' };
// 仅内存流快照，不调用会话创建接口；流协议的严格白名单没有 test 字段。
const session = validateCourseSession({ sessionId: 'marker-test', lesson: { title: '状态测试图解',
  diagrams: [{ id: 'module', title: '模块图', kind: 'module' }, { id: 'flow', title: '链路图', kind: 'detail' }],
  nodes: [{ id: 'a', label: '入口', step: 1, diagram: 'module' }, { id: 'b', label: '结果', step: 2, diagram: 'flow' }], edges: [], steps: [
    { id: 1, title: '第一个动作', narration: '断连仍可阅读。', focus: ['a'] },
    { id: 2, title: '第二个动作', narration: '断连仍可导航。', focus: ['a'] },
  ] } });
const courseRevision = await courseContentRevision(session.lesson);
const contextResponse = res => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, schemaVersion: 1, ...scope, permissions: { read: true } }));
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/api/streams/connected/context') {
    connectedRequests++;
    if (network === 'hold') { held.add(res); res.on('close', () => held.delete(res)); markHeld(); }
    else if (network === 'offline') { res.writeHead(503); res.end(); }
    else contextResponse(res);
    return;
  }
  if (url.pathname === '/api/streams/connected/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const common = { schemaVersion: 1, ...scope, epoch: 'marker-epoch', courseRevision };
    for (const event of [{ ...common, seq: 0, kind: 'hello', needsSnapshot: true }, { ...common, seq: 1, kind: 'snapshot', session }]) {
      res.write(`event: turing-stream\ndata: ${JSON.stringify(event)}\n\n`);
    }
    streams.add(res); res.on('close', () => streams.delete(res)); return;
  }
  if (url.pathname === '/api/streams/connected/snapshot-request') {
    res.writeHead(202, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return;
  }
  if (url.pathname === '/api/streams/blocked/context') { blockedRequests++; res.writeHead(401); res.end(); return; }
  if (url.pathname === '/api/streams/stored/context') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, schemaVersion: 1, ownerId: 'turing-production', streamId: 'stored', permissions: { read: true } }));
    return;
  }
  const filename = resolve(streamDirectory, url.pathname === '/' ? 'index.html' : '.' + url.pathname);
  if (!filename.startsWith(resolve(streamDirectory) + '/')) { res.writeHead(404); res.end(); return; }
  try {
    const body = await readFile(filename);
    res.writeHead(200, { 'content-type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' })[extname(filename)] ?? 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  const read = () => page.evaluate(() => {
    const status = document.querySelector('.dl-stream-status');
    const mark = status?.querySelector('.dl-stream-status-mark');
    const style = mark ? getComputedStyle(mark) : null;
    const box = status?.getBoundingClientRect();
    return {
      phase: status?.dataset.phase ?? null,
      state: status?.dataset.state ?? null,
      reason: status?.dataset.reason ?? null,
      label: status?.getAttribute('aria-label') ?? '',
      reconnect: status?.querySelector('button')?.getAttribute('aria-label') ?? null,
      radius: style?.borderRadius ?? '',
      background: style?.backgroundColor ?? '',
      leftTop: !!box && box.right < innerWidth / 2 && box.top < 80 && box.width <= 44,
      topStrip: !!document.querySelector('main > .dl-stream-status'),
      inCorner: !!status?.closest('.dl-status-slot') && !status?.closest('.dl-corner') && !status?.closest('.dl-pr-bar'),
    };
  });
  await page.goto(origin + '/?stream=blocked', { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'auth-required');
  const auth = await read();
  assert.equal(auth.phase, 'auth-required');
  assert.equal(auth.state, 'error');
  assert.equal(auth.reason, 'unauthorized');
  assert.match(auth.label, /图解流暂不可用/);
  assert.equal(auth.reconnect, '重新连接');
  assert.equal(auth.radius, '1px');
  assert.equal(auth.background, 'rgb(224, 49, 49)');
  assert.equal(auth.topStrip, false);
  assert.equal(auth.leftTop, true);
  assert.equal(auth.inCorner, true);
  console.log('PASS auth-required marker is the red square in the top-left corner');
  const attempts = blockedRequests;
  await page.getByRole('button', {name:'重新连接', exact:true}).click();
  await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'auth-required');
  assert.ok(blockedRequests > attempts, 'retry performs a new context request');
  await page.setViewportSize({width:390,height:844});
  await page.locator('.dl-stream-slot .dl-stream-status').waitFor();
  assert.equal(await page.locator('.dl-stream-status').count(),1,'compact view has one accessible status marker');
  assert.equal(await page.getByRole('button',{name:'重新连接',exact:true}).count(),1);
  assert.equal((await read()).topStrip,false);


  const stored = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  await stored.addInitScript(() => { indexedDB.open = () => { throw new DOMException('denied', 'SecurityError'); }; });
  await stored.goto(origin + '/?stream=stored', { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  await stored.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'storage-error');
  const storage = await stored.evaluate(() => {
    const status = document.querySelector('.dl-stream-status');
    const mark = status.querySelector('.dl-stream-status-mark');
    const style = getComputedStyle(mark);
    return {
      reason: status.dataset.reason,
      label: status.getAttribute('aria-label'),
      radius: style.borderRadius,
      background: style.backgroundColor,
      topStrip: !!document.querySelector('main > .dl-stream-status'),
    };
  });
  assert.equal(storage.reason, 'cache-unavailable');
  assert.match(storage.label, /浏览器未能保存图解/);
  assert.equal(storage.radius, '1px');
  assert.equal(storage.background, 'rgb(224, 49, 49)');
  assert.equal(storage.topStrip, false);
  console.log('PASS storage-error marker is the red square after IndexedDB is denied');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/?stream=connected', { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.state === 'connecting');
  assert.match((await read()).label, /^连接中/);
  // Wait until the request is actually held before releasing it.
  await contextHeld;
  network = 'live'; for (const res of held) contextResponse(res);
  await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.state === 'synced');
  assert.match((await read()).label, /^已同步/);
  assert.equal(await page.locator('.dl-pr-card').getAttribute('data-tag'), '1', '首次打开默认第一步');
  assert.equal(await page.locator('.dl-pr-card #dl-reader-summary').isVisible(), true, '首次打开显示讲解');
  const prior = connectedRequests;
  await page.getByRole('button', { name: '重新连接', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.state === 'synced');
  assert.ok(connectedRequests > prior, '已同步图标也可点击重连');
  await page.route('**/api/streams/connected/events', route => route.abort());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.state === 'cached');
  assert.match((await read()).label, /^离线用缓存/);
  assert.equal(await page.locator('.dl-pr-card #dl-reader-summary').innerText(), '断连仍可阅读。');
  assert.equal(await page.locator('.dl-pr-card #dl-reader-summary').evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await page.getByText(/等待本地发送/).count(), 0);
  // 右栏已删除：目录收在底部胶囊的浮层里，先打开再点第二步。
  await page.locator('.dl-pr-toc-btn').click();
  await page.locator('.dl-pr-toc .dl-toc-row[data-step="2"]').click();
  assert.equal(await page.locator('.dl-pr-card').getAttribute('data-tag'), '2', 'SSE 被拦截后仍可导航');
  network = 'offline';
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.state === 'cached');
  assert.equal(await page.locator('.dl-pr-card #dl-reader-summary').innerText(), '断连仍可阅读。', 'context 不可用也先恢复缓存');
  console.log('PASS connecting/synced/cached/error states, live retry, initial narration and offline reload after blocked SSE');
  network = 'live';
  for (const [width, height] of [[393, 852], [360, 780], [852, 393]]) for (const locale of ['zh', 'en']) {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width, height }, isMobile: true, hasTouch: true });
    try {
      const mobile = await context.newPage();
      await mobile.goto(`${origin}/?stream=connected&lang=${locale}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await mobile.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.state === 'synced'
        && window.__dlApi?.getSceneElements().length > 0 && document.querySelector('.dl-diagram-tabs'));
      await mobile.evaluate(() => document.fonts.ready);
      await uiSettled(mobile, '.dl-compact-tools, .dl-diagram-tabs');
      const layout = await mobile.evaluate(() => {
        const selectors = ['.dl-toc-fab', '.dl-stream-status', '.dl-diagram-tabs'];
        const boxes = selectors.map(selector => {
          const el = document.querySelector(selector), r = el.getBoundingClientRect();
          return { selector, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        const button = document.querySelector('.dl-stream-status button').getBoundingClientRect();
        const fab = document.querySelector('.dl-toc-fab'), range = document.createRange(); range.selectNodeContents(fab);
        const text = range.getBoundingClientRect(), r = fab.getBoundingClientRect();
        return { boxes, touch: matchMedia('(pointer:coarse)').matches,
          retry: { width: button.width, height: button.height },
          fullText: text.left >= r.left && text.right <= r.right && fab.scrollWidth <= fab.clientWidth };
      });
      const label = `${width}x${height}/${locale}`;
      assert.ok(layout.touch && layout.retry.width >= 44 && layout.retry.height >= 44, `${label}: 状态点 44px 点按区域`);
      assert.ok(layout.fullText, `${label}: 目录文案完整显示`);
      for (const box of layout.boxes) assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height,
        `${label}: 控件在视口内 ${JSON.stringify(box)}`);
      for (let i = 0; i < layout.boxes.length; i++) for (let j = i + 1; j < layout.boxes.length; j++) {
        const a = layout.boxes[i], b = layout.boxes[j];
        assert.ok(Math.min(a.right, b.right) - Math.max(a.left, b.left) <= 1 || Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) <= 1,
          `${label}: 状态点、目录 FAB、图选择条不重叠 ${JSON.stringify({ a, b })}`);
      }
      await mobile.locator('.dl-toc-fab').tap();
      await uiSettled(mobile, '.dl-toc');
      assert.equal(await mobile.locator('.dl-stream-status').isVisible(), false, `${label}: 抽屉打开时状态点隐藏`);
      const close = mobile.locator('.dl-toc-collapse');
      assert.equal(await close.evaluate(el => {
        const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === el;
      }), true, `${label}: 关闭按钮可点`);
      await close.tap();
      await mobile.locator('.dl-toc').waitFor({ state: 'hidden' });
      assert.equal(await mobile.locator('.dl-stream-status').isVisible(), true, `${label}: 关闭抽屉恢复状态点`);
      console.log(`PASS compact stream layout ${label}: no overlap, full Contents, 44px retry, drawer close`);
    } finally { await context.close(); }
  }
} finally {
  clearTimeout(deadline);
  await browser.close();
  for (const res of [...held, ...streams]) res.end();
  server.closeAllConnections();
  await new Promise(resolveClose => server.close(resolveClose));
}
