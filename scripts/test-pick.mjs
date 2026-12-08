import assert from 'node:assert/strict';
import { findRefs, summarize, hitTest, hitModuleChip, isCanvasTap, dispatchCanvasClick, toScenePoint } from '../src/lib/canvasPick.ts';
const L = { title:'t', nodes:[{id:'a',step:1},{id:'b',step:2},{id:'c',step:3}], edges:[{id:'e',from:'a',to:'b',step:2}], groups:[{id:'g',children:['a'],step:1}],
  steps:[{id:1,title:'S1',narration:'n1',focus:['a']},{id:2,title:'S2',narration:'n2',focus:['a','b'],points:[{id:'p1',title:'P1',text:'x',focus:['b']},{id:'p2',title:'P2',text:'y',focus:['a']}]},{id:3,title:'S3',narration:'n3',focus:[]}] };
let r = findRefs(L,'a'); assert.deepEqual(r.map(x=>[x.kind,x.stepId,x.pointIndex]), [['point',2,2],['step',1,null],['step',2,null]]);
r = findRefs(L,'c'); assert.deepEqual(r.map(x=>[x.kind,x.stepId]), [['intro',3]]);
r = findRefs(L,'e'); assert.deepEqual(r.map(x=>[x.kind,x.stepId]), [['intro',2]]);
assert.equal(findRefs(L,'zz').length, 0);
const [s, cut] = summarize('甲'.repeat(300)); assert.ok(cut && Array.from(s).length <= 163);
assert.deepEqual(summarize('短'), ['短', false]);
const els = [
  {id:'g',type:'rectangle',x:0,y:0,width:400,height:300,customData:{dlGroup:true}},
  {id:'g_t',type:'text',x:10,y:5,width:80,height:20,customData:{dlOwner:'g'}},
  {id:'a',type:'rectangle',x:100,y:100,width:100,height:50},
  {id:'a_t',type:'text',x:110,y:110,width:80,height:20,containerId:'a'},
  {id:'e',type:'arrow',x:200,y:125,width:200,height:0,points:[[0,0],[200,0]]},
  {id:'__hl-a',type:'rectangle',x:86,y:86,width:128,height:78,customData:{dlHighlight:true}},
];
const ids = new Set(['g','a','e']);
assert.equal(hitTest(els,150,125,1,ids),'a');      // 文字→容器
assert.equal(hitTest(els,120,105,1,ids),'a');
assert.equal(hitTest(els,300,127,1,ids),'e');      // 边
assert.equal(hitTest(els,50,250,1,ids),null);      // 组内空白
assert.equal(hitTest(els,2,150,1,ids),'g');        // 组边框
assert.equal(hitTest(els,40,15,1,ids),'g');        // 组标题
assert.equal(hitTest(els,40,15,1,new Set(['a'])),null);
console.log('通过：反查优先级（子要点>步骤>引入步）、摘要截断、命中（文字→容器、边、组只认边框/标题、跳过高亮环）');

const chipData = { dlModuleChip: true, dlModuleTarget: 'overview', dlModuleName: '渲染模块', dlOwner: 'a' };
// 模块标签即使排在普通节点下面，点击也先命中标签。
const chipScene = [
  { id: 'chip', type: 'rectangle', x: 120, y: 105, width: 100, height: 20, customData: chipData },
  ...els,
  { id: 'chip-text', type: 'text', x: 124, y: 106, width: 90, height: 18, customData: chipData },
];
const moduleIds = new Set([...ids, 'overview']);
const hit = hitModuleChip(chipScene, 150, 115, moduleIds);
assert.deepEqual(hit, { target: 'overview', name: '渲染模块', owner: 'a' });
assert.equal(hitTest(chipScene, 150, 115, 1, moduleIds), 'a', '普通节点位于标签命中区域下方');
assert.equal(hitModuleChip(chipScene, 80, 115, moduleIds), null);
assert.equal(hitModuleChip(chipScene, 150, 115, ids), null, '目标消失时不可跳转');
assert.deepEqual(toScenePoint(360, 280, { offsetLeft: 10, offsetTop: 20, scrollX: 25, scrollY: 15, zoom: { value: 2 } }), { x: 150, y: 115, zoom: 2 });
for (const touch of [false, true]) {
  const current = { diagram: 'flow', step: 4, point: 'p2', target: null, calls: [] };
  const down = { x: 150, y: 115, moved: false, touch };
  assert.ok(isCanvasTap(down, 150, 115, 0, 0));
  dispatchCanvasClick(hit, () => { throw new Error('模块标签不能继续命中普通节点'); },
    ids => { current.calls.push('link'); current.diagram = 'module'; current.target = ids[0]; },
    () => current.calls.push('element'), () => current.calls.push('clear'));
  assert.deepEqual(current, { diagram: 'module', step: 4, point: 'p2', target: 'overview', calls: ['link'] });
}
assert.equal(isCanvasTap({ x: 0, y: 0, moved: false, touch: false }, 4, 0, 0, 0), false);
assert.equal(isCanvasTap({ x: 0, y: 0, moved: false, touch: true }, 8, 0, 0, 0), true);
assert.equal(isCanvasTap({ x: 0, y: 0, moved: false, touch: true }, 9, 0, 0, 0), false);
assert.equal(isCanvasTap({ x: 0, y: 0, moved: true, touch: true }, 0, 0, 0, 0), false);
assert.equal(isCanvasTap({ x: 0, y: 0, moved: false, touch: true }, 0, 0, 0, 1), false);
const edgePress = hitModuleChip(chipScene, 219, 115, moduleIds);
assert.ok(edgePress && !hitModuleChip(chipScene, 223, 115, moduleIds), '抬起坐标已移出标签');
assert.ok(isCanvasTap({ x: 219, y: 115, moved: false, touch: true }, 223, 115, 0, 0), '触屏轻微滑动仍是点按');
const edgeCalls = [];
dispatchCanvasClick(edgePress, () => 'a', ids => edgeCalls.push(ids[0]), id => edgeCalls.push(id), () => edgeCalls.push('clear'));
assert.deepEqual(edgeCalls, ['overview'], '标签边缘按下后轻微滑出仍跳转到按下的目标');
const fallbackCalls = [];
dispatchCanvasClick(null, () => 'a', () => fallbackCalls.push('link'), id => fallbackCalls.push(id), () => fallbackCalls.push('clear'));
dispatchCanvasClick(null, () => null, () => fallbackCalls.push('link'), id => fallbackCalls.push(id), () => fallbackCalls.push('clear'));
assert.deepEqual(fallbackCalls, ['a', 'clear']);
console.log('通过：模块标签优先命中、坐标变换、鼠标及触屏点按转发到链接、保持步骤和子点');
import { placeAvoiding, interArea } from '../src/lib/canvasPick.ts';
const safe = { x: 0, y: 64, w: 1000, h: 700 }, sz = { w: 320, h: 200 };
let pl = placeAvoiding([{ x: 100, y: 100, w: 200, h: 100 }], { x: 150, y: 120, w: 50, h: 40 }, sz, safe);
assert.equal(pl.name, 'right'); assert.equal(pl.x, 312); assert.equal(pl.overlap, 0);
pl = placeAvoiding([{ x: 600, y: 100, w: 380, h: 100 }], { x: 700, y: 120, w: 50, h: 40 }, sz, safe);
assert.equal(pl.name, 'left'); assert.ok(pl.x + 320 <= 588);
pl = placeAvoiding([{ x: 0, y: 64, w: 1000, h: 300 }], { x: 400, y: 100, w: 50, h: 40 }, sz, safe);
assert.equal(pl.name, 'below'); assert.equal(pl.y, 376);
// 全屏都是障碍 → 取重叠最小
const obs = [{ x: 0, y: 64, w: 1000, h: 700 }, { x: 0, y: 64, w: 500, h: 700 }];
pl = placeAvoiding(obs, { x: 400, y: 300, w: 50, h: 40 }, sz, safe);
assert.equal(pl.overlap, Math.min(...pl.candidates.map(c => c.overlap)));
for (const c of pl.candidates) assert.ok(c.x >= 0 && c.y >= 64 && c.x + 320 <= 1000 && c.y + 200 <= 764);
console.log('通过：避让 右/左/下 顺序、12px 间隙、夹在可视区、全挡时取重叠最小');
