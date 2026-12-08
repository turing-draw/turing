import { openCourseToc, waitNarration, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { pointMoreFixture } from '../../fixtures/point-more.mjs';

// 分析作为普通段落直接接在正文后面：不加「分析」标签、不单独成块、没有开关（11-11 09:28）；compact 同样。
export const name = 'point-more';
export const tier = 'fast';

// 连续滑动：本步子点竖排成一条时只看当前子点那一段。
const block = page => page.locator('.dl-pr-card .dl-pop-body:not(:has(.dl-pr-sec)), .dl-pr-card .dl-pop-body .dl-pr-sec.on, .dl-pop .dl-pop-body');
const noAnalysisChrome = async (page, label) => assert.equal(await page.locator('.dl-analysis, .dl-analysis-tag').count(), 0, `${label}不能有单独的分析块或标签`);
const tag = async (page, expected) => page.waitForFunction(expected =>
  (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === expected, expected, { timeout: 8000 });
const next = async page => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('ArrowDown'); await waitNarration(page); };
const openFirst = async page => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('ArrowDown'); await tag(page, '1.1'); await waitNarration(page); };

// 分析在讲解正文的滚动区里（不是独立卡片），且没有任何开关（details/summary/按钮）。
async function noToggle(page, label) {
  const info = await block(page).evaluate(el => ({ inBody: !!el.closest('.dl-pr-body, .dl-pop-scroll'),
    toggles: el.querySelectorAll('summary, details, [aria-expanded]').length,
    cardToggles: document.querySelectorAll('.dl-pr-card details, .dl-pr-card summary').length,
    hr: el.querySelectorAll('hr').length }));
  assert.equal(info.inBody, true, `${label}分析应在正文滚动区内`);
  assert.equal(info.toggles + info.cardToggles, 0, `${label}分析不能有开关`);
  assert.equal(info.hr, 0, `${label}分析与正文之间不画分隔线`);
  await noAnalysisChrome(page, label);
}

async function textContrast(page) {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = color => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v); };
    const over = (top, bottom) => { const a = top[3] + bottom[3] * (1 - top[3]);
      return [0, 1, 2].map(i => a ? (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a : 0).concat(a); };
    const luminance = c => c.slice(0, 3).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    return ['.dl-pr-body p'].map(selector => {
      const el = document.querySelector(selector); let background = [0, 0, 0, 0];
      for (let parent = el; parent && background[3] < 0.999; parent = parent.parentElement) background = over(background, rgba(getComputedStyle(parent).backgroundColor));
      background = over(background, [18, 18, 18, 1]);
      const text = over(rgba(getComputedStyle(el).color), background);
      const [a, b] = [luminance(text), luminance(background)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    });
  });
}

async function compactLayout(h, { viewport, dpr = 1, label, theme = 'light', touch = false }) {
  const page = await h.openPage({ viewport, dpr, fixture: pointMoreFixture(h.fixture), theme, touch });
  await openFirst(page);
  assert.equal(await block(page).getByText('设计依据').isVisible(), true, `${label} 分析直接显示`);
  await cameraSettled(page);
  assert.equal(await page.locator('.dl-pop-scroll').evaluate(el => el.scrollTop), 0, `${label} 初始不能把正文滚走`);
  const layout = await page.evaluate(() => {
    const a = document.querySelector('.dl-pop').getBoundingClientRect();
    return { left: a.left, right: a.right, top: a.top, bottom: a.bottom, width: innerWidth, height: innerHeight };
  });
  assert.ok(layout.left >= -1 && layout.top >= -1 && layout.right <= layout.width + 1 && layout.bottom <= layout.height + 1,
    `${label} 卡片超出视口：${JSON.stringify(layout)}`);
  const point = await page.evaluate(() => { const b = document.querySelector('.dl-pop-scroll').getBoundingClientRect(); return { x: b.left + 20, y: (b.top + b.bottom) / 2 }; });
  await page.mouse.move(point.x, point.y);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 1000);
  await page.waitForFunction(() => {
    const outer = document.querySelector('.dl-pop-scroll').getBoundingClientRect();
    const last = [...document.querySelectorAll('.dl-pop-body p')].at(-1).getBoundingClientRect();
    return last.top >= outer.top - 1 && last.bottom <= outer.bottom + 1;
  }, null, { timeout: 3000 }).catch(error => { throw new Error(`${label} 滚轮应能读到分析的最后一段`, { cause: error }); });
  assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(), '1.1', `${label} 在分析中滚动不能切步`);
  await h.closePage(page);
}

export async function run(h) {
  const fixture = pointMoreFixture(h.fixture);
  fixture.lesson.steps[0].analysis = '**导语分析**：步骤级说明。';
  const page = await h.openPage({ fixture });
  // #129 起桌面自动打开第 1 步讲解（#134）；桌面没有 ×（2026-11-10），直接点目录步骤行。
  await tag(page, '1');
  await openCourseToc(page);
  await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click();
  await tag(page, '1');
  await waitNarration(page);
  assert.equal(await block(page).getByText('导语分析').isVisible(), true, '步骤级分析默认可见');
  await noToggle(page, '步骤级');
  await openFirst(page);
  assert.equal(await block(page).getByText('设计依据').count(), 1, '显式 more 应显示分析');
  assert.equal(await block(page).getByText('分析', { exact: true }).count(), 0, '不显示「分析」标签');
  {
    // 分析段落和正文段落同一个父元素、同样式：就是正文后面的普通段落。
    const same = await block(page).evaluate(el => {
      const ps = [...el.querySelectorAll('p')]; const first = ps.find(p => p.textContent.includes('调度器')), more = ps.find(p => p.textContent.includes('设计依据'));
      const st = p => { const c = getComputedStyle(p); return [c.fontSize, c.lineHeight, c.color, c.marginTop]; };
      return { parent: first.parentElement === more.parentElement, style: JSON.stringify(st(first)) === JSON.stringify(st(more)), order: !!(first.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING) };
    });
    assert.deepEqual(same, { parent: true, style: true, order: true }, '分析是正文后面同样式的普通段落');
  }
  assert.equal(await block(page).getByText('设计依据').isVisible(), true, '子点分析默认可见');
  await noToggle(page, '子点');
  assert.equal(await block(page).locator('strong', { hasText: '设计依据' }).count(), 1);
  assert.equal(await block(page).locator('li').count(), 2, '分析复用正文的 Markdown 列表');
  const cur = block(page);
  assert.equal(await cur.locator('a.dl-link, button.dl-view-link').count(), 1, '分析支持画布链接');
  await cameraSettled(page);
  await cur.locator('a.dl-link, button.dl-view-link').click();
  assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(), '1.1', '分析里的画布链接不应切步');

  await next(page);
  await tag(page, '1.2');
  assert.equal(await block(page).getByText('旧格式说明').count(), 1, '旧格式分析入口应出现');
  await noAnalysisChrome(page, '旧格式');
  await next(page);
  await tag(page, '1.3');
  assert.equal(await block(page).locator('p').count(), 1, '没有 more 和分隔线时只有正文，不留任何痕迹');
  await noAnalysisChrome(page, '无分析');
  await next(page);
  await tag(page, '1.4');
  assert.equal(await block(page).getByText('显式说明').count(), 1);
  assert.equal(await page.getByText('不应展示的旧说明').count(), 0, '显式 more 应覆盖旧分析');
  await next(page);
  await tag(page, '1.5');
  assert.equal(await block(page).locator('p').count(), 1, '空 more 也覆盖旧分析');
  await noAnalysisChrome(page, '空分析');

  
  await openCourseToc(page);
  await page.locator(`.dl-toc-row[data-step="1"][data-point="${fixture.lesson.steps[0].points[0].id}"]`).click();
  await tag(page, '1.1');
  await page.waitForFunction(() => window.__dlLive?.rev?.startsWith('point-more-fixture|'));
  await waitNarration(page);
  fixture.lesson.steps[0].points[0].more = '**实时分析**原位更新。';
  fixture.updatedAt = '2099-01-01T00:00:01.000Z';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(() => document.querySelector('.dl-pr-card .dl-pop-body')?.textContent.includes('原位更新'), null, { timeout: 12000 });
  await h.closePage(page);

  const dark = await h.openPage({ fixture: pointMoreFixture(h.fixture), theme: 'dark' });
  await tag(dark, '1');
  await openFirst(dark);
  for (const ratio of await textContrast(dark)) assert.ok(ratio >= 4.5, `暗色分析文字对比度应至少为 4.5：${ratio}`);
  await h.closePage(dark);
  await compactLayout(h, { viewport: { width: 480, height: 300 }, dpr: 3, label: '300% 页面缩放' });
  await compactLayout(h, { viewport: { width: 390, height: 844 }, touch: true, label: '手机' });
}
