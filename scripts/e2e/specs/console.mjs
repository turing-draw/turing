import { cameraSettled, canvasPoint, pointerClick, waitBreathe } from '../helpers.mjs';
import assert from 'node:assert/strict';

export const name = 'console';
export const tier = 'fast';
export async function run(h) {
  const page = await h.openPage();
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1.1');
  await page.locator('.dl-diagram-tab[data-diagram="flow"]').click();
  await page.waitForFunction(() => window.__dlDiag?.current === 'flow');
  await page.locator('.dl-diagram-tab[data-diagram="module"]').click();
  await page.waitForFunction(() => window.__dlDiag?.current === 'module');
  // 切图会恢复记忆的子点镜头，station_022 不一定在视口内；先走用户的全图入口。
  await page.getByRole('button', { name: '看全图' }).click();
  await cameraSettled(page);
  // 用真实滚轮手势接管镜头，随后命中测试取到的是当前画面坐标。
  const pan = await canvasPoint(page);
  await page.mouse.move(pan.x, pan.y);
  await page.mouse.wheel(0, 1);
  await cameraSettled(page);
  await pointerClick(page, await canvasPoint(page, 'station_022'));
  await waitBreathe(page, 'station_022');
  await cameraSettled(page);
  await pointerClick(page, await canvasPoint(page));
  await page.waitForFunction(() => window.__dlApi.getSceneElements().filter(e => !e.isDeleted).every(e => e.opacity === 100 || e.opacity === 0));
  assert.deepEqual(h.errors, [], '完整操作过程不应出现 console error 或 pageerror');
}
