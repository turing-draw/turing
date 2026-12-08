// The real stream App, IndexedDB and renderer, with loopback SSE messages and a controllable layout promise.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { verifyCourseCacheRecord } from '../src/lib/course-cache-schema.mjs';
import { streamId, scope, snapshot, teaching } from './lib/cache-render-course.mjs';
import { cameraSettled, pickToc, waitNarration } from './e2e/helpers.mjs';
import { freePort } from './lib/preview.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';

// Wrap just the App's awaited layout dependency. The real layout completes before its
// result can be released. No clock, product renderer, cache or transport guard is replaced.
const realModule = '/src/lib/toSkeleton.ts';
const layoutBarrier = {
  name: 'reader-test-layout', enforce: 'pre',
  resolveId(id, importer) {
    if (id === './lib/toSkeleton' && importer?.endsWith('/src/main.tsx')) return '\0reader-test-layout';
  },
  load(id) {
    if (id !== '\0reader-test-layout') return;
    return `export * from '${realModule}';
      import { prepareDiagramScenes as prepare } from '${realModule}';
      export async function prepareDiagramScenes(lesson, diagram) {
        const request = window.testLayout.enter(lesson.title);
        await prepare(lesson, diagram);
        request.prepared = true;
        await request.gate;
        request.returned = true;
      }`;
  },
};
const layouts = { desktop: { width:1440, height:900 }, compact: { width:390, height:844 } };
const modes = ['offline','winner','403','owner'];
const series = process.argv[2] || 'desktop';
assert.ok([...Object.keys(layouts),'links'].includes(series));
const temp = await mkdtemp(join(tmpdir(),'cache-links-app-'));
const evidence = process.env.CACHE_LINKS_OUT || await mkdtemp(join(tmpdir(),'cache-links-evidence-'));
await mkdir(evidence, { recursive:true });
process.env.VITE_TURING_MODE = 'stream';
let server, browser;
const outcomes = [];

function inspect() {
  const status = document.querySelector('.dl-stream-status');
  const elements = window.__dlApi?.getSceneElements().filter(el => !el.isDeleted) ?? [];
  return {
    view: [innerWidth, innerHeight], compact: !!document.querySelector('.dl-toc-fab'), online: navigator.onLine,
    phase: status?.dataset.phase, state: status?.dataset.state, reason: status?.dataset.reason,
    owned: localStorage.getItem('turing-stream-owner:cache-reading'),
    nodes: elements.filter(el => ['r1','r2','a','b','c'].includes(el.id)).map(el => el.id).sort(),
    teaching: document.querySelector('.dl-teaching')?.dataset.status ?? null,
    frame: window.__dlFrames?.index, text: document.querySelector('.dl-pr-body')?.textContent ?? null,
    requests: window.testLayout?.requests.map(({ title, prepared, returned }) => ({ title, prepared, returned })),
  };
}

async function run(page, base, mode, errors) {
  let owner = 'one', denied = false, seq = -1;
  const links = mode === 'links';
  const compact = series === 'compact';
  await page.addInitScript(hold => {
    const released = new Set();
    window.testLayout = { requests: [],
      enter(title) {
        let release;
        const gate = new Promise(done => { release = done; });
        const request = { title, gate, release, prepared:false, returned:false };
        this.requests.push(request);
        if (!hold || released.has(title)) release();
        return request;
      },
      release(title) { released.add(title); for (const r of this.requests) if (r.title === title) r.release(); },
    };
    window.EventSource = class extends EventTarget {
      constructor() { super(); window.testSource = this; }
      close() { this.closed = true; }
    };
  }, !links);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base.origin) return route.abort();
    if (url.pathname === '/seed') return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Cache seed</title>'});
    if (url.pathname === '/api/streams/' + streamId + '/context') return route.fulfill(denied ? {status:403,json:{}} :
      { json:{ ok:true,schemaVersion:1,streamId,ownerId:owner,permissions:{read:true} } });
    if (url.pathname.endsWith('/snapshot-request')) return route.fulfill({status:202,json:{ok:true}});
    if (url.pathname.startsWith('/api/')) return route.fulfill({status:404,json:{}});
    return route.continue();
  });
  if (!links) {
    await page.goto(new URL('/seed',base).href);
    const record = await verifyCourseCacheRecord({format:1,scope,...snapshot('r1')});
    assert.equal(await page.evaluate(async record => {
      const { createCourseCache } = await import('/src/lib/course-cache.mjs');
      const cache = createCourseCache(), result = await cache.save(record); cache.close();
      localStorage.setItem('turing-stream-owner:' + record.scope.streamId, record.scope.ownerId);
      return result.status;
    }, record), 'saved');
  }
  await page.goto(new URL('/?stream=' + streamId, base).href, {waitUntil:'domcontentloaded',timeout:NAV_TIMEOUT_MS});
  await page.waitForFunction(compact => window.__dlApi && window.testSource && !window.testSource.closed &&
    !!document.querySelector('.dl-toc-fab') === compact && document.querySelector('.dl-stream-status'), compact);
  const send = async body => page.evaluate(event => window.testSource.dispatchEvent(
    new MessageEvent('turing-stream', { data:JSON.stringify(event) })), {
    schemaVersion:1,ownerId:owner,streamId,epoch:'reader',seq:++seq,...body,
  });
  const phase = name => page.locator('.dl-stream-status[data-phase="' + name + '"]').first().waitFor({state:'attached'});
  const release = title => page.evaluate(title => window.testLayout.release(title), title);
  const prepared = title => page.waitForFunction(title => window.testLayout.requests.some(r => r.title === title && r.prepared), title);
  const drained = () => page.waitForFunction(() => window.testLayout.requests.every(r => r.returned));
  const scene = id => page.waitForFunction(id => window.__dlApi.getSceneElements().some(e => !e.isDeleted && e.id === id), id);
  await send({kind:'hello',needsSnapshot:true});
  if (links) {
    const lesson = { title:'同名教学', nodes:['a','b','c','d','e','f','g'].map(id => ({id,label:id === 'c' ? '产物仓' : id,step:1})),
      edges:[{id:'ab',from:'a',to:'b',step:1},{id:'bc',from:'b',to:'c',step:1}], steps:[{
        id:1,title:'交接',narration:'写入产物仓。回看交付检查。定位[指定对象](node:c)。',focus:['a','b','c'],
        frames:[{id:'first',title:'产物仓',text:'从这里开始。',anchor:'a',focus:['a']},
          {id:'second',title:'交付检查',text:'检查交接。',anchor:'b',focus:['b']},
          {id:'third',title:'入库结果',text:'看最终对象。',anchor:'c',focus:['c']}],
      }] };
    const payload = { session:{sessionId:'links',lesson}, courseRevision:teachingCourseRevision(lesson) };
    await verifyCourseCacheRecord({format:1,scope,...payload}); await send({kind:'snapshot',...payload});
    await phase('live'); await pickToc(page,1); await waitNarration(page);
    const body = page.locator('.dl-pr-body');
    assert.ok((await body.innerText()).includes('写入产物仓。'));
    const conflicts = await body.getByRole('button',{name:'产物仓',exact:true}).count();
    await body.getByRole('button',{name:'交付检查',exact:true}).click();
    await page.waitForFunction(() => window.__dlFrames?.label === '交付检查'); await cameraSettled(page);
    await body.getByRole('button',{name:'指定对象',exact:true}).click();
    await page.waitForFunction(() => window.__dlFrames?.label === '入库结果'); await cameraSettled(page);
    const visible = await page.evaluate(() => {
      const api = window.__dlApi, s = api.getAppState(), z = s.zoom.value;
      const parts = api.getSceneElements().filter(el => !el.isDeleted && (el.id === 'c' || el.containerId === 'c'));
      const card = document.querySelector('.dl-pr-card').getBoundingClientRect();
      return parts.some(el => el.id === 'c') && parts.some(el => el.type === 'text') && parts.every(el => {
        const x = (el.x + s.scrollX) * z + s.offsetLeft, y = (el.y + s.scrollY) * z + s.offsetTop;
        const right = x + el.width * z, bottom = y + el.height * z;
        return x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight &&
          (right <= card.left || x >= card.right || bottom <= card.top || y >= card.bottom);
      });
    });
    console.log('LINK_DESTINATIONS ' + JSON.stringify({conflicts,visible}));
    assert.equal(visible,true,'explicit node:c is fully visible'); assert.equal(conflicts,0,'ambiguous bare term stays text');
  } else {
    await prepared('r1'); await send({kind:'snapshot',...snapshot('r2')}); await prepared('r2');
    assert.deepEqual((await page.evaluate(inspect)).nodes,[]);
    await send(teaching(snapshot('r2'),seq+1));
    assert.equal((await page.evaluate(inspect)).teaching,null);
    if (mode !== 'offline') {
      await release('r2'); await phase('live'); await scene('r2');
      await page.locator('.dl-teaching[data-status="ready"]').waitFor({state:'attached'});
    }
    await page.context().setOffline(true); await phase('disconnected');
    if (mode === '403' || mode === 'owner') {
      if (mode === '403') denied = true; else owner = 'two';
      await page.context().setOffline(false);
      if (denied) await phase('auth-required');
      else await page.waitForFunction(() => localStorage.getItem('turing-stream-owner:cache-reading') === 'two' &&
        window.testSource && !window.testSource.closed);
      await page.waitForFunction(() => !window.__dlApi.getSceneElements().some(el => !el.isDeleted && el.id === 'r2'));
    }
    await release('r1'); await release('r2'); await drained();
    if (mode === 'offline' && await page.evaluate(() => window.testLayout.requests.length > 2)) await scene('r1');
    const got = await page.evaluate(inspect);
    console.log('CACHE_APP ' + JSON.stringify({layout:series,mode,...got}));
    assert.deepEqual(got.view,[layouts[series].width,layouts[series].height]); assert.equal(got.compact,compact);
    if (mode === 'offline') {
      assert.deepEqual(got.requests.map(r => r.title),['r1','r2','r1'],'fresh read-only render after interrupted first snapshot');
      assert.deepEqual(got.nodes,['r1']); assert.equal(got.state,'cached'); assert.equal(got.phase,'disconnected');
      assert.equal(got.online,false); assert.equal(got.teaching,null);
      if (compact) {
        await page.locator('.dl-toc-fab').click();
        assert.equal(await page.locator('#dl-toc-panel .dl-toc-title').innerText(),'r1');
      } else assert.equal(await page.locator('.dl-pr-bar').getAttribute('aria-description'),'r1');
    } else if (mode === 'winner') {
      assert.deepEqual(got.nodes,['r2']); assert.equal(got.state,'cached');
      assert.deepEqual(got.requests.map(r => r.title),['r1','r2']);
    } else {
      assert.deepEqual(got.nodes,[]); assert.equal(got.owned,denied ? null : 'two');
      assert.ok(!['playing','ready'].includes(got.teaching));
    }
  }
  assert.deepEqual(errors,[]);
}

try {
  server = await createServer({configLoader:'runner',envDir:temp,cacheDir:join(temp,'vite-cache'),plugins:[layoutBarrier],
    // Vite's dev socket would reload a live reader on reconnection. Only the course transport belongs in this scenario.
    server:{host:'127.0.0.1',port:await freePort(),strictPort:true,hmr:false,ws:false}});
  await server.listen(); browser = await chromium.launch();
  for (const mode of series === 'links' ? ['links'] : modes) {
    const page = await browser.newPage({locale:'zh-CN',viewport:layouts[series] ?? layouts.desktop,reducedMotion:'no-preference'});
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    try {
      await run(page,new URL(server.resolvedUrls.local[0]),mode,errors);
      outcomes.push({mode,status:'pass'});
    } catch (error) {
      const prefix = join(evidence,series + '-' + mode);
      const report = {series,mode,error:error.stack,errors,viewport:page.viewportSize()};
      try { report.dom = await page.evaluate(inspect); } catch (cause) { report.domError = String(cause); }
      try { await page.screenshot({path:prefix+'.png',timeout:10000}); } catch (cause) { report.screenshotError = String(cause); }
      await writeFile(prefix+'.json',JSON.stringify(report,null,2)+'\n');
      console.error(error); outcomes.push({mode,status:'fail',message:error.message});
    } finally { await page.close(); }
  }
  console.log('APP_RESULTS ' + JSON.stringify({series,outcomes}));
  if (outcomes.some(row => row.status === 'fail')) process.exitCode = 1;
} finally { await browser?.close(); await server?.close(); await rm(temp,{recursive:true,force:true}); }
