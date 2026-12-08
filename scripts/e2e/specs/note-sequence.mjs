import assert from 'node:assert/strict';
import { sequenceFixture } from '../../fixtures/note-sequence.mjs';

// 2026-11-10：笔记视图（主线笔记、导出）已删除；学习界面里的交接序号保留。
export const name = 'note-sequence';
export const tier = 'fast';

export async function run(h) {
  const fixture = sequenceFixture();
  const page = await h.openPage({ viewport: { width: 1440, height: 900 }, fixture });
  assert.equal(await page.getByRole('button', { name: '笔记视图' }).count(), 0, '笔记视图入口已删除');
  assert.equal(await page.getByRole('region', { name: '主线笔记' }).count(), 0);
  await page.getByRole('button', { name: '看全图', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-edge-seq]').length > 0);
  const markers = await page.locator('[data-edge-seq]').evaluateAll(els => els.map(el => ({ id: el.dataset.edgeSeq,
    x: Number(el.dataset.x), y: Number(el.dataset.y), direction: el.dataset.direction })));
  assert.equal(markers.length, 8, '去程和回程交接都应显示');
  assert.deepEqual(markers.map(marker => marker.id), Array.from({ length: 8 }, (_, i) => `ae${i + 1}`));
  assert.equal(markers[5].direction, '回程');
  assert.ok(markers.every(marker => Number.isFinite(marker.x) && Number.isFinite(marker.y)));
  // 图例和图例里的顺序说明已删除（2026-11-10 20:02），画布上的交接序号保留。
  assert.equal(await page.locator('.dl-legend, .dl-legend-toggle, .dl-sequence-guide').count(), 0, '没有图例入口');
  await page.locator('.dl-diagram-tab[data-diagram="b"]').click();
  await page.waitForFunction(() => window.__dlDiag?.current === 'b' && document.querySelectorAll('[data-edge-seq]').length === 2);
  await page.locator('.dl-diagram-tab[data-diagram="c"]').click();
  await page.waitForFunction(() => window.__dlDiag?.current === 'c');
  assert.equal(await page.locator('[data-edge-seq]').count(), 0, '没有 seq 的图不画序号');
  await h.closePage(page);
}
