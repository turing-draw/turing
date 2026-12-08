import { openCourseToc, waitNarration, movePointFrame, frameStatus, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';
import { toDiskSession } from '../../sync-content.mjs';
import { overviewFrames, templateFrames } from '../../fixtures/semantic-frames.mjs';
import { proveLocalFrame } from '../local-motion-proof.mjs';
export const name='semantic-overview';
export const tier='fast';
export const timeoutMs=180000;
export async function run(h){
 const raw=JSON.parse(await readFile('scripts/fixtures/authored-course.json','utf8'));
 for(const[id,frames]of Object.entries(overviewFrames)){const step=raw.lesson.steps.find(step=>step.id===+id);step.frames=structuredClone(frames);step.focus=[...new Set(frames.flatMap(frame=>frame.focus))];}
 raw.lesson.steps.find(s=>s.id===7).points.find(p=>p.id==='point_07_03').frames=structuredClone(templateFrames);
 const fixture=await sessionResponseWithLayouts(toDiskSession(raw,raw.sessionId));fixture.test=true;
 assert.equal(fixture.lessonError,null,'概览和子点分镜都应经过数据校验');
 const out=process.env.OVERVIEW_OUT,rows=[];if(out)await mkdir(out,{recursive:true});
 for(const[width,height,theme]of[[1440,900,'light'],[1440,900,'dark'],[1024,768,'light'],[1024,768,'dark'],[820,1180,'light'],[820,1180,'dark']]){
  const page=await h.openPage({fixture,viewport:{width,height},touch:width!==1440,theme});
  await openCourseToc(page);
  const seen={};
  for(const id of[3,17]){
   await openCourseToc(page);
   await page.locator(`.dl-toc-row[data-step="${id}"]:not(.dl-toc-sub)`).click();await cameraSettled(page);
   const diagram=id===3?'module':'flow';await page.locator(`.dl-diagram-tab[data-diagram="${diagram}"]`).click();await cameraSettled(page);
   const frames=overviewFrames[id];
   for(let index=0;index<frames.length;index++){
    assert.equal((await frameStatus(page)),`取景 ${index+1}/${frames.length}`);
    assert.equal(await page.evaluate(()=>window.__dlFrames.label),frames[index].title);
    await waitNarration(page);
    assert.equal(await page.locator('.dl-point-frame-text').innerText(),frames[index].text);
    assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(),String(id),'概览不能冒充子点');
    const proof=await proveLocalFrame(page,fixture.lesson,fixture.lesson.steps.find(step=>step.id===id));
    assert.deepEqual(proof.labels.map(label=>label.id),[frames[index].anchor]);
    if(out)await page.screenshot({path:`${out}/${width}x${height}-${theme}-step${id}-${index+1}.png`});
    rows.push({width,height,theme,step:id,index,...proof});
    if(index<frames.length-1){await movePointFrame(page, 1);await cameraSettled(page);}
   }
   // 2026-11-10：手动切图回到那张图上次看过的位置；第一次去才是第一步（模块图第 1 步、链路图第 4 步）。
   const other=diagram==='module'?'flow':'module';await page.locator(`.dl-diagram-tab[data-diagram="${other}"]`).click();await cameraSettled(page);
   const expected=seen[other]??(other==='flow'?'4':'1');seen[other]=expected;
   assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(),expected,'手动切图回到该图上次的位置，首次为第一步');
   await page.locator(`.dl-diagram-tab[data-diagram="${diagram}"]`).click();await cameraSettled(page);
   assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(),String(id),'切回来回到刚才看的步');
   assert.equal(await frameStatus(page),`取景 ${frames.length}/${frames.length}`,'切回来保留刚才的取景');
   seen[diagram]=String(id);
  }
  await h.closePage(page);
 }
 if(out)await writeFile(`${out}/report.json`,JSON.stringify(rows,null,2)+'\n');
}
