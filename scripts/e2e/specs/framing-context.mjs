import { navigationFailure, frameFailure } from '../frame-failure.mjs';
import { revealTocPoint, movePointFrame, frameStatus, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';
import { toDiskSession } from '../../sync-content.mjs';

export const name = 'framing-context';
export const tier = 'fast';
export const timeoutMs = 120000;

export async function run(h) {
  const raw=JSON.parse(await readFile('scripts/fixtures/authored-course.json','utf8'));
  const fixture=await sessionResponseWithLayouts(toDiskSession(raw,raw.sessionId));
  fixture.test=true;
  const rows=[], out=process.env.CONTEXT_OUT;
  if(out) await mkdir(out,{recursive:true});
  for(const [width,height] of [[1440,900],[1024,1366],[1024,768],[1366,1024]]) {
    const page=await h.openPage({fixture,viewport:{width,height},touch:width!==1440});
    const where={out,spec:name,viewport:{width,height},theme:'light',step:null,point:null,frame:null,direction:'forward',ids:[]};
    try {
      const manualMode=async diagram=>{
        await page.locator(`.dl-diagram-tab[data-diagram="${diagram}"]`).click(); await cameraSettled(page);
      };
      const pick=async(step,point)=>{
        const diagram=await page.evaluate(()=>window.__dlDiag.current);

        await revealTocPoint(page, point);
        await page.locator(point?`.dl-toc-sub[data-point="${point}"]`:`.dl-toc-row[data-step="${step}"]:not(.dl-toc-sub)`).click();
        await cameraSettled(page);
        assert.equal(await page.evaluate(()=>window.__dlDiag.current),diagram,'选择讲解应保持手选图模式');
      };
      const measure=(ids,whole,missing)=>page.evaluate(({ids,whole,missing})=>{
        const s=window.__dlApi.getAppState(),z=s.zoom.value,i=window.__dlViewInsets;
        const safe={left:28+i.left,right:s.width-i.right-28,top:Math.max(84,i.top),bottom:s.height-Math.max(28,i.bottom)};
        const scene=window.__dlApi.getSceneElements();
        const labels=scene.filter(e=>!e.isDeleted&&e.type==='text'&&e.containerId&&!e.customData?.dlCodeName)
          .map(e=>({id:e.containerId,px:e.fontSize*z,x:(e.x+s.scrollX)*z,y:(e.y+s.scrollY)*z,w:e.width*z,h:e.height*z,opacity:window.__dlApi.getSceneElements().find(owner=>owner.id===e.containerId)?.opacity}));
        const visible=labels.filter(e=>e.x>=safe.left-1&&e.x+e.w<=safe.right+1&&e.y>=safe.top-1&&e.y+e.h<=safe.bottom+1&&e.px>=12-1e-6);
        const data={zoom:z,safe,visible};
        if (!visible.some(e=>ids.includes(e.id)&&(!whole||e.opacity===100)) || (whole&&z<.6) || missing.some(id=>!visible.some(e=>e.id===id))) {
          try { data.elements=scene.filter(e=>ids.includes(e.id)||ids.includes(e.containerId)||ids.includes(e.customData?.dlOwner)); }
          catch { data.elements=[]; data.captureError='target geometry unavailable'; }
          data.camera={scrollX:s.scrollX,scrollY:s.scrollY,zoom:z};
          data.otherVisible=visible.filter(e=>!ids.includes(e.id)).map(e=>({id:e.id,excluded:['other-id']}));
        }
        return data;
      },{ids,whole,missing});
      const capture=async(label,ids,whole=false,missing=[])=>{
        const data=await measure(ids,whole,missing);rows.push({width,height,label,...data});
        if(out) await page.screenshot({path:`${out}/${width}x${height}-${label}.png`});
        return data;
      };
      const fail=(error,data,step,point,frame,ids,extra={})=>frameFailure(error,out,name,()=>({
        ...data,viewport:{width,height},theme:'light',step,point,frame,direction:'forward',ids,...extra,
      }));
      // First verify the real whole-step failures: a readable unrelated node
      // does not count. The start of the current narration must be on screen.
      // Step 4 starts with the work desk and its tools.
      // The constructor belongs to the deeper startup point, not this first scene.
      for(const [step,anchor] of [[4,'station_027'],[6,'station_045']]) {
        Object.assign(where,{step,point:null,frame:1,ids:[anchor]});
        await manualMode('flow');
        await pick(step,null);
        const data=await capture(`step-${step}`,[anchor],true);
        try {
          assert.ok(data.zoom>=.6,`${width}x${height}: 整步缩放仍至少60%`);
          assert.ok(data.visible.some(e=>e.id===anchor&&e.opacity===100),`${width}x${height}: 第${step}步入口 ${anchor} 应完整可读，不能落在焦点之间的空白`);
        } catch (error) { throw fail(error,data,step,null,1,[anchor]); }
      }
      for(const [step,id,diagram] of [[1,'point_01_02','module'],[4,'point_04_01','flow']]) {
        Object.assign(where,{step,point:id,frame:1,ids:[],direction:'forward'});
        await manualMode(diagram);
        await pick(step,id);
        const point=fixture.lesson.steps.find(s=>s.id===step).points.find(p=>p.id===id);
        const groups=new Map(fixture.lesson.groups.map(g=>[g.id,g]));
        const expected=new Set();
        const visit=id=>{if(expected.has(id))return;expected.add(id);for(const child of groups.get(id)?.children??[])visit(child);};
        point.focus.forEach(visit);
        const ids=[...expected], nodes=fixture.lesson.nodes.filter(n=>expected.has(n.id)&&!['legend','scope'].includes(n.role));
        where.ids=ids;
        const seen=new Set();
        let last;
        const total=+((await frameStatus(page))).match(/取景 1\/(\d+)/)[1];
        for(let i=0;i<total;i++) {
          where.frame=i+1;
          const missing=i===total-1 ? nodes.filter(n=>!seen.has(n.id)).map(n=>n.id) : [];
          const data=await capture(`${id}-frame-${i+1}`,ids,false,missing);
          last=data;
          try {
            assert.ok(data.visible.some(e=>expected.has(e.id)),`${id}/${i+1}: 应有本子点的可读节点`);
          } catch (error) { throw fail(error,data,step,id,i+1,ids); }
          data.visible.forEach(e=>seen.add(e.id));
          if(i<total-1){await movePointFrame(page, 1);await cameraSettled(page);}
        }
        try {
          assert.ok(nodes.every(n=>seen.has(n.id)),`${id}: 每个点名或组内节点都应能逐段读到：${nodes.filter(n=>!seen.has(n.id)).map(n=>n.id)}`);
        } catch (error) { throw fail(error,last,step,id,total,ids,{seen:[...seen]}); }
        Object.assign(where,{frame:1,direction:'reselect'});
        await pick(step,id);
        assert.match((await frameStatus(page)),/^取景 1\//,'重选回到第一段');
      }
    } catch (error) { throw await navigationFailure(error,page,where); }
    await h.closePage(page);
  }
  if(out) await writeFile(`${out}/measurements.json`,JSON.stringify(rows,null,2)+'\n');
}
