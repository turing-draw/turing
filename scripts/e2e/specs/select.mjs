import { cameraSettled, canvasPoint, pointerClick, sceneStyles, waitBreathe, waitBreatheGone } from '../helpers.mjs';
import assert from 'node:assert/strict';

export const name = 'select';
export const tier = 'fast';
export async function run(h) {
  for (const viewport of [{ width: 1180, height: 820 }, { width: 390, height: 844 }]) {
    for (const touch of [false, true]) {
      const page = await h.openPage({ viewport, touch });
      await cameraSettled(page);
      // 弹框模式下第 1 步总图在最小缩放时右侧要给弹框留位，station_022 落在首屏下方；
      // 先用「看全图」把它带进画面，再验证点选强调与点空白恢复（断言不变）。
      if (viewport.width >= 700) {
        const fit = page.getByRole('button', { name: '看全图', exact: true });
        if (touch) await fit.tap(); else await fit.click();
        await cameraSettled(page);
      }
      const baseline = await sceneStyles(page);
      const id = 'station_022';
      assert.ok(baseline[id], 'fixture 缺少可见课程元素 station_022');
      await pointerClick(page, await canvasPoint(page, id), touch);
      await waitBreathe(page, id);
      const selected = (await sceneStyles(page))[id];
      assert.deepEqual(selected, baseline[id], '点选后画布描边保持原样');
      await cameraSettled(page);
      const tabBefore = viewport.width === 1180 ? await page.locator('.dl-pr-card').count() : null;
      await pointerClick(page, await canvasPoint(page), touch);
      await waitBreatheGone(page);
      await page.waitForFunction(base => {
        const scene = window.__dlApi.getSceneElements().filter(e => !e.isDeleted);
        return scene.length === Object.keys(base).length
          && scene.every(e => JSON.stringify([e.strokeWidth, e.strokeColor, e.backgroundColor, e.opacity]) === JSON.stringify(base[e.id]));
      }, baseline, { timeout: 5000 }).catch(error => { throw new Error('点空白后所有元素应恢复基线', { cause: error }); });
      assert.deepEqual(await sceneStyles(page), baseline, '点空白后所有元素应恢复描边、底色和透明度');
      if (viewport.width === 1180) {
        assert.equal(await page.locator('.dl-pr-card').count(), 0, '点空白收起讲解');
        assert.equal(tabBefore, 1, '选中课程元素应显示讲解');
      }
      await h.closePage(page);
    }
  }
}
