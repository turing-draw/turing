import { openCourseToc, waitNarration, cameraSettled, revealTocPoint } from '../helpers.mjs';
// Regression for the synthetic workshop: entering a whole step after the initial fit
// must keep labels readable, while the explicit full-map action can fit the map.
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';
import { toDiskSession } from '../../sync-content.mjs';
export const name = 'preview-p1';
export const tier = 'fast';
export const timeoutMs = 120000;
export async function run(h) {
  const raw = JSON.parse(await readFile('scripts/fixtures/authored-course.json', 'utf8'));
  const fixture = await sessionResponseWithLayouts(toDiskSession(raw, raw.sessionId));
  fixture.test = true;
  const out = process.env.CH1_SHOTS;
  if (out) await mkdir(out, { recursive: true });
  for (const [width,height] of [[1440,900],[1024,1366],[1024,768],[820,1180]]) {
    const page = await h.openPage({ fixture, viewport:{width,height}, touch:width!==1440 });
    const ensureToc = () => openCourseToc(page);
    const pick = async locator => { await ensureToc(); if (width===1440) { await locator.focus(); await page.keyboard.press('Enter'); } else await locator.tap(); await cameraSettled(page); };
    const suffix = process.env.BASELINE ? 'before' : 'after';
    const shot = async label => { if (out) await page.screenshot({path:`${out}/${width}x${height}-${label}-${suffix}.png`}); };
    await cameraSettled(page);
    const title = page.locator('.dl-toc-row[data-step="3"]:not(.dl-toc-sub) .dl-toc-text');
    await ensureToc();
    await title.scrollIntoViewIfNeeded();
    const geometry = await title.evaluate(el => {
      const s=getComputedStyle(el), r=el.getBoundingClientRect();
      return {text:el.textContent,width:el.clientWidth,scrollWidth:el.scrollWidth,height:r.height,lineHeight:parseFloat(s.lineHeight),whiteSpace:s.whiteSpace,overflow:s.overflow};
    });
    await shot('toc');
    if (!process.env.BASELINE) {
      assert.match(geometry.text,/跟随一张订单卡/);
      assert.equal(geometry.whiteSpace,'normal','整步标题必须换行');
      // 2026-11-10：目录去掉类型标记后标题更宽，可能一行放下；要求是不截断。
      assert.ok(geometry.scrollWidth<=geometry.width+1,'工序长标题应完整换行');
    }
    const row=page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)');
    await pick(row);
    const zoom=await page.evaluate(()=>window.__dlApi.getAppState().zoom.value);
    await shot('step1');
    if (!process.env.BASELINE) assert.ok(zoom>=.6,`${width}x${height} 整步大 focus zoom=${zoom}，应至少 0.6`);
    await page.getByRole('button',{name:'看全图',exact:true}).click(); await cameraSettled(page);
    const fullZoom=await page.evaluate(()=>window.__dlApi.getAppState().zoom.value);
    await shot('full');
    if (!process.env.BASELINE) assert.ok(fullZoom<.6,`看全图应允许低于 60%：${fullZoom}`);
    // Re-enter the step after fitting the map: the floor must be applied again.
    await pick(row);
    const reentry=await page.evaluate(()=>window.__dlApi.getAppState().zoom.value);
    if (!process.env.BASELINE) assert.ok(reentry>=.6,`看全图后回整步应恢复可读缩放：${reentry}`);
    await revealTocPoint(page, 'point_01_03');
    await pick(page.locator('.dl-toc-sub[data-point="point_01_03"]'));
    await waitNarration(page);
    const text=await page.locator('.dl-pr-body').innerText();
    await shot('point12');
    if (!process.env.BASELINE) {
      assert.match(text,/工单/);
      assert.match(text,/交接章/);
      for (const id of ['station_002','station_003']) assert.ok(fixture.lesson.steps[0].points.find(p=>p.id==='point_01_03').focus.includes(id));
    }
    console.log(`preview-p1 ${width}x${height}: step=${zoom*100}% full=${fullZoom*100}% reentry=${reentry*100}% workshop=${geometry.text.includes('订单卡')}`);
    await h.closePage(page);
  }
}
