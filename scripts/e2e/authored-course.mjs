import { navigationFailure, frameFailure } from './frame-failure.mjs';
import { openCourseToc, waitNarration, movePointFrame, revealTocPoint, cameraSettled, frameStatus } from './helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../server/session-response.mjs';
import { toDiskSession } from '../sync-content.mjs';
import { stepDiagram } from '../../src/lib/lesson.mjs';

// 自写合成图解 23 景的逐景检查。原来一个 spec 串跑 3 视口×2 主题（约 220 秒）；现在按视口拆成 3 个 spec
// （authored-course-1440/1024/820，各跑亮暗两主题），可分到不同 worker / CI 分片并行，覆盖不变。
export const AUTHORED_VIEWPORTS={1440:[1440,900],1024:[1024,768],820:[820,1180]};
// Independent semantic checks: the figure/text must support these specific facts.
const facts={
 "frame-01": [
  "订单卡",
  "登记台",
  "收单册"
 ],
 "frame-02": [
  "收单册",
  "派单员",
  "工单袋"
 ],
 "frame-03": [
  "工单袋",
  "待办架",
  "编号牌"
 ],
 "frame-04": [
  "工具箱",
  "工作桌",
  "工具清单"
 ],
 "frame-05": [
  "空白纸",
  "折叠台",
  "开工标记"
 ],
 "frame-06": [
  "选色单",
  "备料盒",
  "彩纸包"
 ],
 "frame-07": [
  "彩纸包",
  "样板台",
  "折线稿"
 ],
 "frame-08": [
  "折线稿",
  "装袋台",
  "完整工单"
 ],
 "frame-09": [
  "份数单",
  "编号台",
  "编号带"
 ],
 "frame-10": [
  "选色单",
  "色卡板",
  "确认色卡"
 ],
 "frame-11": [
  "编号带",
  "核对台",
  "配套袋"
 ],
 "frame-12": [
  "配套袋",
  "样本柜",
  "纸样标签"
 ],
 "frame-13": [
  "空白样纸",
  "补样台",
  "新纸样"
 ],
 "frame-14": [
  "旧纸样",
  "复核台",
  "复用标记"
 ],
 "frame-15": [
  "完整工单",
  "封装台",
  "封口袋"
 ],
 "frame-16": [
  "封口袋",
  "传送篮",
  "交接签"
 ],
 "frame-17": [
  "封口袋",
  "拆袋台",
  "展开卡"
 ],
 "frame-18": [
  "展开卡",
  "收件架",
  "待取卡"
 ],
 "frame-19": [
  "待取卡",
  "排班台",
  "顺序表"
 ],
 "frame-20": [
  "成品纸卡",
  "验收台",
  "验收单"
 ],
 "frame-21": [
  "纸样标签",
  "登记簿",
  "核对记录"
 ],
 "frame-22": [
  "折好纸卡",
  "成品架",
  "成品格"
 ],
 "frame-23": [
  "剩余彩纸",
  "材料柜",
  "库存签"
 ]
};
export async function runAuthoredCourse(h,key){
 const viewport=AUTHORED_VIEWPORTS[key];if(!viewport)throw new Error(`未知视口：${key}`);
 const raw=JSON.parse(await readFile('scripts/fixtures/authored-course.json','utf8'));
 const fixture=await sessionResponseWithLayouts(toDiskSession(raw,raw.sessionId));fixture.test=true;
 assert.equal(fixture.lessonError,null);assert.deepEqual(fixture.linkErrors,[]);
 const firstStep=d=>fixture.lesson.steps.find(step=>stepDiagram(fixture.lesson,step)===d).id;
 const selections=fixture.lesson.steps.flatMap(step=>[{step,point:null,frames:step.frames},...(step.points??[]).map(point=>({step,point,frames:point.frames}))]).filter(s=>s.frames);
 assert.equal(selections.reduce((n,s)=>n+s.frames.length,0),23,'合成图解应有20个概览分镜与7.3三景');
 const out=process.env.AUTHORED_OUT,rows=[];if(out)await mkdir(out,{recursive:true});
 for(const[width,height,theme]of['light','dark'].map(theme=>[...viewport,theme])){
  const page=await h.openPage({fixture,viewport:{width,height},touch:width!==1440,theme});
  const where={out,spec:'authored-course',viewport:{width,height},theme,step:null,point:null,frame:null,direction:'forward',ids:[]};
  try {
    await openCourseToc(page);
    const seen={};
    for(const{step,point,frames}of selections){

     Object.assign(where,{step:step.id,point:point?.id??null,frame:1,direction:'forward',ids:point?.focus??step.focus??[]});
     await revealTocPoint(page, point?.id);
     await page.locator(point?`.dl-toc-sub[data-step="${step.id}"][data-point="${point.id}"]`:`.dl-toc-row[data-step="${step.id}"]:not(.dl-toc-sub)`).click();await cameraSettled(page);
     const diagram=step.id===3?'module':'flow';await page.locator(`.dl-diagram-tab[data-diagram="${diagram}"]`).click();await cameraSettled(page);
     for(let index=0;index<frames.length;index++){
      const frame=frames[index],at=`${width}x${height} ${theme} ${step.id}/${point?.id??'overview'}/${frame.id}`;
      Object.assign(where,{frame:frame.id,ids:frame.focus});
      assert.equal(await frameStatus(page),`取景 ${index+1}/${frames.length}`,at);
      assert.equal(await page.evaluate(()=>window.__dlFrames.label),frame.title,at);
      await waitNarration(page);
      const text=await page.locator('.dl-point-frame-text').innerText();assert.equal(text,frame.text,at);
      for(const fact of facts[frame.id])assert.ok(text.includes(fact),`${at}: 必须说明 ${fact}`);
      const measure=await page.evaluate(({anchor,focus})=>{
       const s=window.__dlApi.getAppState(),z=s.zoom.value,scene=window.__dlApi.getSceneElements(),i=window.__dlViewInsets;
       const safe={left:28+i.left,right:s.width-i.right-28,top:Math.max(84,i.top),bottom:s.height-Math.max(28,i.bottom)};
       const subjects=scene.filter(e=>!e.isDeleted&&!e.customData?.dlDecor&&!e.customData?.dlModuleChip&&(e.id===anchor||e.containerId===anchor||e.customData?.dlOwner===anchor));
       const inside=e=>(e.points??[[0,0],[e.width,e.height]]).every(([x,y])=>{const sx=(e.x+x+s.scrollX)*z,sy=(e.y+y+s.scrollY)*z;return sx>=safe.left-1&&sx<=safe.right+1&&sy>=safe.top-1&&sy<=safe.bottom+1;});
       const px=subjects.filter(e=>e.type==='text'&&e.containerId===anchor&&!e.customData?.dlCodeName).map(e=>e.fontSize*z);
       const explanation=document.querySelector('.dl-point-frame-text');
       const result={safe,zoom:z,anchor,complete:subjects.length>0&&subjects.every(inside),labelPx:px,focus:focus.map(id=>({id,opacity:scene.find(e=>e.id===id)?.opacity})),textFits:explanation.scrollHeight<=explanation.clientHeight+1,camera:{scrollX:s.scrollX,scrollY:s.scrollY,zoom:z}};
       if (!result.complete || !px.length || px.some(value=>value<12-1e-6) || result.focus.some(e=>e.opacity!==100) || !result.textFits) {
        try { result.elements=scene.filter(e=>focus.includes(e.id)||focus.includes(e.containerId)||focus.includes(e.customData?.dlOwner)||subjects.includes(e)); }
        catch { result.elements=[]; result.captureError='target geometry unavailable'; }
       }
       return result;
      },frame);
      try {
       assert.ok(measure.complete,`${at}: 主体全部进入安全区`);
       assert.ok(measure.labelPx.length&&measure.labelPx.every(px=>px>=12-1e-6),`${at}: 节点文字至少12 CSS px`);
       assert.ok(measure.focus.every(e=>e.opacity===100),`${at}: 必需对象高亮`);
       assert.ok(measure.textFits,`${at}: 本景必要输入/动作/产物说明可同时读到`);
      } catch (error) {
       throw frameFailure(error,out,'authored-course',()=>({...measure, viewport:{width,height},theme,step:step.id,point:point?.id??null,
        frame:frame.id,index,direction:'forward',ids:[...new Set([frame.anchor,...frame.focus])]}));
      }
      const file=`${width}x${height}-${theme}-${step.id}-${point?.id??'overview'}-${index+1}.png`;
      if(out)await page.screenshot({path:`${out}/${file}`});
      rows.push({width,height,theme,step:step.id,point:point?.id??null,frame:frame.id,index,title:frame.title,text,...measure,screenshot:file});
      if(index<frames.length-1){await movePointFrame(page, 1);await cameraSettled(page);assert.equal(await page.evaluate(()=>window.__dlMotion.active()),0);}
     }
     // 2026-11-10：手动切图回到那张图上次看过的步和子点；第一次去才是第一步。
     const here=(await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim();
     where.direction='switch-diagram';
     const other=diagram==='flow'?'module':'flow';await page.locator(`.dl-diagram-tab[data-diagram="${other}"]`).click();await cameraSettled(page);
     const expected=seen[other]??String(firstStep(other));seen[other]=expected;
     assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(),expected,'手动切图回到该图上次的位置，首次为第一步');
     where.direction='return-diagram';
     await page.locator(`.dl-diagram-tab[data-diagram="${diagram}"]`).click();await cameraSettled(page);
     assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(),here,'切回来回到刚才看的位置');
     seen[diagram]=here;
    }
  } catch (error) { throw await navigationFailure(error,page,where); }
  await h.closePage(page);
 }
 if(out)await writeFile(`${out}/report-${key}.json`,JSON.stringify(rows,null,2)+'\n');
 console.log(`authored-course-${key}: ${rows.length} actual authored frames, 23 concepts, ${viewport.join('x')} × 2 themes`);
}
