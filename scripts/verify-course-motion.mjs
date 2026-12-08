import { openCourseToc } from './e2e/helpers.mjs';
// Local-only course replay: the learner manually visits readable local frames.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { startPreview } from './lib/preview.mjs';
import { stepDiagram } from '../src/lib/lesson.mjs';
import { cameraSettled } from './e2e/helpers.mjs';
import { proveLocalFrame, proveAuthorGeometry } from './e2e/local-motion-proof.mjs';
const fixture = JSON.parse(readFileSync('scripts/fixtures/authored-course.json'));
const out = process.env.OUT || '../review/course-motion'; mkdirSync(out, { recursive: true });
const selected = process.env.POINTS?.split(',') || ['point_02_07', 'point_03_01', 'point_03_03', 'point_07_03', 'point_11_04', 'point_14_04', 'point_17_04'];
const srv = await startPreview(process.env.DIST || 'dist'); let browser;
const report = { base: srv.base, viewport: { width: 1440, height: 900 }, simulated: true, points: [], errors: [] };
try {
  browser = await chromium.launch({ timeout: 15000 });
  const page = await browser.newPage({ locale: 'zh-CN', viewport: report.viewport, reducedMotion: 'no-preference' });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path === '/api/session/current' ? fixture : path === '/api/rev' ? { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } : [] });
  });
  await page.goto(srv.base, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && window.__dlMotion, null, { timeout: 120000 });
  for (const id of selected) {
    console.log('checking', id);
    const step = fixture.lesson.steps.find(step => step.points?.some(point => point.id === id)), point = step.points.find(point => point.id === id);
    const pick = async () => {
      await openCourseToc(page);
      await page.locator(`.dl-toc-row[data-point="${id}"]`).click(); await cameraSettled(page);
    };
    const diagram = stepDiagram(fixture.lesson, step, point), other = fixture.lesson.diagrams.find(item => item.id !== diagram).id;
    await page.locator(`.dl-diagram-tab[data-diagram="${other}"]`).click(); await cameraSettled(page); await pick();
    assert.equal(await page.evaluate(() => window.__dlDiag.current), other, '选择讲解不能自动切图');
    await page.locator(`.dl-diagram-tab[data-diagram="${diagram}"]`).click(); await cameraSettled(page); await pick();
    const nav = page.getByRole('navigation', { name: '子点分段取景' });
    const total = await nav.count() ? +(await nav.locator('b').innerText()).match(/取景 1\/(\d+)/)[1] : 1;
    const row = { id, step: step.id, diagram, total, frames: [] }, covered = new Set();
    for (let index = 0; index < total; index++) {
      const proof = await proveLocalFrame(page, fixture.lesson, point, { screenshot: `${out}/${id}-frame-${index + 1}.png` });
      row.frames.push(proof); proof.observedHops.forEach(index => covered.add(index));
      assert.equal(await page.evaluate(() => window.__dlDiag.current), diagram, '逐段播放保持手选图');
      if (index < total - 1) { await nav.getByRole('button', { name: '下一段', exact: true }).click(); await cameraSettled(page); }
    }
    assert.deepEqual([...covered].sort((a, b) => a - b), point.demo.map((_, index) => index), `${id}: 全部作者 hop 必须在可读局部段获得真实播放证据`);
    row.observedHops = [...covered]; row.geometry = proveAuthorGeometry(row.frames, point); report.points.push(row);
    writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
    console.log(`${id}: ${total} readable local frames; ${covered.size}/${point.demo.length} ordered author hops sampled`);
  }
  assert.deepEqual(report.errors, []);
  console.log('PASS representative readable local course replay:', selected.join(', '));
} finally { writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2)); await browser?.close(); srv.stop(); }
