import { waitNarration, cameraSettled, canvasPoint, pointerClick, sceneStyles } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { glossaryFixture, showFirstNarration } from '../glossary-fixture.mjs';

export const name = 'glossary';
export const tier = 'fast';
// Includes multiple viewports/themes or repeated PNG/PDF exports.
export const timeoutMs = 180_000;

const sizes = [
  { name: 'desktop', viewport: { width: 1440, height: 900 }, touch: false },
  { name: 'ipad', viewport: { width: 820, height: 1180 }, touch: true },
  { name: 'phone', viewport: { width: 390, height: 844 }, touch: true },
  { name: 'phone-landscape', viewport: { width: 844, height: 390 }, touch: true },
];

const camera = page => page.evaluate(() => {
  const s = window.__dlApi.getAppState();
  return [s.scrollX, s.scrollY, Number(s.zoom.value)];
});
const click = (locator, touch) => touch ? locator.tap() : locator.click();
const open = async (page, touch) => {
  await click(page.locator('.dl-pop-body .dl-term-link[data-term-id="spawn"]'), touch);
  await page.locator('.dl-term-popover').waitFor({ state: 'visible', timeout: 5000 })
    .catch(error => { throw new Error('点击术语应打开解释', { cause: error }); });
  await page.waitForFunction(() => document.querySelector('.dl-term-popover').getAnimations().every(a => a.playState !== 'running'));
};

export async function run(h) {
  const fixture = await glossaryFixture(h.fixture);
  for (const size of sizes) for (const theme of ['light', 'dark']) {
    const { viewport, touch } = size, label = `${size.name}/${theme}`, compact = viewport.width < 700 || viewport.height < 520;
    const page = await h.openPage({ viewport, touch, theme, fixture });
    await cameraSettled(page);
    const baseline = await sceneStyles(page);
    await showFirstNarration(page, compact, touch);
    await cameraSettled(page);
    const beforeStyle = await sceneStyles(page), beforeCamera = await camera(page);
    const beforeStep = await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''));
    await open(page, touch);
    const box = page.locator('.dl-term-popover');
    assert.equal(await box.locator('.dl-term-title').innerText(), fixture.lesson.glossary.spawn.title, `${label} 标题`);
    assert.equal(await box.locator('strong').first().innerText(), 'spawn', `${label} Markdown 加粗`);
    assert.equal(await page.locator('.dl-pop-body .dl-term-link').first().evaluate(el => getComputedStyle(el).textDecorationStyle), 'dotted');
    assert.notEqual(await page.locator('.dl-pop-body .dl-link').first().evaluate(el => getComputedStyle(el).textDecorationStyle), 'dotted');
    const geometry = await box.evaluate(el => {
      const r = el.getBoundingClientRect(), style = getComputedStyle(el);
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, bg: style.backgroundColor, fg: style.color };
    });
    assert.ok(geometry.left >= 0 && geometry.top >= 0 && geometry.right <= viewport.width && geometry.bottom <= viewport.height,
      `${label} 术语浮层超出屏幕：${JSON.stringify(geometry)}`);
    const brightness = value => value.match(/\d+/g).slice(0, 3).map(Number).reduce((a, b) => a + b, 0);
    assert.ok(theme === 'dark' ? brightness(geometry.bg) < brightness(geometry.fg) : brightness(geometry.bg) > brightness(geometry.fg), `${label} 主题颜色`);
    assert.deepEqual(await sceneStyles(page), beforeStyle, `${label} 打开术语不应改变高亮`);
    assert.deepEqual(await camera(page), beforeCamera, `${label} 打开术语不应移动镜头`);
    assert.equal(await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '')), beforeStep, `${label} 打开术语不应切步`);

    await page.keyboard.press('Escape');
    assert.equal(await box.count(), 0, `${label} Esc 应关闭术语`);
    assert.ok(await page.locator(compact ? '.dl-pop' : '.dl-pr-card').isVisible(), `${label} Esc 不应关闭讲解`);
    assert.deepEqual(await sceneStyles(page), beforeStyle, `${label} Esc 不应改变高亮`);
    assert.deepEqual(await camera(page), beforeCamera, `${label} Esc 不应移动镜头`);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1.1', null, { timeout: 5000 })
      .catch(error => { throw new Error(`${label} 关闭术语后方向键应切步`, { cause: error }); });
    await waitNarration(page);
    await click(page.locator('.dl-pop-body .dl-term-link[data-term-id="event_loop"]'), touch);
    assert.equal(await box.locator('.dl-term-title').innerText(), fixture.lesson.glossary.event_loop.title, `${label} 子点里的术语`);
    assert.equal(await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '')), '1.1', `${label} 子点中的术语不切步`);
    await page.keyboard.press('Escape');
    // #31 起 ← 在第一章第一个子要点不再回章节标题，改从目录回到第一章讲解。
    await showFirstNarration(page, compact, touch);
    await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1');
    await open(page, touch);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1.1' && !document.querySelector('.dl-term-popover'));
    // #31 起 ← 在第一章第一个子要点不再回章节标题，改从目录回到第一章讲解。
    await showFirstNarration(page, compact, touch);
    await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1');

    await open(page, touch);
    await click(box.locator('.dl-term-link[data-term-id="event_loop"]'), touch);
    assert.equal(await box.locator('.dl-term-title').innerText(), fixture.lesson.glossary.event_loop.title, `${label} 嵌套术语链接`);
    await click(box.locator('.dl-term-link[data-term-id="spawn"]'), touch);
    assert.equal(await box.locator('.dl-term-title').innerText(), fixture.lesson.glossary.spawn.title, `${label} 嵌套术语返回`);
    await click(box.locator('.dl-link[data-ids="station_002"]'), touch);
    await page.waitForFunction(() => !document.querySelector('.dl-term-popover')
      && (document.querySelector('.canvas-wrap')?.getAttribute('data-breathe') ?? '').split(/\s+/).includes('station_002'), null, { timeout: 5000 })
      .catch(error => { throw new Error(`${label} 浮层里的 node 链接应高亮目标`, { cause: error }); });
    assert.equal(await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '')), '1', `${label} node 链接不切步`);
    await cameraSettled(page);
    await open(page, touch);
    await pointerClick(page, await canvasPoint(page), touch);
    await page.waitForFunction(base => {
      const scene = window.__dlApi.getSceneElements().filter(e => !e.isDeleted);
      return !document.querySelector('.dl-term-popover')
        && scene.length === Object.keys(base).length
        && scene.every(e => JSON.stringify([e.strokeWidth, e.strokeColor, e.backgroundColor, e.opacity]) === JSON.stringify(base[e.id]));
    }, baseline, { timeout: 5000 }).catch(error => { throw new Error(`${label} 点空白应关闭术语并取消选中`, { cause: error }); });
    assert.deepEqual(await sceneStyles(page), baseline, `${label} 点空白后的画布样式`);

    // 2026-11-10：目录不再有导语，术语只出现在讲解正文里。
    await h.closePage(page);
  }
  const longFixture = await glossaryFixture(h.fixture, { long: true });
  const page = await h.openPage({ viewport: { width: 390, height: 844 }, touch: true, fixture: longFixture });
  await page.locator('.dl-toc-fab').tap();
  await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').tap();
  await page.locator('.dl-pop-body .dl-term-link[data-term-id="long_note"]').tap();
  const box = page.locator('.dl-term-popover'), body = box.locator('.dl-term-body');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
  await page.waitForFunction(() => window.visualViewport.scale >= 2);
  // 浮层在 visualViewport 的 resize/scroll 事件里重新定位；机器忙时事件可能晚于固定 100ms（CI #154 偶发 right 375 > 195）。
  // 按条件等它进入可视区，最多 5s；始终不进来仍由下面的断言报出。
  await page.waitForFunction(() => { const b = document.querySelector('.dl-term-popover')?.getBoundingClientRect(), v = window.visualViewport;
    return !!b && b.left >= v.offsetLeft - 1 && b.right <= v.offsetLeft + v.width + 1 && b.top >= v.offsetTop - 1 && b.bottom <= v.offsetTop + v.height + 1; }, null, { timeout: 5000 }).catch(() => {});
  const zoomed = await box.evaluate(el => {
    const box = el.getBoundingClientRect(), view = window.visualViewport;
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom,
      viewLeft: view.offsetLeft, viewTop: view.offsetTop, viewRight: view.offsetLeft + view.width, viewBottom: view.offsetTop + view.height };
  });
  assert.ok(zoomed.left >= zoomed.viewLeft - 1 && zoomed.right <= zoomed.viewRight + 1
    && zoomed.top >= zoomed.viewTop - 1 && zoomed.bottom <= zoomed.viewBottom + 1,
  `缩放后术语浮层应留在可视屏幕内：${JSON.stringify(zoomed)}`);
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  // 等待 visualViewport 的缩放事件触发重新定位，再检查正文滚动是否移动关闭按钮。
  await page.waitForFunction(() => {
    const view = window.visualViewport, rect = document.querySelector('.dl-term-popover')?.getBoundingClientRect();
    if (!view || !rect || view.scale !== 1) return false;
    const bottomGap = view.offsetTop + view.height - rect.bottom;
    return bottomGap >= -1 && bottomGap <= 24 && rect.left >= view.offsetLeft - 1
      && rect.right <= view.offsetLeft + view.width + 1;
  }, null, { timeout: 5000 });
  await cdp.detach();
  const scrollable = await body.evaluate(el => ({ content: el.scrollHeight, visible: el.clientHeight }));
  assert.ok(scrollable.content > scrollable.visible, '长术语解释应在浮层内滚动');
  // 基准要在入场动效（.2s 的 translate+scale）结束后取：动效进行中 getBoundingClientRect 含 transform，
  // 机器忙时这段会和滚动重叠，量到的是动效而不是位移（11-11 根因排查）。阈值不变，仍要求完全相等。
  await box.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  const titleBefore = await box.locator('.dl-term-title').boundingBox();
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.deepEqual(await box.locator('.dl-term-title').boundingBox(), titleBefore, '滚动术语解释时标题行保持不动');
  assert.equal(await box.locator('.dl-term-close').count(), 0, '术语浮层没有关闭按钮（11-11 09:35）');
  await box.locator('.dl-term-link[data-term-id="long_note"]').tap();
  assert.equal(await body.evaluate(el => el.scrollTop), 0, '打开另一条术语链接时应从正文开头显示');
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await box.locator('.dl-term-link[data-term-id="spawn"]').tap();
  assert.equal(await box.locator('.dl-term-title').innerText(), fixture.lesson.glossary.spawn.title, '长解释末尾的术语链接应可用');
  await page.keyboard.press('Escape');
  assert.equal(await box.count(), 0, 'Esc 应收起术语');
  assert.ok(await page.locator('.dl-pop').isVisible(), '关闭术语时应保留讲解');
  await h.closePage(page);
}
