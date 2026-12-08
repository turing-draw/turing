import { pickToc, waitNarration } from './e2e/helpers.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
// 隔离 fixture：PC/Pad 弹框里的讲解重点、分析默认折叠、原位更新和设置菜单。
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { freePort } from './lib/preview.mjs';
import { pointMoreFixture } from './fixtures/point-more.mjs';

import { stepAnalysisProgress } from './lib/step-analysis-progress.mjs';

const progress = stepAnalysisProgress();
progress.stage('server');
const port = await freePort();
process.env.VITE_TURING_MODE = 'cloud';
const server = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-reader-analysis', server: { host: '127.0.0.1', port, strictPort: true } });
let browser;
try {
  await server.listen();
  progress.stage('launch');
  browser = await chromium.launch({ headless: true });
  const base = JSON.parse(await readFile('scripts/fixtures/e2e-lesson.json', 'utf8'));
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 820, height: 1180 }]) {
    progress.viewport(viewport);
    const fixture = pointMoreFixture(base);
    fixture.lesson.steps[0].analysis = '**初始分析**与[出处](https://example.com/source)。';
    fixture.lesson.steps[0].gist = '请求经过两个进程';
    fixture.lesson.steps[0].narration = '- **去程**：[发送](node:link_001)。\n- **回程**：[接收](node:link_007)。\n- **易混点**：结果收集器按请求分别保存。';
    const page = await browser.newPage({ locale: 'zh-CN', viewport, reducedMotion: 'reduce' });
    await progress.watch(page);
    const layoutErrors = [];
    page.on('console', message => { if (/ELK 布局失败|回退 dagre|ELK layout failed|Falling back to dagre/i.test(message.text())) layoutErrors.push(message.text()); });
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/session/current') return route.fulfill({ json: fixture });
      if (path === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } });
      if (path === '/api/sessions') return route.fulfill({ json: [] });
      return route.fulfill({ json: { ok: true, mode: 'cloud' } });
    });
    progress.stage('navigation');
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    progress.stage('scene');
    await page.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0, null, { timeout: 30000 });
    // #43 的高度规则只在手机生效；单独恢复旧规则不改变 PC/Pad 布局和像素。
    progress.stage('fonts.ready');
    await page.evaluate(() => document.fonts.ready);
    progress.stage('narration');
    await pickToc(page, 1);
    await waitNarration(page);
    await page.waitForFunction(() => document.querySelector('.dl-pr-card .dl-pr-body'));
    const geometry = () => page.locator('.dl-pr-card').evaluate(el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
    progress.stage('geometry-pixels');
    const beforeGeometry = await geometry();
    const pixels = await page.screenshot();
    const oldHeight = await page.addStyleTag({ content: '@media (width < 700px) and (orientation:portrait) { .canvas-wrap-full { --pop-limit:calc(35 * var(--vh)); } }' });
    assert.deepEqual(await geometry(), beforeGeometry);
    assert.ok(pixels.equals(await page.screenshot()), '#43 不改变 PC/Pad 截图');
    await oldHeight.evaluate(el => el.remove());
    // 分析默认可见、接在正文后面、在正文滚动区内，没有开关（11-11 09:05，取代 #143 的默认折叠）。
    const body = page.locator('.dl-pr-card .dl-pop-body');
    assert.equal(await body.getByText('初始分析').isVisible(), true, '分析默认可见');
    assert.equal(await page.locator('.dl-pr-card details, .dl-pr-card summary').count(), 0, '分析没有开关');
    assert.equal(await body.evaluate(el => !!el.closest('.dl-pr-body')), true, '分析在正文滚动区内');
    assert.equal(await page.locator('.dl-pr-card .dl-analysis, .dl-pr-card .dl-analysis-tag').count(), 0, '分析不加标签、不单独成块（11-11 09:28）');
    const link = body.locator('a[href="https://example.com/source"]');
    assert.equal(await link.getAttribute('target'), '_blank', '站外链接新标签页打开');
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await link.locator('svg.dl-ext-icon').count(), 1, '站外链接带外链图标');
    progress.stage('revision');
    await page.waitForFunction(() => window.__dlLive?.rev?.startsWith('point-more-fixture|'));
    fixture.lesson.steps[0].analysis = '**更新分析**保留当前位置。';
    fixture.updatedAt = '2099-01-01T00:00:01.000Z';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() => document.querySelector('.dl-pr-card .dl-pop-body')?.textContent.includes('更新分析'), null, { timeout: 12000 });
    assert.equal(await body.getByText('更新分析').isVisible(), true, '原位更新后分析仍可见');
    assert.equal(await page.locator('.dl-pr-card .dl-takeaway').count(), 0, '有 gist 也不显示本步结论灰框');
    assert.equal(await body.getByText('请求经过两个进程').count(), 0, 'gist 文本不应出现在讲解卡里');
    const colors = await page.locator('.dl-pr-card .dl-direction-swatch').evaluateAll(elements => elements.map(el => el.style.background));
    const strokes = await page.evaluate(() => ['link_001', 'link_007'].map(id => window.__dlApi.getSceneElements().find(el => el.id === id).strokeColor));
    const rgb = hex => `rgb(${hex.slice(1).match(/../g).map(value => parseInt(value, 16)).join(', ')})`;
    assert.deepEqual(colors.map((value, i) => value.includes(rgb(strokes[i]))), [true, true], '去回程色块跟随实际连线描边');
    const spacing = await page.locator('.dl-pr-card .dl-reader-direction').evaluateAll(elements => elements.map(el => {
      const swatch = el.querySelector('.dl-direction-swatch').getBoundingClientRect();
      const label = el.querySelector('strong').getBoundingClientRect();
      return label.left - swatch.right;
    }));
    assert.ok(spacing.every(gap => gap >= 4), '紧凑列表的色块不能压到正文');
    const contained = await page.locator('.dl-pr-card .dl-reader-direction').evaluateAll(elements => elements.map(el => {
      const swatch = el.querySelector('.dl-direction-swatch').getBoundingClientRect(), row = el.getBoundingClientRect();
      return swatch.top >= row.top - 1 && swatch.bottom <= row.bottom + 1 && swatch.left >= row.left - 1 && swatch.height > 0;
    }));
    assert.deepEqual(contained, contained.map(() => true), '每个去回程色块定位在自己的条目内');
    assert.equal(await page.locator('.dl-pr-card .dl-reader-hint').count(), 1);
    if (process.env.OUT) {
      await mkdir(process.env.OUT, { recursive: true });
      await page.screenshot({ path: `${process.env.OUT}/emphasis-${viewport.width}x${viewport.height}.png` });
    }
    // 右上角「设置」只有「外观」亮色/暗色切换（11-11 09:38 删掉回到第一步）。
    assert.equal(await page.locator('.theme-toggle').isVisible(), false, '主题入口收在设置菜单');
    progress.stage('settings');
    const settings = page.getByRole('button', { name: '设置', exact: true });
    await settings.click();
    assert.ok(await page.locator('#dl-settings-menu button').evaluateAll(elements => elements.every(el => el.scrollWidth <= el.clientWidth)), '菜单文字完整显示');
    await page.getByRole('radio', { name: '暗色', exact: true }).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#dl-settings-menu').count(), 0, 'Esc 关闭菜单');
    assert.equal(await page.locator('.dl-pr-card .dl-pr-body').isVisible(), true, 'Esc 只关闭菜单');
    progress.stage('reselect');
    await pickToc(page, 2);
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.step === '2');
    await settings.click();
    if (process.env.OUT) await page.screenshot({ path: `${process.env.OUT}/menu-${viewport.width}x${viewport.height}.png` });
    assert.equal(await page.locator('#dl-settings-menu').getByText('回到第一步').count(), 0, '设置里没有回到第一步');
    await page.keyboard.press('Escape');
    await pickToc(page, 1);
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.step === '1' && !document.querySelector('.dl-pr-card')?.dataset.point);
    await waitNarration(page);
    assert.equal(await page.locator('.dl-pr-card .dl-pop-body').getByText('更新分析').isVisible(), true, '重新进入分析直接可见');
    await pickToc(page, 2);
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.step === '2');
    await pickToc(page, 1);
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.step === '1');
    await waitNarration(page);
    assert.equal(await page.locator('.dl-pr-card .dl-pop-body').getByText('更新分析').isVisible(), true, '再回到该项分析仍可见');
    assert.equal(await page.locator('.dl-pr-card details, .dl-pr-card summary').count(), 0, '往返后也没有分析开关');
    assert.deepEqual(layoutErrors, [], '浏览器布局不能回退 dagre');
    progress.stage('page-close');
    await page.close();
    console.log(`PASS step-analysis-browser ${viewport.width}x${viewport.height}`);
  }
} catch (error) {
  progress.failed();
  throw error;
} finally {
  progress.stage('shutdown');
  await browser?.close();
  await server.close();
  progress.finish();
}
