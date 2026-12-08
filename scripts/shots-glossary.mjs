// 用测试 fixture 拍摄术语浮层，不读取或修改真实会话。
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHarness } from './e2e/harness.mjs';
import { cameraSettled } from './e2e/helpers.mjs';
import { glossaryFixture, showFirstNarration } from './e2e/glossary-fixture.mjs';

const out = resolve(process.env.OUT || '../review/glossary');
const sizes = [
  { name: 'desktop', viewport: { width: 1440, height: 900 }, touch: false },
  { name: 'ipad', viewport: { width: 820, height: 1180 }, touch: true },
  { name: 'phone', viewport: { width: 390, height: 844 }, touch: true },
  { name: 'phone-landscape', viewport: { width: 844, height: 390 }, touch: true },
];
await mkdir(out, { recursive: true });
const harness = await createHarness();
try {
  const fixture = await glossaryFixture(harness.fixture);
  for (const { name, viewport, touch } of sizes) for (const theme of ['light', 'dark']) {
    const scope = harness.forSpec(`shot-${name}-${theme}`);
    try {
      const page = await scope.openPage({ viewport, touch, theme, dpr: 2, fixture });
      await showFirstNarration(page, viewport.width < 700 || viewport.height < 520, touch);
      await cameraSettled(page);
      const trigger = page.locator('.dl-pop-body .dl-term-link[data-term-id="spawn"]');
      if (touch) await trigger.tap(); else await trigger.click();
      await page.locator('.dl-term-popover').waitFor({ state: 'visible' });
      await page.screenshot({ path: `${out}/${name}-${theme}.png` });
      assert.deepEqual(scope.errors, [], `${name}/${theme} 浏览器错误`);
      console.log(`截图 ${name}-${theme}.png`);
    } finally { await scope.close(); }
  }
} finally { await harness.close(); }
