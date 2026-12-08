import { openCourseToc, waitNarration, cameraSettled, canvasPoint, pointerClick } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

export const name = 'diagram-mode';
export const tier = 'fast';
const fixture = JSON.parse(await readFile('scripts/fixtures/code-names-lesson.json', 'utf8'));
fixture.lesson.steps[0].points = [
  { id: 'local', title: '当前模块', focus: ['station_037'], text: '查看[链路细节](node:station_128)以及[当前模块](node:station_037)。' },
  { id: 'foreign', title: '另一图的讲解', focus: ['station_128'], text: '链路正文。' },
];
fixture.lesson.nodes.find(item => item.id === 'station_128').module = 'station_037';
delete fixture.layouts;
async function mode(page, expected, message = '图模式') {
  await cameraSettled(page);
  assert.equal(await page.evaluate(() => window.__dlDiag.current), expected, message);
}
// 2026-11-10 批次 1：讲解跟着图走。整步 1 和 1.1 在 main，1.2 与整步 2 在 old。
const narrationDiagram = { '1': 'main', '1.1': 'main', '1.2': 'old', '2': 'old' };
async function follows(page) {
  await cameraSettled(page);
  const tag = (await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim();
  assert.ok(tag in narrationDiagram, `unexpected narration ${tag}`);
  assert.equal(await page.evaluate(() => window.__dlDiag.current), narrationDiagram[tag], `讲解 ${tag} 应显示在它的图上`);
  assert.equal(await page.getByText('本讲解的图示在旧课程，可在顶部切换图。', { exact: true }).count(), 0, '跟随后不再提示手动切图');
}
async function select(page, step, point) {
  await openCourseToc(page);
  
  await page.locator(`.dl-toc-row[data-step="${step}"]${point ? `[data-point="${point}"]` : ':not(.dl-toc-sub)'}`).click();
}
async function shot(page, file) {
  if (!process.env.MODE_UI_OUT) return;
  await mkdir(process.env.MODE_UI_OUT, { recursive: true });
  await page.screenshot({ path: resolve(process.env.MODE_UI_OUT, file) });
}
export async function run(h) {
  const subpoints = structuredClone(fixture);
  subpoints.lesson.steps = [subpoints.lesson.steps[0]];
  // validateLesson fills missing whole steps up to the highest element step.
  for (const item of [...subpoints.lesson.nodes, ...subpoints.lesson.edges, ...(subpoints.lesson.groups ?? [])]) item.step = 1;
  const firstVisit = await h.openPage({ fixture: subpoints, viewport: { width: 820, height: 1180 }, touch: true });
  await select(firstVisit, 1, 'local');
  await firstVisit.getByRole('tab', { name: /制作路线/ }).click();
  await mode(firstVisit, 'old');
  const current = firstVisit.locator('.dl-pr-card');
  assert.equal(await current.getAttribute('data-point'), 'foreign', '新图只有跨图子点时首次进入即对准它');
  assert.equal(await current.locator('.dl-pr-sec.on p').innerText(), '链路正文。');
  await h.closePage(firstVisit);
  for (const [label, viewport, touch] of [
    ['desktop', { width: 1440, height: 900 }, false], ['pad', { width: 1024, height: 1366 }, true],
  ]) {
    const page = await h.openPage({ fixture, viewport, touch });
    await mode(page, 'main');
    await pointerClick(page, await canvasPoint(page, 'station_037'), touch);
    await select(page, 1, 'local');
    // 2026-11-10：两张图在讲解里不再互相关联，跨图引用只显示为普通文字。
    await waitNarration(page);
    const foreign = page.locator('.dl-pr-card .dl-link-dead');
    assert.equal(await foreign.count(), 1, '跨图正文引用显示为普通文字');
    assert.equal(await foreign.getAttribute('title'), null, '跨图引用不再提示去另一张图');
    assert.equal(await foreign.getAttribute('role'), null, '跨图引用不伪装成可定位控件');
    await page.locator('.dl-pr-card a.dl-link[data-ids="station_037"]').click();
    await mode(page, 'main');
    await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowDown');
    await mode(page, 'old', '下一子点的图示在旧课程时自动切过去'); await follows(page);
    await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowUp');
    await mode(page, 'main', '返回 1.1 自动切回'); await follows(page);
    await select(page,2);
    await mode(page, 'old'); await follows(page);
    await select(page,1);
    await mode(page, 'main'); await follows(page);
    await select(page, 1, 'foreign');
    await mode(page, 'old'); await follows(page);
    await select(page, 1, 'local');
    await mode(page, 'main');
    await shot(page, `${label}-module.png`);
    // 手动切图（2026-11-10）：当前讲解（1.1，main）不在旧课程上，讲解回到旧课程上次看过的子点 1.2（foreign）。
    await page.getByRole('tab', { name: /制作路线/ }).click();
    await mode(page, 'old');
    assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(), '1.2', '手动切图回到该图上次看过的子点');
    assert.equal((await page.locator('.dl-pr-count').innerText()).trim(), '第 1 步 · 子点 2/2');
    await page.getByRole('tab', { name: /工位总览/ }).click();
    await mode(page, 'main');
    assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(), '1.1', '切回来回到刚才的子点');
    await select(page, 1, 'local');
    await mode(page, 'main', '目录选 1.1 自动切回模块图');
    await select(page, 2);
    await mode(page, 'old');
    await shot(page, `${label}-chain.png`);
    // 源码功能已删除（2026-11-10）：点有源码字段的节点也不显示源码卡片。
    await pointerClick(page, await canvasPoint(page, 'station_128'), touch);
    assert.equal(await page.locator('.dl-source-card, .dl-point-sources, [aria-label="源码引用"]').count(), 0, '不再显示源码卡片');
    // 连续重复选择、跨章节键盘导航：图始终跟着讲解。
    for (let i = 0; i < 2; i++) {
      await select(page, 1, 'foreign'); await follows(page);
      await waitNarration(page);
      await page.locator('.dl-pr-body').focus();
      await page.keyboard.press('ArrowLeft'); await follows(page);
      await page.keyboard.press('ArrowDown'); await follows(page);
    }
    // 手动切图到讲解已在的图（main 上的 1.x）时不改讲解。
    await select(page, 1, 'local'); await mode(page, 'main');
    await page.getByRole('tab', { name: /工位总览/ }).click();
    await mode(page, 'main');
    await select(page, 1, 'local');
    await h.closePage(page);
  }
}
