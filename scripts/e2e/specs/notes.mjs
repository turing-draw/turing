import { openCourseToc, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';

export const name = 'notes-off-canvas';
export const tier = 'fast';

function fixtureWithNotes(original) {
  const fixture = structuredClone(original);
  delete fixture.layouts;
  fixture.test = true;
  const lesson = fixture.lesson;
  lesson.nodes.find(n => n.id === 'station_021').label = `图例\n**自定义蓝色**\n第二行\n${Array.from({ length: 12 }, (_, i) => `说明第 ${i + 1} 行`).join('\n')}\n\n- 甲项\n- 乙项`;
  lesson.nodes.find(n => n.id === 'station_025').label = '第一节范围\n**起点**\n第二行\n\n- 范围甲\n- 范围乙';
  lesson.nodes.push(
    { id: 'kept-note', label: '图例\n明确保留的旁注', kind: 'note', role: 'note', diagram: 'module', step: 1 },
    { id: 'ordinary-range', label: '普通范围', diagram: 'module', step: 1 },
    { id: 'zone_016_title', label: '另一个图例', kind: 'note', role: 'legend', diagram: 'module', step: 1 },
    { id: 'flow-legend', label: '其他图说\n**跨图图例**', kind: 'note', role: 'legend', diagram: 'flow', step: 4 },
    { id: 'flow-scope', label: '自定义范围\n**独立范围**', kind: 'note', role: 'scope', diagram: 'flow', step: 4 },
  );
  lesson.edges.push(
    { id: 'hidden-in', from: 'station_001', to: 'station_021', diagram: 'module', step: 1 },
    { id: 'hidden-out', from: 'station_025', to: 'station_001', diagram: 'module', step: 3 },
  );
  lesson.groups.find(g => g.id === 'zone_016').children.push('kept-note', 'ordinary-range');
  lesson.steps.find(s => s.id === 4).narration = '';
  return fixture;
}

async function visibleIds(page) {
  return page.evaluate(() => window.__dlApi.getSceneElements().filter(element => !element.isDeleted).map(element => element.id));
}

// 2026-11-10 20:02：「图例」按钮和面板已删除。图例/范围旁注仍移出画布，但不再另外显示。
const noLegend = async (page, label) => assert.equal(await page.locator('.dl-legend, .dl-legend-toggle, .dl-legend-fab, #dl-legend-panel').count()
  + await page.getByRole('button', { name: /图例/ }).count(), 0, `${label}: 没有图例入口`);

export async function run(h) {
  for (const [name, viewport, touch] of [
    ['desktop', { width: 1440, height: 900 }, false],
    ['ipad', { width: 820, height: 1180 }, true],
    ['phone', { width: 390, height: 844 }, true],
  ]) {
    const fixture = fixtureWithNotes(h.fixture);
    const page = await h.openPage({ viewport, touch, fixture });
    const ids = await visibleIds(page);
    for (const id of ['station_021', 'station_025', 'zone_016_title', 'hidden-in', 'hidden-out']) assert.ok(!ids.includes(id), `${name}: ${id} 不应在画布上`);
    for (const id of ['kept-note', 'ordinary-range', 'station_001', 'zone_016_title_']) assert.ok(ids.includes(id), `${name}: ${id} 应留在画布上`);

    await noLegend(page, name);

    // 2026-11-10：目录只列模块，范围说明和导语不再出现在目录里，也不回到画布上。
    await openCourseToc(page);

    assert.equal(await page.locator('.dl-toc-scope, .dl-toc-intro-toggle').count(), 0, '目录不显示范围说明和导语');
    assert.doesNotMatch(await page.locator('.dl-toc-list').innerText(), /第一节范围|范围甲/, '范围说明不进目录');

    if (name === 'desktop') {
      await page.keyboard.press('Escape');
      await page.locator('.dl-diagram-tab[data-diagram="flow"]').click();
      await page.waitForFunction(() => window.__dlDiag.current === 'flow' && window.__dlApi.getSceneElements().some(e => e.id === 'station_123'), null, { timeout: 60000 });
      const flowIds = await visibleIds(page);
      for (const id of ['station_029', 'station_036', 'station_123']) assert.ok(flowIds.includes(id), `${id} 仍是画布旁注`);
      for (const id of ['flow-legend', 'flow-scope']) assert.ok(!flowIds.includes(id), `${id} 不应在画布上`);
      await noLegend(page, `${name} flow`);
    }
    await h.closePage(page);
  }

  // 同一会话更新 role：保留步骤、图和镜头，重建可见场景。
  const live = fixtureWithNotes(h.fixture);
  const livePage = await h.openPage({ viewport: { width: 1440, height: 900 }, fixture: live });
  await cameraSettled(livePage);
  const before = await livePage.evaluate(() => {
    const s = window.__dlApi.getAppState();
    return { diagram: window.__dlDiag.current, x: s.scrollX, y: s.scrollY, zoom: Number(s.zoom.value) };
  });
  live.lesson.nodes.find(n => n.id === 'station_025').label = '第一节范围\n更新后的范围';
  live.lesson.nodes.find(n => n.id === 'kept-note').role = 'legend';
  live.updatedAt = '2026-11-04T00:00:01.000Z';
  await livePage.waitForFunction(() => !window.__dlApi.getSceneElements().some(e => !e.isDeleted && e.id === 'kept-note'), null, { timeout: 20000 });
  await cameraSettled(livePage);
  const after = await livePage.evaluate(() => {
    const s = window.__dlApi.getAppState();
    return { diagram: window.__dlDiag.current, x: s.scrollX, y: s.scrollY, zoom: Number(s.zoom.value) };
  });
  assert.equal(after.diagram, before.diagram);
  for (const key of ['x', 'y', 'zoom']) assert.ok(Math.abs(after[key] - before[key]) < 0.01, `实时更新应保留镜头 ${key}`);
  assert.ok(await livePage.locator('.dl-pr-card[data-step="1"]').count(), '同一会话更新保留步骤');
  await noLegend(livePage, 'live');
  await h.closePage(livePage);
}
