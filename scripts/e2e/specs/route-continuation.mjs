import { navigationFailure, frameFailure, assertReturnCamera } from '../frame-failure.mjs';
import { openCourseToc, waitNarration, revealTocPoint, movePointFrame, frameStatus, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';
import { toDiskSession } from '../../sync-content.mjs';
import { templateFrames } from '../../fixtures/semantic-frames.mjs';
import { proveLocalFrame } from '../local-motion-proof.mjs';

export const name = 'route-continuation';
export const tier = 'fast';
export const timeoutMs = 240000;
export async function run(h) {
  const raw = JSON.parse(await readFile('scripts/fixtures/authored-course.json', 'utf8'));
  const fixture = await sessionResponseWithLayouts(toDiskSession(raw, raw.sessionId)); fixture.test = true;
  const point = fixture.lesson.steps.find(step => step.id === 7).points.find(point => point.id === 'point_07_03');
  // This executable integration example does not overwrite the content author's JSON.
  point.frames = structuredClone(templateFrames);
  const rows = [], out = process.env.ROUTE_OUT;
  if (out) await mkdir(out, { recursive: true });
  for (const [width, height, theme] of [[1440,900,'light'],[1440,900,'dark'],[1024,768,'light'],[1024,768,'dark'],[820,1180,'light'],[820,1180,'dark']]) {
    const page = await h.openPage({ fixture, viewport: { width, height }, touch: width !== 1440, theme });
    const where={out,spec:name,viewport:{width,height},theme,step:7,point:point.id,frame:1,direction:'forward',ids:point.focus};
    const frames=[];
    try {
      await openCourseToc(page);
      await revealTocPoint(page, 'point_07_03');
      await page.locator('.dl-toc-sub[data-point="point_07_03"]').click(); await cameraSettled(page);
      // 2026-11-10 批次 1：讲解跟着图走，7.3 的图示在链路图，选中即自动切过去。
      assert.equal(await page.evaluate(() => window.__dlDiag.current), 'flow', '讲解自动切到它的图');
      await page.locator('.dl-diagram-tab[data-diagram="flow"]').click(); await cameraSettled(page);
      assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(),'7.3','手动切图保留讲解');
      for (let index=0; index<3; index++) {
        Object.assign(where,{frame:templateFrames[index].id,ids:templateFrames[index].focus});
        assert.equal((await frameStatus(page)),`取景 ${index+1}/3`);
        assert.equal(await page.evaluate(()=>window.__dlFrames.label),templateFrames[index].title);
        await waitNarration(page);
        assert.equal(await page.locator('.dl-point-frame-text').innerText(),templateFrames[index].text,'每次下一段带来新的可复述内容');
        let describe;
        const proof = await proveLocalFrame(page, fixture.lesson, point, {out,theme,onMeasurement:read=>{describe=read;}});
        try {
          assert.deepEqual(proof.labels.map(label=>label.id),[templateFrames[index].anchor],'等待、模板、合并各自的主体应完整可读');
          assert.ok(proof.labels[0].px.every(px=>px>=12),'主体标签至少12 CSS px');
          assert.ok(!proof.route && !proof.caption.includes('沿线'),'路由几何不生成教学概念');
          if(index===2) assert.match(await page.locator('.dl-point-frame-text').innerText(),/两路输入.*折线稿.*彩纸包.*完整工单/s,'汇合镜头必须说明两路输入与产物');
        } catch (error) { throw frameFailure(error,out,name,describe); }
        if(out) await page.screenshot({path:`${out}/${width}x${height}-${theme}-7.3-${index+1}.png`});
        frames.push(proof);
        if(index<2){await movePointFrame(page, 1);await cameraSettled(page);assert.equal(await page.evaluate(()=>window.__dlMotion.active()),0);}
      }
      for(let index=1;index>=0;index--){
        Object.assign(where,{frame:templateFrames[index].id,ids:templateFrames[index].focus,direction:'reverse'});
        await movePointFrame(page, -1);await cameraSettled(page);
        assert.equal((await frameStatus(page)),`取景 ${index+1}/3`);
        await assertReturnCamera(page,frames[index].camera,'反向导航恢复同一语义镜头',
          {out,spec:name,viewport:{width,height},theme,step:7,point:point.id,frame:templateFrames[index].id,index,direction:'reverse',ids:[templateFrames[index].anchor]});
      }
    } catch (error) { throw await navigationFailure(error,page,where); }
    rows.push({width,height,theme,total:3,frames});await h.closePage(page);
  }
  if(out)await writeFile(`${out}/report.json`,JSON.stringify(rows,null,2)+'\n');
}
