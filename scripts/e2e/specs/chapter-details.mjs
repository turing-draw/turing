import { openCourseToc } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

export const name = 'chapter-details';
export const tier = 'fast';

const longLegend = '跨进程 ZMQ 消息；线程间交接和 Executor/Worker 的完整路径说明';
const longTitle = '第一章很长的子点标题：请求经过多个组件、队列和处理阶段后继续前进';

async function save(page, name) {
  if (!process.env.CH1_DETAILS_OUT) return;
  const out = resolve(process.env.CH1_DETAILS_OUT);
  await mkdir(out, { recursive: true });
  await page.screenshot({ path: resolve(out, `${name}.png`) });
}

export async function run(h) {
  const fixture = structuredClone(h.fixture);
  fixture.test = true;
  fixture.lesson.legend[0].label = longLegend;
  fixture.lesson.steps[0].points[0].title = longTitle;
  const pointId = fixture.lesson.steps[0].points[0].id;
  const note = fixture.lesson.nodes.find(n => n.id === 'station_021');
  note.label = `图例\n颜色 = 模块\n${Array.from({ length: 12 }, (_, i) => `说明第 ${i + 1} 行`).join('\n')}\n图例结束`;
  delete fixture.layouts;

  for (const [name, viewport, touch] of [
    ['desktop', { width: 1440, height: 900 }, false],
    ['ipad', { width: 820, height: 1180 }, true],
    ['phone', { width: 390, height: 844 }, true],
  ]) {
    const page = await h.openPage({ fixture, viewport, touch });
    // 图例已删除（2026-11-10 20:02）。
    assert.equal(await page.locator('.dl-legend, .dl-legend-toggle, .dl-legend-fab').count(), 0, `${name}: 没有图例入口`);

    await openCourseToc(page);
    const row = page.locator(`.dl-toc-sub[data-step="1"][data-point=${JSON.stringify(pointId)}]`);
    await row.scrollIntoViewIfNeeded();
    await save(page, `${name}-toc`);
    const title = row.locator('.dl-toc-text');
    const titleGeometry = await title.evaluate(el => ({
      width: el.clientWidth, scrollWidth: el.scrollWidth, height: el.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight), whiteSpace: getComputedStyle(el).whiteSpace,
    }));
    assert.equal(await title.innerText(), longTitle);
    assert.ok(titleGeometry.whiteSpace !== 'nowrap' && titleGeometry.scrollWidth <= titleGeometry.width + 1
      && titleGeometry.height > titleGeometry.lineHeight * 1.4, `${name}: 子点标题应完整换行`);
    const parentX = await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub) .dl-toc-text').evaluate(el => el.getBoundingClientRect().x);
    const childX = await title.evaluate(el => el.getBoundingClientRect().x);
    assert.ok(childX > parentX, `${name}: 子点应缩进，和大步骤区分`);
    await row.click();
    await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1.1');
    await h.closePage(page);
  }
}
