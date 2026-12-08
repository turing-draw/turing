import { openCourseToc, waitNarration } from '../helpers.mjs';
import assert from 'node:assert/strict';

export const name = 'dark';
export const tier = 'fast';
export async function run(h) {
  const page = await h.openPage({ theme: 'light' });
  const light = await page.locator('.canvas-wrap').evaluate(el => getComputedStyle(el).backgroundColor);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('radio', { name: '暗色', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && window.__dlApi.getAppState().theme === 'dark', null, { timeout: 5000 })
    .catch(error => { throw new Error('切换后 Excalidraw 应使用夜间主题', { cause: error }); });
  await openCourseToc(page);
  await page.locator('.dl-toc-row[data-step="2"]:not(.dl-toc-sub)').click();
  await waitNarration(page);
  await page.waitForSelector('.dl-pr-body');
  const colors = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = color => {
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v);
    };
    const composite = (top, bottom) => {
      const alpha = top[3] + bottom[3] * (1 - top[3]);
      return [0, 1, 2].map(i => alpha ? (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / alpha : 0).concat(alpha);
    };
    const luminance = c => c.slice(0, 3).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const background = el => {
      let result = [0, 0, 0, 0];
      for (let parent = el; parent && result[3] < 0.999; parent = parent.parentElement) result = composite(result, rgba(getComputedStyle(parent).backgroundColor));
      return composite(result, [18, 18, 18, 1]);
    };
    const contrast = selector => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const bg = background(el), text = composite(rgba(getComputedStyle(el).color), bg);
      const [a, b] = [luminance(text), luminance(bg)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    };
    const canvasBg = rgba(getComputedStyle(document.querySelector('.canvas-wrap')).backgroundColor);
    return { canvas: canvasBg, luminance: luminance(canvasBg), contrasts: ['.dl-pr-count', '.dl-pr-title', '.dl-pr-body p'].map(contrast) };
  });
  assert.notEqual(light, await page.locator('.canvas-wrap').evaluate(el => getComputedStyle(el).backgroundColor), '切换夜间模式应改变页面底色');
  assert.ok(colors.luminance < 0.1, `页面底色应变深：${JSON.stringify(colors.canvas)}`);
  for (const ratio of colors.contrasts) assert.ok(ratio != null && ratio >= 4.5, `面板文字对比度应至少为 4.5：${ratio}`);
  assert.equal(await page.evaluate(() => localStorage.getItem('draw-learn-theme')), 'dark');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && window.__dlApi?.getAppState().theme === 'dark');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  assert.equal(await page.getByRole('radio', { name: '暗色', exact: true }).getAttribute('aria-checked'), 'true');
  assert.equal(await page.getByRole('radio', { name: '亮色', exact: true }).getAttribute('aria-checked'), 'false');
  assert.equal(await page.evaluate(() => localStorage.getItem('draw-learn-theme')), 'dark');
}
