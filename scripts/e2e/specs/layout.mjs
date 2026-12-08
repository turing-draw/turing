import assert from 'node:assert/strict';

export const name = 'layout';
export const tier = 'fast';
const sizes = [
  { name: 'phone', viewport: { width: 390, height: 844 }, touch: true },
  { name: 'ipad-landscape', viewport: { width: 1180, height: 820 }, touch: true },
  { name: 'ipad-portrait', viewport: { width: 820, height: 1180 }, touch: true },
  { name: 'desktop', viewport: { width: 1440, height: 900 }, touch: false },
];

async function check(page, label, expected) {
  // Only wait for the overlay's own entrance animation, not its children's animations.
  // Parallel browser contexts can throttle frames even after the short entrance animation starts.
  await page.waitForFunction(() => [...document.querySelectorAll('.dl-pop, .dl-toc, .dl-pr-card')]
    .every(el => el.getAnimations().every(animation => animation.playState !== 'running')), null, { timeout: 5000 });
  const result = await page.evaluate(() => {
    const selectors = ['.dl-toc', '.dl-diagram-tabs', '.dl-toc-fab', '.dl-pop', '.dl-pr-card', '.dl-pr-bar', '.dl-zoom', '.dl-corner'];
    const elements = selectors.flatMap(selector => [...document.querySelectorAll(selector)])
      .filter(el => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }); });
    const boxes = elements.map(el => {
      const box = el.getBoundingClientRect();
      return { name: el.className, left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    });
    const overlap = [];
    for (let i = 0; i < elements.length; i++) for (let j = i + 1; j < elements.length; j++) {
      if (elements[i].contains(elements[j]) || elements[j].contains(elements[i])) continue;
      const a = boxes[i], b = boxes[j];
      const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (width > 1 && height > 1) overlap.push(`${a.name} / ${b.name}: ${width.toFixed(1)}×${height.toFixed(1)}`);
    }
    return { width: innerWidth, height: innerHeight, htmlWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth, boxes, overlap };
  });
  assert.ok(result.htmlWidth <= result.width + 1 && result.bodyWidth <= result.width + 1, `${label} 页面横向溢出：${JSON.stringify(result)}`);
  for (const selector of expected) assert.ok(result.boxes.some(box => box.name.split(' ').includes(selector)), `${label} 缺少可见浮层 ${selector}`);
  for (const box of result.boxes) assert.ok(box.left >= -1 && box.top >= -1 && box.right <= result.width + 1 && box.bottom <= result.height + 1,
    `${label} 浮层超出视口：${JSON.stringify(box)}`);
  assert.deepEqual(result.overlap, [], `${label} 浮层互相覆盖`);
}

export async function run(h) {
  for (const { name: size, viewport, touch } of sizes) for (const theme of ['light', 'dark']) {
    const page = await h.openPage({ viewport, touch, theme });
    const label = `${size}/${theme}`;
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    const compact = viewport.width < 700;
    await check(page, `${label}/首屏`, compact ? ['dl-diagram-tabs', 'dl-toc-fab', 'dl-zoom'] : ['dl-pr-card', 'dl-pr-bar', 'dl-diagram-tabs', 'dl-zoom']);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1.1');
    await check(page, `${label}/讲解`, compact ? ['dl-pop', 'dl-diagram-tabs', 'dl-toc-fab', 'dl-zoom'] : ['dl-pr-card', 'dl-pr-bar', 'dl-diagram-tabs', 'dl-zoom']);
    assert.equal(await page.locator('.dl-legend, .dl-legend-toggle, .dl-legend-fab').count(), 0, `${label}: 没有图例入口`);
    if (compact) {
      await page.locator('.dl-toc-fab').click();
      await check(page, `${label}/目录`, ['dl-toc']);
    }
    await h.closePage(page);
  }
}
