import { openCourseToc, waitNarration, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';

// 2026-11-10 作者 语音：取景并入讲解链接、顶栏子点切换、箭头按来源模块上色、
// 笔记视图/取景选择框/演示当前取景/跨图模块标签删除。
export const name = 'ui-simplify';
export const tier = 'fast';
export const timeoutMs = 120_000;

const camera = page => page.evaluate(() => { const s = window.__dlApi.getAppState(); return { x: s.scrollX, y: s.scrollY, z: Number(s.zoom.value) }; });

export async function run(h) {
  const page = await h.openPage({ viewport: { width: 1440, height: 900 } });
  // 删除的入口不再出现。
  for (const selector of ['.dl-note-toolbar', '.dl-point-frames', '.dl-narr select', '.dim-toggle', '.replay', '.dl-toc-intro', '.dl-toc-ov', '.dl-kind'])
    assert.equal(await page.locator(selector).count(), 0, `${selector} 已删除`);
  assert.equal(await page.getByRole('button', { name: '笔记视图' }).count(), 0);
  assert.equal(await page.locator('.theme-toggle').count(), 0, '主题切换收在设置菜单里');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  assert.equal(await page.locator('.theme-toggle').count(), 1, '设置菜单里只有一个主题开关');
  await page.keyboard.press('Escape');
  await openCourseToc(page);
  assert.doesNotMatch((await page.locator('.dl-toc-row').allInnerTexts()).join('\n'), /模块图|导语/, '目录不写模块图和导语');
  await page.keyboard.press('Escape');

  // 箭头颜色等于来源节点的描边色；跨图模块标签不再绘制。
  for (const diagram of ['module', 'flow']) {
    await page.locator(`.dl-diagram-tab[data-diagram="${diagram}"]`).click();
    await page.waitForFunction(id => window.__dlDiag?.current === id, diagram);
    await cameraSettled(page);
    const colors = await page.evaluate(() => {
      const els = window.__dlApi.getSceneElements(), byId = new Map(els.map(e => [e.id, e]));
      const arrows = els.filter(e => e.type === 'arrow' && e.startBinding?.elementId && byId.get(e.startBinding.elementId)?.type !== 'text');
      return { chips: els.filter(e => e.customData?.dlModuleChip).length,
        pairs: arrows.map(a => [a.id, a.strokeColor, byId.get(a.startBinding.elementId).strokeColor, byId.get(a.startBinding.elementId).type]) };
    });
    assert.equal(colors.chips, 0, `${diagram}: 不画跨图模块标签`);
    const fromNodes = colors.pairs.filter(([, , , type]) => type !== 'rectangle' || true);
    assert.ok(fromNodes.length > 3, `${diagram}: 应有绑定来源的箭头`);
    const mismatched = fromNodes.filter(([, arrow, source]) => source !== 'transparent' && arrow !== source);
    assert.deepEqual(mismatched.filter(([id]) => !id.startsWith('g')).slice(0, 3), [], `${diagram}: 箭头颜色应与来源模块一致`);
  }

  // 弹框中的相邻子点按钮与 ←/→ 一致。
  await openCourseToc(page);
  await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click();
  const count = page.locator('.dl-pr-count');
  assert.equal(await count.innerText(), '第 1 步', '整步时只显示步进度');
  const total = h.fixture.lesson.steps[0].points.filter(p=>p.role!=='overview').length;
  assert.equal(await page.locator('.dl-pr-nav, .dl-pr-prev, .dl-pr-next, .dl-reading-nav').count(), 0, '讲解卡不再放上下切换按钮');
  await page.locator('.canvas-wrap').focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.tag === '1.1');
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.tag === '1.2');
  await page.keyboard.press('ArrowUp');
  await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.tag === '1.1');

  // 讲解里的取景链接：找一个有两个以上取景链接的子点，点第二个，镜头切到对应取景。
  let found = false;
  for (let i = 1; i <= total && !found; i++) {
    await cameraSettled(page);
    await waitNarration(page);
    const links = page.locator('.dl-pr-card .dl-view-link');
    if (await links.count() >= 2) {
      const target = links.nth(1), frame = await target.getAttribute('data-frame');
      const firstFrame = await links.first().getAttribute('data-frame');
      if (frame === firstFrame) { if (i < total) { await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowDown'); } continue; }
      const before = await camera(page);
      await target.click();
      await cameraSettled(page);
      const after = await camera(page);
      assert.notDeepEqual(after, before, '点取景链接后画布切到对应取景');
      assert.equal(await target.getAttribute('aria-current'), 'true', '当前取景的链接标为选中');
      assert.equal(await target.locator('svg').count(), 0, '取景链接不带外链图标');
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(n => document.querySelector('.dl-pr-card')?.dataset.tag === `1.${n}`, i + 1);
      found = true;
    } else if (i < total) {
      await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowDown');
      await page.waitForFunction(n => document.querySelector('.dl-pr-card')?.dataset.tag === `1.${n}`, i + 1);
    }
  }
  assert.ok(found, '第 1 步应至少有一个子点带可点的取景链接');

  // 站外链接带外链图标并新开标签页。
  await waitNarration(page);
  const ext = page.locator('.dl-pr-card a.dl-ext-link').first();
  if (await ext.count()) {
    assert.equal(await ext.getAttribute('target'), '_blank');
    assert.equal(await ext.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await ext.locator('svg.dl-ext-icon').count(), 1);
  }

  // 源码功能（17:35）和图例按钮（20:02）都已删除。
  assert.equal(await page.locator('.dl-src-toggle').count(), 0, '没有源码开关');
  assert.equal(await page.locator('.dl-legend-toggle, .dl-legend, #dl-legend-panel').count(), 0, '没有图例按钮');
  const row = await page.locator('.dl-pr-bar').evaluate(el => ({ height: el.getBoundingClientRect().height, scroll: el.scrollWidth - el.clientWidth }));
  assert.ok(row.height <= 46 && row.scroll <= 0, `顶栏不换行不溢出：${JSON.stringify(row)}`);
}
