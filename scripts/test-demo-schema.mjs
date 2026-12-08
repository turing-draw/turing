import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkDemo,checkPoints,sanitizePoints,validateLesson} from '../src/lib/lesson.mjs';
import {stepMotionFixture} from './fixtures/step-motion.mjs';
const demo=[{edge:'ab',direction:'outbound'},{edge:'ab',reverse:true,direction:'outbound'}];
const point={id:'p',title:'返回仍是去程',text:'',focus:['a'],demo};
assert.deepEqual(checkPoints([point])[0].demo,demo);
assert.deepEqual(sanitizePoints([point])[0].demo,demo);
for(const bad of [null,false,{},[{}],[{edge:'ab',reverse:1}],[{edge:'ab',direction:'wrong'}]]) assert.throws(()=>checkDemo(bad));
const lesson=stepMotionFixture().lesson;lesson.steps[0].demo=[];lesson.steps[0].points=[point];
assert.deepEqual(validateLesson(lesson).steps[0].points[0].demo,demo);
assert.deepEqual(validateLesson(lesson).steps[0].demo,[]);
lesson.steps[0].points[0].demo=[{edge:'missing'}];
assert.throws(()=>validateLesson(lesson),/不存在的边/);
point.demo=demo;
const dir=await mkdtemp(join(tmpdir(),'turing-demo-'));
try {
 process.env.RUN_DIR=dir;process.env.TURING_CLOUD_SYNC='0';
 const {createSession,pushStep,getCurrentSession}=await import('../server/session.mjs');
 await createSession('有序路径持久化',{test:true});
 const ops=[{op:'add',node:{id:'a',label:'A'}},{op:'add',node:{id:'b',label:'B'}},{op:'add',edge:{id:'ab',from:'a',to:'b'}}];
 await pushStep({narration:{title:'路径',text:''},ops,demo:[],points:[point]});
 const stored=await getCurrentSession();
 assert.deepEqual(stored.lesson.steps[0].demo,[]);
 assert.deepEqual(stored.lesson.steps[0].points[0].demo,demo);

 await assert.rejects(()=>pushStep({narration:{title:'坏路径',text:''},demo:[{edge:'missing'}]}),/不存在的边/);
 assert.equal((await getCurrentSession()).lesson.steps.length,1);
} finally {await rm(dir,{recursive:true,force:true});}
console.log('PASS demo schema: validate / sanitize / isolated push + disk readback');
