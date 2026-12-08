import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cameraSettled, uiSettled, pickToc } from '../helpers.mjs';
import { measureFitGeometry } from '../fit-geometry.mjs';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';

export const name = 'fit-center';
export const tier = 'fast';
export const timeoutMs = 180_000;

export async function run(h) {
  const reports = [];
  const out = process.env.FIT_CENTER_OUT;
  if (out) await mkdir(out, { recursive: true });
  async function centered(page, label) {
    await page.locator('.dl-zoom .dl-code-toggle').click();
    await cameraSettled(page);
    await uiSettled(page);
    const r = await page.evaluate(measureFitGeometry);
    reports.push({ label, ...r });
    if (out) {
      await page.screenshot({ path: join(out, `${label}.png`) });
      await writeFile(join(out, 'measurements.json'), JSON.stringify(reports, null, 2) + '\n');
    }
    assert.ok(r.canvas.width === r.width && r.canvas.height === r.height, `${label}: 场景尺寸等于可见视口`);
    assert.ok(Math.abs(r.dxPercent) < 2 && Math.abs(r.dyPercent) < 2,
      `${label}: 看全图中心偏差 <2% 视口：${JSON.stringify(r)}`);
    assert.ok(r.box.left >= r.visible.left - 3 && r.box.right <= r.visible.right + 3
      && r.box.top >= r.visible.top - 3 && r.box.bottom <= r.visible.bottom + 3,
    `${label}: 整图完整落在实际控件外 ${JSON.stringify(r)}`);
    return r;
  }
  for (const [label, width, height, touch, query] of [
    ['desktop', 1440, 900, false, ''],
    ['tablet', 1180, 820, true, ''],
    ['portrait', 1024, 1366, true, ''],
    ['phone', 393, 852, true, ''],
    ['phone-landscape', 852, 393, true, ''],
    ['embed', 1280, 800, false, '?embed=1'],
  ]) {
    const page = await h.openPage({ viewport: { width, height }, touch, query });
    if (width < 700 || height < 520) await pickToc(page, h.fixture.lesson.steps[0].id);
    await page.locator('.dl-pr-card, .dl-pop').waitFor({ state: 'visible' });
    await cameraSettled(page); await uiSettled(page);
    await centered(page, `${label}-card`);
    // A second click must preserve the same visible-region center.
    await centered(page, `${label}-repeat`);
    if (label === 'desktop') {
      const before = await page.locator('.dl-pr-card').boundingBox();
      const head = await page.locator('.dl-pr-heading').boundingBox();
      await page.mouse.move(head.x + head.width / 2, head.y + 8);
      await page.mouse.down();
      await page.mouse.move(head.x + head.width / 2 - 100, head.y + 48, { steps: 8 });
      await page.mouse.up();
      await uiSettled(page);
      const after = await page.locator('.dl-pr-card').boundingBox();
      assert.ok(Math.abs(after.x - before.x) > 50, '看全图后仍可拖动讲解卡');
      await centered(page, `${label}-dragged-card`);
    }
    await page.keyboard.press('Escape');
    await page.locator('.dl-pr-card, .dl-pop').waitFor({ state: 'hidden' });
    await centered(page, `${label}-closed`);
    if (label === 'desktop') {
      await page.setViewportSize({ width: 1300, height: 860 });
      await cameraSettled(page); await uiSettled(page);
      const r = await page.evaluate(measureFitGeometry);
      assert.ok(Math.abs(r.dxPercent) < 2 && Math.abs(r.dyPercent) < 2, `看全图改尺寸后保持居中 ${JSON.stringify(r)}`);
      // Explicit step navigation reopens a card and keeps the existing focus-camera behavior.
      await pickToc(page, h.fixture.lesson.steps[1].id);
      await page.locator('.dl-pr-card').waitFor({ state: 'visible' });
      await cameraSettled(page); await uiSettled(page);
      await centered(page, `${label}-reopened`);
    }
    await h.closePage(page);
  }
  for (const query of ['?step=0', '?embed=1&step=0']) {
    const page = await h.openPage({ viewport: { width: 1280, height: 800 }, query, keepAutoNarration: true });
    await cameraSettled(page); await uiSettled(page);
    assert.equal(await page.locator('.dl-pr-card, .dl-pop').count(), 0, '总览没有讲解卡片');
    await centered(page, query.includes('embed') ? 'embed-overview' : 'overview');
    await h.closePage(page);
  }
  // A shallow LR diagram leaves vertical slack, so accidental top alignment is observable.
  const fixture = await sessionResponseWithLayouts({ sessionId: 'fit-center-shallow', lesson: {
    title: '横向交接', direction: 'LR',
    nodes: ['a', 'b', 'c'].map(id => ({ id, label: id, step: 1 })),
    edges: [{ id: 'ab', from: 'a', to: 'b', step: 1 }, { id: 'bc', from: 'b', to: 'c', step: 1 }],
    steps: [{ id: 1, title: '交接', focus: ['a', 'b', 'c'] }],
  } });
  const page = await h.openPage({ viewport: { width: 1440, height: 900 }, fixture, query: '?step=0', keepAutoNarration: true });
  await cameraSettled(page); await uiSettled(page);
  const r = await centered(page, 'desktop-shallow');
  assert.ok(r.box.bottom - r.box.top < (r.visible.bottom - r.visible.top) / 2, '低矮图保留垂直居中余量');
  await h.closePage(page);
}
