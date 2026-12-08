import { openCourseToc } from './e2e/helpers.mjs';
// Read-only local production-build observation. Records failures without treating them as passes.
// Run: node scripts/course-visual-check.mjs [output-directory]
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {existsSync} from 'node:fs';
import {startPreview} from './lib/preview.mjs';
import {cameraSettled} from './e2e/helpers.mjs';
import {sessionResponseWithLayouts} from '../server/session-response.mjs';
import {toDiskSession} from './sync-content.mjs';
const raw=JSON.parse(await readFile('scripts/fixtures/authored-course.json','utf8'));
const fixture=await sessionResponseWithLayouts(toDiskSession(raw,raw.sessionId));fixture.test=true;
const out=resolve(process.argv[2]||'/tmp/turing-course-visual');await mkdir(out,{recursive:true});
const preview=await startPreview('dist');
const chrome=process.env.COURSE_CHROME || (existsSync(chromium.executablePath()) ? undefined : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const browser=await chromium.launch({headless:true,...(chrome?{executablePath:chrome}:{})});
const errors=[];
const h={
 errors,
 async openPage({fixture,viewport,theme}) {
  const context=await browser.newContext({ locale: 'zh-CN',viewport,colorScheme:theme});const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname;return route.fulfill({json:path==='/api/session/current'?fixture:path==='/api/rev'?{ok:true,sessionId:fixture.sessionId,updatedAt:fixture.updatedAt}:path==='/api/sessions'?[]:{ok:true,mode:'cloud'}});});
  await page.goto(preview.base);await page.waitForFunction(()=>window.__dlApi?.getSceneElements().length>0);await page.evaluate(()=>document.fonts.ready);return page;
 },
 async closePage(page){await page.context().close();}
};
const rows=[];
const cases=[
 {step:3,diagram:'module',ids:['station_001','station_002','station_004','station_008','station_013','station_016'],off:['station_022','station_023','station_024']},
 {step:9,diagram:'flow',ids:['station_061','station_054','station_067'],off:['station_066','station_069']},
 {step:14,diagram:'flow',ids:['station_091','station_096','station_097','station_098','station_100'],off:['station_112','station_119']},
 {step:16,diagram:'flow',ids:['station_108','station_112','station_117','station_119','station_120'],off:[]},
 {step:17,diagram:'flow',ids:['station_072','station_102','station_121','station_122','station_123'],off:['station_124']},
 {step:9,point:'point_09_05',diagram:'flow',ids:['station_032','station_059','station_033','station_067'],off:[]},
 {step:14,point:'point_14_03',diagram:'flow',ids:['station_099','station_098','station_100'],off:['station_112','station_119']},
];
try {
 for(const [width,height,theme] of [[1440,900,'light'],[1024,768,'dark'],[820,1180,'light']]) {
  const page=await h.openPage({fixture,viewport:{width,height},theme});
  for(const c of cases){
   await page.locator(`.dl-diagram-tab[data-diagram="${c.diagram}"]`).click();await cameraSettled(page);
   await openCourseToc(page);
   const selector=c.point?`.dl-toc-sub[data-point="${c.point}"]`:`.dl-toc-row[data-step="${c.step}"]:not(.dl-toc-sub)`;
   await page.locator(selector).scrollIntoViewIfNeeded();await page.locator(selector).click();await cameraSettled(page);
   const tag=await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''));
   const measured=await page.evaluate(({ids,off})=>{
    const api=window.__dlApi,s=api.getAppState(),z=s.zoom.value,scene=api.getSceneElements();
    const i=window.__dlViewInsets;
    const safe={left:28+i.left,right:s.width-i.right-28,top:Math.max(84,i.top),bottom:s.height-Math.max(28,i.bottom)};
    const measure=id=>{
     const el=scene.find(x=>x.id===id&&!x.isDeleted);const labels=scene.filter(x=>x.type==='text'&&x.containerId===id&&!x.customData?.dlCodeName);
     const box=el?{left:(el.x+s.scrollX)*z,top:(el.y+s.scrollY)*z,right:(el.x+el.width+s.scrollX)*z,bottom:(el.y+el.height+s.scrollY)*z}:null;
     return {id,opacity:el?.opacity,strokeWidth:el?.strokeWidth,labelPx:labels.map(x=>x.fontSize*z),box,visible:!!box&&box.left>=safe.left&&box.top>=safe.top&&box.right<=safe.right&&box.bottom<=safe.bottom};
    };
    return {diagram:window.__dlDiag.current,zoom:z,safe,targets:ids.map(measure),excluded:off.map(measure),frameCaption:document.querySelector('.dl-point-frame-caption')?.textContent||null};
   },c);
   const screenshot=`${width}x${height}-${theme}-${c.point||c.step+'-overview'}.png`;await page.screenshot({path:resolve(out,screenshot)});
   rows.push({...c,width,height,theme,tag,...measured,screenshot,
    allTargetsHighlighted:measured.targets.every(t=>t.opacity===100),
    excludedDimmed:measured.excluded.every(t=>t.opacity<100),
    allTargetsReadableInFirstView:measured.targets.every(t=>t.visible&&t.labelPx.length&&t.labelPx.every(px=>px>=12))});
   console.log(`${width}x${height} ${c.point||c.step}: diagram=${measured.diagram} highlighted=${rows.at(-1).allTargetsHighlighted} readable-first-view=${rows.at(-1).allTargetsReadableInFirstView}`);
   await writeFile(resolve(out,'measurements.json'),JSON.stringify(rows,null,2)+'\n');
  }
  await h.closePage(page);
 }
 if(h.errors.length)throw Error(h.errors.join('\n'));
} finally {await browser.close(); preview.stop();}
console.log(`Observed ${rows.length} states; screenshots and measurements: ${out}. First-view coverage is observation only; full multi-frame acceptance requires navigation integration; no model execution.`);
