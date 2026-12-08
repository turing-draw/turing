import { cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';

export const name = 'sharp';
export const tier = 'fast';
export async function run(h) {
  const page = await h.openPage({ viewport: { width: 1180, height: 820 }, dpr: 2 });
  await cameraSettled(page);
  const before = await page.evaluate(() => {
    const direct = window.__dlDirectDraw;
    if (typeof direct !== 'function') return null;
    window.__e2eDrawCalls = 0;
    window.__dlDirectDraw = (...args) => { window.__e2eDrawCalls++; return direct(...args); };
    window.__e2eSharp = new Promise(resolve => {
      window.addEventListener('wheel', () => {
        const sample = () => {
          const canvas = document.querySelector('canvas.excalidraw__canvas.static');
          return { width: canvas.width, height: canvas.height, clientWidth: canvas.clientWidth, clientHeight: canvas.clientHeight,
            dpr: devicePixelRatio, calls: window.__e2eDrawCalls, zoom: Number(window.__dlApi.getAppState().zoom.value) };
        };
        requestAnimationFrame(() => {
          const first = sample(), start = performance.now();
          const next = now => now - start >= 300 ? resolve([first, sample()]) : requestAnimationFrame(next);
          requestAnimationFrame(next);
        });
      }, { once: true, capture: true });
    });
    return Number(window.__dlApi.getAppState().zoom.value);
  });
  assert.notEqual(before, null, '缺少直绘补丁 __dlDirectDraw');
  await page.mouse.move(500, 400);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -260);
  await page.keyboard.up('Control');
  const samples = await page.evaluate(() => window.__e2eSharp);
  for (const [i, s] of samples.entries()) {
    assert.equal(s.dpr, 2, 'DPR 应为 2');
    assert.ok(Math.abs(s.width - s.clientWidth * s.dpr) <= 1 && Math.abs(s.height - s.clientHeight * s.dpr) <= 1,
      `${i ? '300ms 后' : '下一帧'} canvas 像素尺寸不匹配：${JSON.stringify(s)}`);
  }
  assert.notEqual(samples[1].zoom, before, '滚轮加 Ctrl 应改变缩放');
  assert.ok(samples[1].calls > 0, '缩放时直绘补丁应实际参与绘制');
}
