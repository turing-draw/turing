// Controlled geometry inputs exercise the real spec assertions without launching a browser.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { templateFrames } from './fixtures/semantic-frames.mjs';
import { proveLocalFrame } from './e2e/local-motion-proof.mjs';

const input = JSON.parse(await readFile(new URL('./fixtures/authored-course.json', import.meta.url)));
const steps = input.lesson.steps;
const milestones = ['station_037', 'station_067', 'station_091', 'station_108', 'station_119'];
// Navigation and fixture loading are already complete in these constructed pages.
const helpers = `export const openCourseToc=()=>{}, cameraSettled=()=>{}, waitNarration=()=>{}, revealTocPoint=()=>{},
  frameStatus=p=>p.status(), movePointFrame=(p,d)=>p.move(d), pointFrameAtBoundary=()=>true;`;
const hook = registerHooks({ resolve(id, context, next) {
  if (context.parentURL?.includes('/scripts/e2e/')) {
    const source = id.endsWith('/helpers.mjs') ? helpers :
      id.endsWith('/session-response.mjs') ? 'export const sessionResponseWithLayouts=x=>x;' :
      id.endsWith('/sync-content.mjs') ? 'export const toDiskSession=x=>x;' : null;
    if (source) return { shortCircuit:true, url:'data:text/javascript,' + encodeURIComponent(source) };
  }
  return next(id, context);
} });
const { runAuthoredCourse } = await import('./e2e/authored-course.mjs');
const { run: context } = await import('./e2e/specs/framing-context.mjs');
const { run: summary } = await import('./e2e/specs/framing-summary.mjs');
const { run: route } = await import('./e2e/specs/route-continuation.mjs');
hook.deregister();

function testPage(kind, viewport) {
  let index = 0, reverse = false;
  const authored = steps.find(s => s.frames)?.frames;
  const frames = kind === 'authored' ? authored : templateFrames;
  const total = kind === 'summary' ? 4 : frames.length;
  function scene() {
    const ids = kind === 'summary' ? milestones : kind === 'context' ? ['station_027'] : frames[index].focus;
    return ids.flatMap(id => {
      const outside = kind === 'context' || (kind === 'summary' && id !== milestones[index]);
      const box = { x:outside ? 4000 : 240, y:240, width:100, height:50, opacity:100 };
      return [{ ...box, id, type:'rectangle' }, { ...box, id:id+'-text', type:'text', containerId:id, fontSize:20 }];
    });
  }
  const api = {
    getAppState:() => ({ ...viewport, offsetLeft:0, offsetTop:0, scrollX:reverse ? 75 : 0, scrollY:0,
      zoom:{ value:['authored','local'].includes(kind) ? .44 : .72 } }),
    getSceneElements:scene,
  };
  const insets = { left:0, right:220, top:0, bottom:28 };
  const caption = () => kind === 'summary' ? input.lesson.nodes.find(n=>n.id===milestones[index]).label.split(/\\n|\n/)[0] : frames[index].title;
  globalThis.window = { __dlApi:api, __dlViewInsets:insets, __dlFrameInsets:insets, __dlDiag:{current:'flow'}, __dlMotion:{active:()=>0},
    get __dlFrames() { return { index, count:total, label:caption() }; } };
  globalThis.document = { querySelector:s => s.includes('tag') ? { textContent:kind === 'summary' ? '17.4' : '7.3' } :
    { scrollHeight:20, clientHeight:20, dataset:{} } };
  return {
    evaluate:(fn,arg)=>fn(arg), status:()=>`取景 ${index+1}/${total}`,
    move:d=>{ index+=d; reverse=d<0; }, screenshot:()=>{},
    locator:()=>({ click:()=>{}, count:()=>0, innerText:()=>frames[index].text }),
  };
}
const root = await mkdtemp(join(process.env.TEST_P0_EVIDENCE_OUT || tmpdir(), 'frame-proof-'));
const failures = [];
try {
  for (const [name,kind,expected,env,run] of [
    ['authored-course','authored',/节点文字至少12 CSS px/,'AUTHORED_OUT',h=>runAuthoredCourse(h,820)],
    ['framing-context','context',/入口 station_027 应完整可读/,'CONTEXT_OUT',context],
    ['framing-summary','summary',/五里程碑必须全部完整可读/,'SUMMARY_OUT',summary],
    ['route-continuation','route',/反向导航恢复同一语义镜头/,'ROUTE_OUT',route],
    ['local-motion-proof','local',/节点文字至少 12 CSS px/,'E2E_OUT',async h => {
      const point=steps.find(s=>s.id===7).points.find(p=>p.id==='point_07_03');
      await proveLocalFrame(await h.openPage({viewport:{width:1440,height:900}}), input.lesson, {...point, frames:templateFrames});
    }],
  ]) {
    const dir = join(root,name); await mkdir(dir); process.env[env] = dir;
    try {
      const h = { openPage:({viewport})=>testPage(kind,viewport), closePage:()=>{} };
      await assert.rejects(() => run(h), error => {
        assert.equal(error.code,'ERR_ASSERTION'); assert.match(error.message,expected);
        console.log(name+' 原断言 '+error.message.split('\n')[0]); return true;
      });
      const files=(await readdir(dir)).filter(f=>f.endsWith('-first-failure.json'));
      assert.equal(files.length,1,'须保留同次断言现场');
      const d=JSON.parse(await readFile(join(dir,files[0])));
      assert.equal(d.spec,name); assert.match(d.message,expected);
      assert.ok(d.viewport.width && d.safe.right && d.zoom && d.frame != null && d.step != null);
      assert.ok(d.candidates.some(c=>c.bounds && c.fontSize===20 && c.px===20*d.zoom));
      if (kind === 'local' || kind === 'authored') assert.ok(d.candidates.some(c=>c.excluded.includes('font<12')));
      if (kind === 'context' || kind === 'summary') assert.ok(d.candidates.some(c=>c.excluded.includes('outside-safe')));
      if (kind === 'route') { assert.equal(d.direction,'reverse'); assert.equal(d.delta.scrollX,75); }
    } catch(error) { failures.push(name+': '+error.message); }
    finally { delete process.env[env]; }
  }
  assert.deepEqual(failures,[]);
  console.log('PASS five first-failure records with original assertion signatures');
} finally {
  delete globalThis.window; delete globalThis.document;
  if (!process.env.TEST_P0_EVIDENCE_OUT) await rm(root,{recursive:true,force:true});
}
