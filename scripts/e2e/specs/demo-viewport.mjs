import { revealTocPoint, movePointFrame, cameraSettled, frameStatus } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';
import { toDiskSession } from '../../sync-content.mjs';
import { proveLocalFrame } from '../local-motion-proof.mjs';

export const name = 'demo-viewport';
export const tier = 'fast';
export const timeoutMs = 240000;

export async function run(h) {
  const raw = JSON.parse(await readFile('scripts/fixtures/authored-course.json', 'utf8'));
  const fixture = await sessionResponseWithLayouts(toDiskSession(raw, raw.sessionId)); fixture.test = true;
  const point = fixture.lesson.steps.find(step => step.id === 3).points.find(point => point.id === 'point_03_01');
  const out = process.env.DEMO_OUT, rows = [];
  if (out) await mkdir(out, { recursive: true });
  for (const [width, height, touch] of [[1440, 900, false], [1024, 1366, true]]) {
    const page = await h.openPage({ fixture, viewport: { width, height }, touch });
    const pick = async () => {
      
      await revealTocPoint(page, 'point_03_01');
      const target = page.locator('.dl-toc-sub[data-point="point_03_01"]');
      if (touch) await target.tap(); else await target.click();
      await cameraSettled(page);
    };
    const unchanged = async () => {
      assert.equal(await page.evaluate(() => window.__dlDiag.current), 'module');
      assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(), '3.1');
    };
    await page.locator('.dl-diagram-tab[data-diagram="module"]').click(); await pick();
    const total = +(await frameStatus(page)).match(/取景 1\/(\d+)/)[1], frames = [];
    assert.ok(total > 1);
    // 2026-11-10 跟进：演示按钮已删除；这里只逐段检查取景可读、每段都有新对象。
    for (let index = 0; index < total; index++) {
      const proof = await proveLocalFrame(page, fixture.lesson, point, { screenshot: out ? `${out}/${width}x${height}-frame-${index + 1}.png` : undefined });
      assert.equal(proof.index, index); frames.push(proof);
      await unchanged();
      if (index < total - 1) { await movePointFrame(page, 1); await cameraSettled(page); }
    }
    const concepts = new Set();
    for (const frame of frames) {
      assert.ok(!frame.route && !frame.caption.includes('沿线'));
      assert.ok(frame.labels.some(label => !concepts.has(label.id)), '每个兼容镜头都应新增可读对象');
      frame.labels.forEach(label => concepts.add(label.id));
    }
    await pick();
    await page.locator('.dl-diagram-tab[data-diagram="flow"]').click(); await cameraSettled(page);
    // 2026-11-10 批次 1：手动切到链路图时讲解跳到链路图第一步；再选模块讲解会自动切回模块图。
    assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(), '4', '手动切图后讲解跳到该图第一步');
    await pick(); assert.equal(await page.evaluate(() => window.__dlDiag.current), 'module', '选模块讲解自动切回模块图');
    await page.locator('.dl-diagram-tab[data-diagram="flow"]').click(); await cameraSettled(page);
    await page.locator('.dl-diagram-tab[data-diagram="module"]').click(); await pick();
    assert.match(await frameStatus(page), /^取景 1\//, '返回并重选从第一可读段开始');
    rows.push({ width, height, total, frames });
    if (out) await writeFile(`${out}/report.json`, JSON.stringify(rows, null, 2) + '\n');
    console.log(`demo-viewport ${width}x${height}: ${total} local frames; ${concepts.size} readable subjects`);
    await h.closePage(page);
  }
}
