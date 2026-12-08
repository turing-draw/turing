import assert from 'node:assert/strict';

// 设置「外观」分段开关里的太阳/月亮要在各自按钮（白色滑块）里居中（11-12 20:03：太阳在滑块里偏左）。
// 布局：图标框中心对按钮中心；像素：实际画出来的墨迹包围盒中心对按钮中心。电脑+iPad、亮色+暗色。
export const name = 'settings-seg-center';
export const tier = 'fast';
export const timeoutMs = 60000;

// 在页面里解码按钮截图，量和按钮底色不同的像素的包围盒（只看中间 80%，避开圆角边和阴影）。
const inkCenter = (page, png) => page.evaluate(async b64 => {
  const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data;
  const W = c.width, H = c.height, at = (x, y) => { const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const bg = at(Math.floor(W / 2), 1);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = Math.floor(H * 0.1); y < H * 0.9; y++) for (let x = Math.floor(W * 0.1); x < W * 0.9; x++) {
    const p = at(x, y); if (Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]) > 90) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  return x1 < 0 ? null : { dx: ((x0 + x1 + 1) / 2 - W / 2), dy: ((y0 + y1 + 1) / 2 - H / 2), W, H };
}, png.toString('base64'));

export async function run(h) {
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    for (const theme of ['light', 'dark']) {
      const page = await h.openPage({ viewport, touch, dpr: 2, theme });
      const settings = page.getByRole('button', { name: '设置', exact: true });
      if (touch) await settings.tap(); else await settings.click();
      await page.getByRole('radiogroup', { name: '外观', exact: true }).waitFor();
      if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme) {
        const item = page.getByRole('radio', { name: theme === 'dark' ? '暗色' : '亮色', exact: true });
        if (touch) await item.tap(); else await item.click();
        await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
      }
      await page.waitForFunction(() => document.querySelector('.dl-settings-menu')?.getAnimations().every(a => a.playState !== 'running'));
      for (const name of ['亮色', '暗色']) {
        const btn = page.getByRole('radio', { name, exact: true });
        const lay = await btn.evaluate(el => { const b = el.getBoundingClientRect(), s = el.querySelector('svg').getBoundingClientRect();
          return { dx: s.left + s.width / 2 - (b.left + b.width / 2), dy: s.top + s.height / 2 - (b.top + b.height / 2), w: b.width }; });
        assert.ok(Math.abs(lay.dx) <= 0.5 && Math.abs(lay.dy) <= 0.5, `${label}/${theme}: ${name}图标框在按钮里居中（${JSON.stringify(lay)}）`);
        const ink = await inkCenter(page, await btn.screenshot());
        // 2x 截图：1 设备像素 = 0.5px；月牙本身不对称，允许 1px（CSS）。
        assert.ok(ink && Math.abs(ink.dx) / 2 <= 1 && Math.abs(ink.dy) / 2 <= 1, `${label}/${theme}: ${name}图标实际笔画在按钮里居中（${JSON.stringify(ink)}）`);
      }
      await h.closePage(page);
    }
  }
}
