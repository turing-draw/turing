// Run the actual spec and keyboard navigation with a constructed page, without Chromium.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { stepItemNeighbors } from '../src/lib/learningNav.mjs';
import { deckPanOut } from '../src/lib/deckPan.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/e2e-lesson.json', import.meta.url)));
const { ipad } = JSON.parse(readFileSync(new URL('./fixtures/deck-geometry-cx671.json', import.meta.url)));
const hook = registerHooks({resolve(id, ctx, next) {
  if (id === '../helpers.mjs' && ctx.parentURL?.endsWith('/specs/card-drag.mjs'))
    return {shortCircuit:true, url:'data:text/javascript,export const cameraSettled=()=>{},waitNarration=()=>{},uiSettled=()=>{}'};
  return next(id, ctx);
}});
const { run } = await import('./e2e/specs/card-drag.mjs');
hook.deregister();
const temp = process.env.E2E_OUT ? null : mkdtempSync(join(tmpdir(), 'card-drag-node-'));
if (temp) process.env.E2E_OUT = temp;
after(() => {
  if (temp) { delete process.env.E2E_OUT; rmSync(temp, {recursive:true, force:true}); }
  for (const k of ['document','window','localStorage','MutationObserver']) delete globalThis[k];
});

function pageFor(touch, origin, scenario, visited) {
  const step = touch ? 2 : 3;
  const view = {width:touch ? 1180 : 1440, height:touch ? 820 : 900, top:64, bottom:80};
  const bounds = r => {
    const b = {...r,left:r.x,top:r.y,right:r.x+r.width,bottom:r.y+r.height};
    return {...b,toJSON:()=>b};
  };
  const card = touch ? {x:385,y:126,width:708,height:500} : {x:450,y:200,width:600,height:350};
  const main = touch ? {x:ipad.back.l, y:ipad.back.cy-ipad.back.h/2, width:ipad.back.w, height:ipad.back.h}
    : {x:500,y:330,width:120,height:80};
  let point, shift=0, shiftY=0, drags=0, dragged=false, pointer, down, aim;
  const own = () => ({...main, x:main.x+shift, y:main.y+shiftY});
  const notices = new Set();
  globalThis.MutationObserver = class {
    constructor(fn) { this.notify=fn; }
    observe() { notices.add(this.notify); }
    disconnect() { notices.delete(this.notify); }
  };
  function publish(moved) {
    aim = {point, moved};
    for (const notify of notices) notify([]);
  }
  const el = {get dataset() {return {point,step:String(step),dragged:String(dragged)};}, getBoundingClientRect:()=>bounds(card)};
  const wrap = {clientWidth:view.width,clientHeight:view.height, getBoundingClientRect:()=>bounds({x:0,y:0,...view})};
  const tabs = {getBoundingClientRect:()=>({bottom:view.top-12})};
  globalThis.document = {querySelector:s=>({'.dl-pr-card':el,'.canvas-wrap':wrap,'.dl-diagram-tabs':tabs}[s] ?? null)};
  globalThis.localStorage = {setItem(){}};
  const camera = touch ? ipad.back.camera : {scrollX:0,scrollY:0,zoom:1};
  const z = camera.zoom;
  const api = {getAppState:()=>({scrollX:camera.scrollX+shift/z,scrollY:camera.scrollY+shiftY/z,zoom:{value:z},width:view.width,height:view.height}),
    getSceneElements:()=>[{id:'node',x:main.x/z-camera.scrollX,y:main.y/z-camera.scrollY,width:main.width/z,height:main.height/z}]};
  globalThis.window = {__dlApi:api, __dlDeckFocus:['node'],get __dlDeckOwn(){return own();},get __dlDeckAim(){return aim;}};
  const mouse = {move(x,y){pointer={x,y};},down(){down={...pointer};},up(){
    card.x=Math.max(0,Math.min(view.width-card.width,card.x+pointer.x-down.x));
    card.y=Math.max(view.top,Math.min(view.height-card.height,card.y+pointer.y-down.y));
    dragged=true; drags++;
    if (drags===2 && scenario==='no-room') Object.assign(card,{x:ipad.placed.x,y:ipad.placed.y});
  }};
  return {
    evaluate:(fn,arg)=>fn(arg),async evaluateHandle(fn){const value=fn();return {evaluate:(f,arg)=>f(value,arg),dispose(){}};},
    waitForSelector(){},async waitForFunction(){},reload(){},screenshot(){throw new Error('Node 构造没有浏览器截图');},setViewportSize(){},close(){},
    locator:()=>({focus(){},count:()=>5,isVisible:()=>true,getAttribute:key=>el.dataset[key.slice(5)],
      evaluate:fn=>fn(el),boundingBox:()=>bounds({...card,height:40})}),
    keyboard:{press(key){
      if(key==='ArrowRight' || key==='ArrowLeft') {
        dragged=false;point=stepItemNeighbors(fixture.lesson.steps,step,origin).previous?.pointId ?? null;return;
      }
      const neighbors=stepItemNeighbors(fixture.lesson.steps,step,point);
      point=(key==='ArrowUp'?neighbors.previous:neighbors.next)?.pointId ?? point;
      if(drags===2) visited.push([key,point]);
      shiftY=0;
      shift=scenario==='outside-return' && drags===2 && point===origin ? -480 : 0;
      const r=own(), hit=r.x+r.width>card.x+4 && r.x<card.x+card.width-4
        && r.y+r.height>card.y+4 && r.y<card.y+card.height-4;
      const pan=hit && deckPanOut(card,r,view);
      publish(Boolean(pan));
      if(pan) {shift+=pan.dx; shiftY+=pan.dy; publish(false);}
    }},
    mouse,context:()=>({newCDPSession:async()=>({send(method,{type,touchPoints}){
      if(touchPoints.length) mouse.move(touchPoints[0].x,touchPoints[0].y);
      if(type==='touchStart') mouse.down();
      if(type==='touchEnd') mouse.up();
    },detach(){}})}),
  };
}
const points=fixture.lesson.steps.find(s=>s.id===3).points.map(p=>p.id);
test('cx671 iPad 首败的余量与旧投影反例', () => {
  const {placed,back,highlight} = ipad;
  const card = {x:placed.x,y:placed.y,width:placed.w,height:placed.h};
  const rect = h => ({x:h.l,y:h.cy-h.h/2,width:h.w,height:h.h});
  // tabs were not recorded. At either popup top, all four pan destinations are infeasible.
  for (const top of [20,64]) assert.equal(deckPanOut(card,rect(back),{...ipad.viewport,top,bottom:80}),null);
  const miss = 8-(card.x-16-back.w);
  assert.ok(miss>0 && miss<1);
  const rightShift = 307;
  assert.ok(highlight.l < rightShift+card.width-4 && highlight.l+highlight.w > rightShift+4);
  assert.ok(back.l+back.w <= rightShift+4);
  console.log('IPAD_RECORDED '+JSON.stringify({oldCard:card,missingLeftPx:miss,trialX:rightShift,
    initialLeft:highlight.l,returnRight:back.l+back.w}));
});
const desktopComplete=new Error('constructed desktop complete');
async function execute({origin=points.at(-1), ipadCase, desktopCase='valid', visited=[]}={}) {
  try {
    await run({fixture,openPage:({touch})=>{
      if(touch && !ipadCase) throw desktopComplete;
      return pageFor(touch,touch ? ipad.back.point : origin,touch ? ipadCase : desktopCase,
        Boolean(touch)===Boolean(ipadCase) ? visited : []);
    }});
  } catch(error) {if(error!==desktopComplete) throw error;}
}
for(const origin of [points[0],points[2],points.at(-1)]) test('desktop 往返 '+origin,async()=>{
  const visited=[];await execute({origin,visited});
  assert.equal(visited.length,2);assert.notEqual(visited[0][1],origin);assert.equal(visited[1][1],origin);
  console.log('CARD_KEYS '+JSON.stringify({origin,visited}));
});
test('iPad 精确高亮在合法新位置可以往返',async()=>{
  const visited=[];await execute({ipadCase:'valid',visited});
  assert.deepEqual(visited,[['ArrowDown','point_02_07'],['ArrowUp','point_02_06']]);
});
test('实际放置没有平移余量须在按键前拦住',async()=>{
  const visited=[];
  await assert.rejects(execute({ipadCase:'no-room',visited}),/实际放置.*平移余量/);
  assert.deepEqual(visited,[]);
});
test('拖前相机重叠、真实返回不重叠须拒绝',async()=>{
  await assert.rejects(execute({desktopCase:'outside-return'}),/真实返回主取景.*重叠/);
});
