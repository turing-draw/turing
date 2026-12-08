import { openCourseToc, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';
import { toDiskSession } from '../../sync-content.mjs';
export const name='course-overview-entrances';
export const tier='fast';
export const timeoutMs=180000;
// The first screen must show the subject of this chapter's entrance, not any bright node.
const expected={1:['station_001'],2:['station_002','station_003'],5:['station_037','station_038'],6:['station_045'],7:['station_050','station_051'],8:['station_055'],11:['station_078'],12:['station_086'],13:['station_090','station_091'],15:['station_100','station_101']};
export async function run(h){
 const raw=JSON.parse(await readFile('scripts/fixtures/authored-course.json','utf8'));
 const fixture=await sessionResponseWithLayouts(toDiskSession(raw,raw.sessionId));fixture.test=true;
 const selections=fixture.lesson.steps.filter(step=>!step.frames);assert.equal(selections.length,10);
 const out=process.env.ENTRANCE_OUT,rows=[];if(out)await mkdir(out,{recursive:true});
 for(const[width,height,theme]of[[1440,900,'light'],[1440,900,'dark'],[1024,768,'light'],[1024,768,'dark'],[820,1180,'light'],[820,1180,'dark']]){
  const page=await h.openPage({fixture,viewport:{width,height},touch:width!==1440,theme});
  await openCourseToc(page);
  for(const step of selections){
   await openCourseToc(page);
   await page.locator(`.dl-toc-row[data-step="${step.id}"]:not(.dl-toc-sub)`).click();await cameraSettled(page);
   const diagram=step.id<=3?'module':'flow';await page.locator(`.dl-diagram-tab[data-diagram="${diagram}"]`).click();await cameraSettled(page);
   assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(),String(step.id));
   assert.equal(await page.evaluate(()=>window.__dlFrames?.count??0)<=1,true,'无分镜概览不能继承子点的几何镜头');
   const measure=await page.evaluate(nodes=>{
    const s=window.__dlApi.getAppState(),z=s.zoom.value,scene=window.__dlApi.getSceneElements(),i=window.__dlViewInsets;
    const safe={left:28+i.left,right:s.width-i.right-28,top:Math.max(84,i.top),bottom:s.height-Math.max(28,i.bottom)};
    const data=nodes.map(node=>{
     const subjects=scene.filter(e=>!e.isDeleted&&!e.customData?.dlDecor&&!e.customData?.dlModuleChip&&(e.id===node.id||e.containerId===node.id||e.customData?.dlOwner===node.id));
     const inside=e=>(e.points??[[0,0],[e.width,e.height]]).every(([x,y])=>{const sx=(e.x+x+s.scrollX)*z,sy=(e.y+y+s.scrollY)*z;return sx>=safe.left-1&&sx<=safe.right+1&&sy>=safe.top-1&&sy<=safe.bottom+1;});
     const px=subjects.filter(e=>e.type==='text'&&e.containerId===node.id&&!e.customData?.dlCodeName).map(e=>e.fontSize*z);
     return{id:node.id,label:node.label,opacity:scene.find(e=>e.id===node.id)?.opacity,complete:subjects.length>0&&subjects.every(inside),labelPx:px};
    });
    return{safe,zoom:z,visible:data.filter(n=>n.complete&&n.labelPx.length&&n.labelPx.every(px=>px>=12-1e-6)),all:data};
   },fixture.lesson.nodes);
   const at=`${width}x${height} ${theme} overview ${step.id}`;
   const file=`${width}x${height}-${theme}-overview-${step.id}.png`;if(out)await page.screenshot({path:`${out}/${file}`});
   rows.push({width,height,theme,step:step.id,title:step.title,expected:expected[step.id],...measure,screenshot:file});
   if(out)await writeFile(`${out}/report.json`,JSON.stringify(rows,null,2)+'\n');
   assert.ok(expected[step.id].some(id=>measure.visible.some(node=>node.id===id&&node.opacity===100)),`${at}: 章节入口主体应完整可读且高亮`);
   assert.equal(await page.locator('.dl-pr-title').getAttribute('title'),step.title,'概览标题应保持完整');
  }
  await h.closePage(page);
 }
 console.log(`course-overview-entrances: ${rows.length} actual first views; 10 chapters × 3 viewports × 2 themes`);
}
