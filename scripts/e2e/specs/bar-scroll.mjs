import assert from 'node:assert/strict';
import { cameraSettled, uiSettled, scrollIncrement } from '../helpers.mjs';

// 点底部横条的某一步：桌面/iPad 进入该步第一个子点，卡片能连续滑动（滚轮/触摸）切子点（11-11 21:39）。
export const name = 'bar-scroll';
export const tier = 'fast';
export const timeoutMs = 60000;
export async function run(h) {
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await h.openPage({ viewport, touch });
    await page.waitForSelector('.dl-pr-bar');
    const count = () => page.locator('.dl-pr-count').textContent();
    await page.locator('.dl-pr-dots .dl-pr-dot').nth(1).click(); await cameraSettled(page);
    await page.waitForFunction(() => document.querySelectorAll('.dl-pr-sec').length >= 2, null, { timeout: 5000 }).catch(() => {});
    const start = await count();
    assert.ok(/子点 1\//.test(start) && await page.locator('.dl-pr-sec').count() >= 2, `${label}: 点横条进入该步第一个子点（${start}）`);
    const b = await page.locator('.dl-pr-body').boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    for (let i = 0; i < 80 && await count() === start; i++) {
      await scrollIncrement(page, { touch });
    }
    await uiSettled(page);
    assert.notEqual(await count(), start, `${label}: 点横条后滚动卡片能切子点（仍是 ${start}）`);
    await h.closePage(page);
  }
}
