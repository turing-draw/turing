import { openCourseToc, waitNarration, pickToc, revealTocPoint, movePointFrame, frameStatus, cameraSettled, uiSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';
import { toDiskSession } from '../../sync-content.mjs';
import { templateFrames } from '../../fixtures/semantic-frames.mjs';
export const name='learning-position';
export const tier='fast';
export const timeoutMs=180000;
export async function run(h){
 const raw=JSON.parse(await readFile('scripts/fixtures/authored-course.json','utf8'));
 const fixture=await sessionResponseWithLayouts(toDiskSession(raw,raw.sessionId));fixture.test=true;
 fixture.lesson.steps.find(s=>s.id===7).points.find(p=>p.id==='point_07_03').frames=structuredClone(templateFrames);
 const out=process.env.NAV_OUT,rows=[];if(out)await mkdir(out,{recursive:true});
 for(const[width,height,theme]of[[1440,900,'light'],[1024,768,'dark'],[820,1180,'light']]){
  const page=await h.openPage({fixture,viewport:{width,height},touch:width!==1440,theme});
  await openCourseToc(page);
  const pick=async(step,point)=>{await revealTocPoint(page,point);await page.locator(point?`.dl-toc-sub[data-step="${step}"][data-point="${point}"]`:`.dl-toc-row[data-step="${step}"]:not(.dl-toc-sub)`).click();await cameraSettled(page);};
  const mode=()=>page.evaluate(()=>window.__dlDiag.current);
  const tag=()=>page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '')).then(s=>s.trim());
  const switchTo=async id=>{await page.locator(`.dl-diagram-tab[data-diagram="${id}"]`).click();await cameraSettled(page);};
  const camera=()=>page.evaluate(()=>{const s=window.__dlApi.getAppState();return{scrollX:s.scrollX,scrollY:s.scrollY,zoom:s.zoom.value};});
  const count=()=>page.locator('.dl-pr-count').innerText().then(s=>s.trim());
  await pick(3);assert.equal(await mode(),'module');
  // 2026-11-10 批次 1：讲解跟着图走，第 4–6 步的图示在链路图，大步前进自动切过去。
  for(let step=4;step<=6;step++){
   await pick(step);
   assert.equal(await tag(),String(step));assert.equal(await mode(),'flow','大步前进自动切到该步的图');
  }
  await switchTo('flow');assert.equal(await tag(),'6','同图点击保留大步概览');
  await pick(5);await cameraSettled(page);assert.equal(await tag(),'5');
  await pick(6);await cameraSettled(page);assert.equal(await tag(),'6');
  await pick(7,'point_07_03');
  await movePointFrame(page, 1);await cameraSettled(page);
  const atSecond=await camera();
  // Preserve reading position independently of the canvas and narration visibility.
  await waitNarration(page);
  const scroll=page.locator('.dl-pr-body');
  // 连续滑动：在当前子点（7.3）的段落里往下读一点，不越过段落边界（否则滚动跟随会合理地换子点）。
  await scroll.evaluate(el=>{const sec=el.querySelector('.dl-pr-sec.on'),top=sec?sec.getBoundingClientRect().top-el.getBoundingClientRect().top+el.scrollTop:0;
    el.scrollTop=Math.min(top+Math.min(80,Math.max(0,(sec?.offsetHeight??80)-70)),el.scrollHeight-el.clientHeight);el.dispatchEvent(new Event('scroll'));});
  await uiSettled(page);
  // 阅读位置按「子点 + 段内偏移」：量当前子点段落里的偏移（卡片宽度变了，前面段落重排也不影响）。
  const offsetIn=()=>scroll.evaluate(el=>{const sec=el.querySelector('.dl-pr-sec.on');return Math.round(el.scrollTop-(sec?sec.getBoundingClientRect().top-el.getBoundingClientRect().top+el.scrollTop:0));});
  const scrollTop=await offsetIn();
  await switchTo('flow');assert.equal(await tag(),'7.3');assert.deepEqual(await camera(),atSecond,'同图重复点击无副作用');
  assert.equal(await offsetIn(),scrollTop,'同图点击不重置阅读位置');
  // 手动切图（2026-11-10）：回到那张图上次看过的步和子点，标题、计数和取景一起换；不再一律跳第一步。
  for(let repeat=0;repeat<2;repeat++){
   await switchTo('module');assert.equal(await tag(),'3','模块图回到上次看的第 3 步');assert.equal(await count(),'第 3 步');assert.equal(await mode(),'module');
   await switchTo('flow');assert.equal(await tag(),'7.3','链路图回到上次看的 7.3');assert.equal(await count(),`第 7 步 · 子点 3/${fixture.lesson.steps.find(s=>s.id===7).points.filter(p=>p.role!=='overview').length}`);assert.equal(await mode(),'flow');
   assert.equal(await frameStatus(page),'取景 2/3','切回来保留子点取景');
   const zoom=(await camera()).zoom;assert.ok(zoom>=0.3,`切图后镜头可读（${zoom}）`);
  }
  await pick(7,'point_07_03');assert.equal((await frameStatus(page)),'取景 1/3');
  await movePointFrame(page, 1);await cameraSettled(page);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.dl-pr-card').count(),0);
  await pick(7,'point_07_03');
  {const now=await offsetIn();assert.ok(Math.abs(now-scrollTop)<=1,`关闭后重开保留阅读位置（实际偏移 ${now}，期望 ${scrollTop}）`);}
  await pickToc(page,7);await cameraSettled(page);
  assert.equal(await tag(),'7','子点返回本步概览是独立状态');assert.equal(await frameStatus(page),null,'概览不用子点镜头');
  await switchTo('module');assert.equal(await tag(),'3');await switchTo('flow');assert.equal(await tag(),'7','回到链路图上次看的整步概览');
  await pick(7,'point_07_03');assert.equal((await frameStatus(page)),'取景 1/3','从概览主动重选子点从第一景开始');
  await movePointFrame(page, 1);await cameraSettled(page);
  await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowDown');await cameraSettled(page);assert.equal(await tag(),'7.4');
  await page.keyboard.press('Alt+ArrowLeft');await cameraSettled(page);assert.equal(await tag(),'7.3');assert.equal((await frameStatus(page)),'取景 2/3','历史返回保留子点和镜头');
  if(out)await page.screenshot({path:`${out}/${width}x${height}-${theme}-restored.png`});
  rows.push({width,height,theme,tag:await tag(),frame:(await frameStatus(page))});
  // 每图位置按课程存进 localStorage：刷新后手动切图仍回到各图上次的位置。
  if(width===1440){
   const stored=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('draw-learn-diagram-pos:')).map(k=>JSON.parse(localStorage.getItem(k))));
   assert.equal(stored.length,1,'每门课一份位置记忆');assert.deepEqual(stored[0].module,{step:3,point:null});
   await page.reload();await page.waitForFunction(()=>window.__dlDiag?.current);await cameraSettled(page);
   await openCourseToc(page);
   await pick(5);assert.equal(await mode(),'flow');
   await switchTo('module');assert.equal(await tag(),'3','刷新后切到模块图仍回到第 3 步');
   await switchTo('flow');assert.equal(await tag(),'5');
  }
  await h.closePage(page);
 }
 // review #407：两张图各自读到不同位置，往返后要回到原位置（阅读位置按「步:子点:图」记忆）。
 {
  const long=structuredClone(fixture), filler=Array.from({length:14},(_,i)=>`第 ${i+1} 段：用于阅读位置回归的补充说明，保证正文在卡片内需要滚动。`).join('\n\n');
  const s3=long.lesson.steps.find(s=>s.id===3), s5=long.lesson.steps.find(s=>s.id===5);
  s3.narration=`${s3.narration}\n\n${filler}`; s5.narration=`${s5.narration}\n\n${filler}`;
  const page=await h.openPage({fixture:long,viewport:{width:1440,height:900}});
  await openCourseToc(page);
  const pick=async step=>{await page.locator(`.dl-toc-row[data-step="${step}"]:not(.dl-toc-sub)`).click();await cameraSettled(page);};
  const switchTo=async id=>{await page.locator(`.dl-diagram-tab[data-diagram="${id}"]`).click();await cameraSettled(page);};
  const body=()=>page.locator('.dl-pr-body');
  await pick(3);await waitNarration(page);
  const moduleTop=await body().evaluate(el=>{el.scrollTop=Math.min(120,el.scrollHeight-el.clientHeight);return el.scrollTop;});
  assert.ok(moduleTop>0,'模块图正文可滚动');
  await openCourseToc(page);await pick(5);await waitNarration(page);
  await body().evaluate(el=>{el.scrollTop=Math.min(40,el.scrollHeight-el.clientHeight);});
  await switchTo('module');await waitNarration(page);
  assert.equal(await body().evaluate(el=>el.scrollTop),moduleTop,'跨图往返后回到原阅读位置');
  await h.closePage(page);
 }
 if(out)await writeFile(`${out}/report.json`,JSON.stringify(rows,null,2)+'\n');
}
