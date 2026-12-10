import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { cameraSettled } from '../helpers.mjs';
import { buildStreamPreview } from '../../build-stream-preview.mjs';
import { validateCourseSession, courseContentRevision } from '../../../src/lib/course-cache-schema.mjs';

export const name = 'ui-i18n';
export const tier = 'fast';
export const timeoutMs = 120_000;

// The regular suite uses a cloud build, which has no stream status badge.
// Exercise the real stream UI against a synthetic, loopback-only SSE publisher.
export async function run(h) {
  const streamDirectory = await buildStreamPreview(); // envDir:false; never discovers dotenv files.
  const session = validateCourseSession({ sessionId: 'ui-i18n-test', lesson: {
    title: '作者图解标题',
    nodes: [{ id: 'a', label: '作者节点', step: 1 }], edges: [],
    steps: [{ id: 1, title: '作者步骤标题', gist: '作者结论', narration: '作者正文保持原文。', focus: ['a'] }],
  } });
  const fixture = { ok: true, ...session };
  const scope = { ownerId: 'synthetic-i18n', streamId: 'ui-i18n-test' };
  const courseRevision = await courseContentRevision(session.lesson);
  const streams = new Set();
  const root = resolve(streamDirectory);
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (path.endsWith('/context')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, schemaVersion: 1, ...scope, permissions: { read: true } })); return;
    }
    if (path.endsWith('/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const common = { schemaVersion: 1, ...scope, epoch: 'i18n-epoch', courseRevision };
      for (const event of [{ ...common, seq: 0, kind: 'hello', needsSnapshot: true }, { ...common, seq: 1, kind: 'snapshot', session }]) {
        res.write(`event: turing-stream\ndata: ${JSON.stringify(event)}\n\n`);
      }
      streams.add(res); res.on('close', () => streams.delete(res)); return;
    }
    if (path.endsWith('/snapshot-request')) { res.writeHead(202); res.end('{}'); return; }
    const file = resolve(root, path === '/' ? 'index.html' : '.' + path);
    if (!file.startsWith(root + '/')) { res.writeHead(404); res.end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
        '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' })[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const base = `http://127.0.0.1:${server.address().port}/?stream=${scope.streamId}`;
  const pages = [];
  const ready = page => page.waitForFunction(() => document.querySelector('.dl-stream-status')?.dataset.phase === 'live'
    && document.querySelector('.dl-pr-card'));
  const check = async (page, locale) => {
    const en = locale === 'en';
    assert.equal(await page.locator('html').getAttribute('lang'), en ? 'en' : 'zh-CN', 'UI locale matches document language');
    assert.equal(await page.title(), en ? 'Turing' : '图灵 Turing');
    assert.equal(await page.getByRole('button', { name: en ? 'Settings' : '设置', exact: true }).count(), 1);
    assert.equal(await page.locator('.dl-stream-status').getAttribute('aria-label'), en
      ? 'Synced. This explainer is saved in your browser. Click to reconnect.'
      : '已同步：图解已保存在此浏览器中。 点击重新连接。');
    assert.equal(await page.locator('.dl-pr-card .dl-takeaway').count(), 0, '有 gist 也不显示本步结论');
    assert.equal(await page.locator('.dl-pr-count').innerText(), en ? 'Step 1' : '第 1 步');
    assert.equal(await page.locator('#dl-reader-title').innerText(), '作者步骤标题');
    assert.ok((await page.locator('#dl-reader-body').innerText()).includes('作者正文保持原文。'));
    const menu = page.locator('#dl-settings-menu');
    if (await menu.count()) assert.equal(await menu.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth
        && [...el.querySelectorAll('button')].every(button => button.scrollWidth <= button.clientWidth);
    }), true, 'localized settings fit the viewport without clipping text');
  };
  try {
    const page = await h.openPage({ base, fixture, locale: 'zh-CN', viewport: { width: 1440, height: 900 } }); pages.push(page);
    await ready(page); await check(page, 'zh');
    await cameraSettled(page);
    const reading = () => page.evaluate(() => {
      const state = window.__dlApi.getAppState(), card = document.querySelector('.dl-pr-card');
      return { step: card.dataset.step, point: card.dataset.point, diagram: window.__dlDiag.current,
        scrollX: state.scrollX, scrollY: state.scrollY, zoom: state.zoom.value };
    });
    const before = await reading();
    assert.equal(await page.evaluate(() => localStorage.getItem('turing.locale')), null, 'first visit uses browser preference');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    assert.equal(await page.getByRole('radiogroup', { name: '语言 / Language', exact: true }).count(), 1);
    const radios = page.locator('#dl-settings-menu [role="radio"]');
    await radios.nth(0).focus();
    for (const index of [1, 2, 3, 4, 5]) {
      await page.keyboard.press('ArrowDown');
      assert.equal(await radios.nth(index).evaluate(el => el === document.activeElement), true, 'menu arrows include font and language radios');
    }
    await page.keyboard.press('Space');
    await check(page, 'en');
    assert.deepEqual(await reading(), before, 'language choice preserves reading position and camera');
    assert.equal(await page.getByRole('radio', { name: 'English', exact: true }).getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByRole('radio', { name: '中文', exact: true }).getAttribute('aria-checked'), 'false');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.getByRole('radio', { name: '中文', exact: true }).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Home');
    assert.equal(await radios.nth(0).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('End'); // 最后一项是「快捷键」展开按钮（英文界面 Shortcuts）
    assert.equal(await page.getByRole('button', { name: 'Shortcuts', exact: true }).evaluate(el => el === document.activeElement), true);
    // 向上逐项经过复制链接、搜索讲解，回到 English 单选按钮。
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.getByRole('button', { name: 'Copy link to here', exact: true }).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.getByRole('button', { name: /Search explanations/ }).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('ArrowUp');
    assert.equal(await radios.nth(5).evaluate(el => el === document.activeElement), true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready(page); await check(page, 'en');
    assert.equal(await page.evaluate(() => localStorage.getItem('turing.locale')), 'en', 'English persists after reload');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('radio', { name: '中文', exact: true }).click();
    await check(page, 'zh');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready(page); await check(page, 'zh');

    const english = await h.openPage({ base, fixture, locale: 'en-US', viewport: { width: 1024, height: 768 }, touch: true }); pages.push(english);
    await ready(english); await check(english, 'en');
    assert.equal(await english.evaluate(() => localStorage.getItem('turing.locale')), null, 'fresh en-US context has no saved choice');
    await english.getByRole('button', { name: 'Settings', exact: true }).tap();
    await check(english, 'en');
  } finally {
    for (const page of pages) await h.closePage(page);
    for (const response of streams) response.end();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}
