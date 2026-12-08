import assert from 'node:assert/strict';
import { pointFrames, elementBounds } from '../src/lib/pointFraming.ts';
const node=(id,x,fontSize=40)=>[
  {id,type:'rectangle',x,y:0,width:180,height:100},
  {id:`${id}_text`,type:'text',containerId:id,x:x+10,y:20,width:160,height:60,fontSize},
];
const lesson={nodes:[{id:'a',label:'输入'},{id:'b',label:'产物'}],edges:[{id:'ab',from:'a',to:'b'}],groups:[]};
const edge={id:'ab',type:'arrow',x:180,y:50,width:820,height:0,points:[[0,0],[820,0]]};
let scene=[...node('a',0),...node('b',1000),edge];
let frames=pointFrames(lesson,scene,['ab'],600,500);
assert.equal(frames.length,1);
assert.ok(frames[0].zoom<.6 && frames[0].zoom*40>=12,'字号驱动取景，不统一夹到60%');
assert.ok(['a','ab','b'].every(id=>frames[0].ids.includes(id)));
scene=[...node('a',0,20),...node('b',1000,20),edge];
frames=pointFrames(lesson,scene,['ab'],600,500);
assert.equal(frames.length,2,'长线只看可读对象，不强加中段');
assert.ok(frames.every(frame=>frame.zoom*20>=12 && !frame.route));
const detour={...edge,points:[[0,0],[0,4000],[820,4000],[820,0]]};
const detourFrames=pointFrames(lesson,[...node('a',0,20),...node('b',1000,20),detour],['ab'],600,500);
assert.deepEqual(detourFrames.map(frame=>frame.ids),frames.map(frame=>frame.ids),'增加绕线几何不能增加教学段落');
assert.equal(pointFrames(lesson,scene,['a','b','ab','ab'],600,500).length,2,'重复路径端点不生成重复概念');
const semantics=[{id:'input',title:'等待输入',text:'输入就绪后交给下一动作。',focus:['a'],anchor:'a'},
 {id:'merge',title:'合并为产物',text:'输入 a 经过动作后得到 b。',focus:['a','b','ab'],anchor:'b'}];
frames=pointFrames(lesson,scene,['ab'],600,500,undefined,semantics);
assert.deepEqual(frames.map(frame=>[frame.id,frame.label,frame.text]),semantics.map(frame=>[frame.id,frame.title,frame.text]));
assert.deepEqual(frames[1].ids,['b']);
assert.deepEqual(frames[1].focus,['a','b','ab'],'相机主体与完整语义焦点独立');
assert.equal(pointFrames(lesson,[],['ab'],600,500,undefined,semantics).length,0,'错误手选图不制造对象');
// Match toSkeleton ownership: group titles have dlOwner, children do not.
const wideLesson={...lesson,groups:[{id:'g',label:'归属',children:['a','b']}]};
const wideScene=[...node('a',0,20),...node('b',5000,20),
  {...edge,width:4820,points:[[0,0],[4820,0]],customData:{step:1,dlStyle:'solid'}},
  {id:'g',type:'rectangle',x:-30,y:-60,width:5240,height:200,customData:{step:1,dlGroup:true,dlFlattened:false}},
  {id:'g_title',type:'text',x:0,y:-40,width:100,height:20,fontSize:16,customData:{step:1,dlOwner:'g'}}];
for(const id of ['g','ab']) {
  const beat={id:'beat',title:'说明关系',text:'输入与产物的关系。',focus:[id]};
  const actual=pointFrames(wideLesson,wideScene,[id],600,500,undefined,[beat]);
  assert.equal(actual.length,1,`${id}: 保留一个作者语义镜头`);
  assert.deepEqual(actual[0].focus,[id],`${id}: 保留原始语义高亮范围`);
  assert.equal(actual[0].id,'beat');
  assert.equal(actual[0].text,beat.text);
  assert.ok(actual[0].ids.includes('a') && actual[0].zoom*20>=12,`${id}: 展开后代/端点检查可读性，宽关系定位到可读节点`);
  assert.ok(actual[0].bounds.maxX<5000,`${id}: 不缩成整图缩略图`);
}
const grouped={...lesson,groups:[{id:'g',children:['a','b']}]};
frames=pointFrames(grouped,[...scene,{id:'g',type:'rectangle',x:-5000,y:-5000,width:10000,height:10000}],['g'],2000,900);
assert.ok(frames.every(frame=>!frame.ids.includes('ab')),'所有权组不由邻边推断成执行顺序');
assert.ok(frames[0].bounds.minX>=0,'大组框不缩小孩子标签');
assert.ok(!frames[0].label.includes('→'),'非流程对象不自动添加时序箭头');
assert.deepEqual(pointFrames(lesson,scene,['missing'],600,500),[]);
assert.deepEqual(pointFrames(lesson,scene,['ab'],0,500),[]);
assert.deepEqual(elementBounds([{...edge,points:[[-100,20],[30,-40]]}]),{minX:80,minY:10,maxX:210,maxY:70});
console.log('PASS point-framing: semantic order, readable subjects, detour-invariant fallback, non-temporal relations');
