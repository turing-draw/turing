// 本地预览 + 隔离 fixture；300% 按 1440×900 屏幕对应的 480×300 CSS 视口和 DPR 3 拍摄。
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHarness } from './e2e/harness.mjs';
import { cameraSettled } from './e2e/helpers.mjs';
import { pointMoreFixture } from './fixtures/point-more.mjs';

const out = resolve(process.env.OUT || '../review/point-more');
await mkdir(out, { recursive: true });
const harness = await createHarness({ dist: process.env.DIST || 'dist' });
const scope = harness.forSpec('point-more-shots');
const open = async options => {
  const page = await scope.openPage({ ...options, fixture: pointMoreFixture(harness.fixture) });
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.dl-pop-tag')?.textContent.trim() === '1.1');
  await cameraSettled(page);
  return page;
};
try {
  const light = await open({ viewport: { width: 1440, height: 900 } });
  await light.screenshot({ path: resolve(out, 'expanded.png') });
  await scope.closePage(light);
  const dark = await open({ viewport: { width: 1440, height: 900 }, theme: 'dark' });
  await dark.screenshot({ path: resolve(out, 'dark-expanded.png') });
  await scope.closePage(dark);
  const zoom = await open({ viewport: { width: 480, height: 300 }, dpr: 3 });
  await zoom.screenshot({ path: resolve(out, 'zoom300-initial.png') });
  await zoom.waitForFunction(() => {
    const outer = document.querySelector('.dl-pop-scroll').getBoundingClientRect();
    const first = document.querySelector('.dl-analysis p');
    const text = first.getBoundingClientRect();
    return Math.min(outer.bottom, text.bottom) - Math.max(outer.top, text.top)
      >= Math.min(text.height, 2 * parseFloat(getComputedStyle(first).lineHeight)) - 1;
  });
  await zoom.screenshot({ path: resolve(out, 'zoom300.png') });
  if (scope.errors.length) throw new Error(scope.errors.join('\n'));
  console.log(`截图已保存：${out}`);
} finally {
  await scope.close();
  await harness.close();
}
