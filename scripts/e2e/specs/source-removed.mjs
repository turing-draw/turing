import { cameraSettled, canvasPoint, pointerClick, uiSettled } from '../helpers.mjs';
// 2026-11-10 17:35：「源码」功能整个删除。桌面、iPad、手机都没有源码开关、源码卡片或查看源码入口；
// 旧的偏好 draw-learn-show-code-names=1 也不再让画布画源码名。课程数据里的 refs 字段保留，只是不渲染。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export const name = 'source-removed';
export const tier = 'fast';
const fixture = JSON.parse(await readFile('scripts/fixtures/code-names-lesson.json', 'utf8'));
fixture.lesson.diagrams[0].kind = 'detail'; // 旧版只在链路图显示源码；用链路图证明它确实没了。
const ENTRY = '.dl-src-toggle, .dl-source-card, .dl-point-sources, .dl-source-entry-hint, [aria-label="源码引用"]';

export async function run(h) {
  for (const [label, viewport, touch] of [
    ['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1024, height: 1366 }, true], ['phone', { width: 390, height: 844 }, true],
  ]) {
    const page = await h.openPage({ fixture, viewport, touch, storage: { 'draw-learn-show-code-names': '1' } });
    await cameraSettled(page);
    const check = async when => {
      assert.equal(await page.locator(ENTRY).count(), 0, `${label} ${when}：页面里没有源码按钮或入口`);
      assert.equal(await page.getByRole('button', { name: /源码/ }).count(), 0, `${label} ${when}：没有名字带「源码」的按钮`);
      assert.equal(await page.getByRole('link', { name: /源码|在 GitHub 查看/ }).count(), 0, `${label} ${when}：没有源码链接`);
      const names = await page.evaluate(() => window.__dlApi.getSceneElements().filter(e => !e.isDeleted && e.customData?.dlCodeName).length);
      assert.equal(names, 0, `${label} ${when}：画布不画源码名`);
    };
    await check('打开时');
    // 点带源码字段的节点：旧版会弹出源码卡片。
    await pointerClick(page, await canvasPoint(page, 'station_037'), touch);
    await uiSettled(page);
    await check('点节点后');
    assert.deepEqual(h.errors ?? [], []);
    await h.closePage(page);
  }
}
