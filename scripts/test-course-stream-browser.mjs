import { pickToc, openCourseToc } from './e2e/helpers.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';
// Actual built stream App + native EventSource + IndexedDB + loopback relay.
// No legacy session store, course KV, remote account, or persisted teaching action.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, join } from 'node:path';
import { chromium } from 'playwright';
import { createLocalStreamRouter } from '../server/stream-local.mjs';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { cameraSettled, canvasPoint, pointerClick } from './e2e/helpers.mjs';
import { buildStreamPreview } from './build-stream-preview.mjs';
const deadline = setTimeout(() => { console.error('FAIL stream browser: 55s deadline'); process.exit(1); }, 55000);
const evidence = process.env.STREAM_OUT ? resolve(process.env.STREAM_OUT) : null;
if (evidence) await mkdir(evidence, { recursive: true });
const variants = {
  'pc-dark': { width:1440,height:900,theme:'dark',cpu:1 },
  'pad-landscape-light': { width:1024,height:768,theme:'light',cpu:1 },
  'pad-landscape-dark': { width:1024,height:768,theme:'dark',cpu:1 },
  'pad-portrait-light': { width:820,height:1180,theme:'light',cpu:1 },
  'pc-cpu4': { width:1440,height:900,theme:'light',cpu:4 },
  'pad-cpu4': { width:820,height:1180,theme:'dark',cpu:4 },
};
const variant = variants[process.env.STREAM_MATRIX_CASE] ?? { width:1440,height:900,theme:'light',cpu:1 };
const results = [], errors = [], legacy = [], external = [];
const check = (name, value = true) => { assert.ok(value, name); results.push(name); console.log('PASS', name); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let debugPage;
let router = createLocalStreamRouter({ enabled: true }), browser, server, reader;
try {
  const streamDirectory = await buildStreamPreview();
  server = createServer(async (req, res) => {
    if (await router(req, res)) return;
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path.startsWith('/api/') || path.startsWith('/_data/')) { legacy.push(path); res.writeHead(404); res.end(); return; }
    const font = /^\/test-fonts\/fonts\/([\w-]+)\/([\w.-]+\.woff2)$/.exec(path);
    const filename = font ? resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts', font[1], font[2]) : resolve(streamDirectory, path === '/' ? 'index.html' : '.' + path);
    if (!font && !filename.startsWith(resolve(streamDirectory) + '/')) { res.writeHead(404); res.end(); return; }
    try { const body = await readFile(filename); res.writeHead(200, { 'Content-Type': ({ '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.woff2':'font/woff2' })[extname(filename)] ?? 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`, base = origin + '/api/streams/synthetic';
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ ...(existsSync(chromium.executablePath()) ? {} : { executablePath: chrome }) });
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: variant.width, height: variant.height }, colorScheme: variant.theme });
  const observe = async context => {
    await context.route('**/*', route => { const url = new URL(route.request().url()); if (url.origin !== origin) { external.push(url.origin + url.pathname); return route.abort(); } return route.continue(); });
    await context.addInitScript(() => { window.EXCALIDRAW_ASSET_PATH='/test-fonts/'; window.__realSSE=EventSource; });
  };
  await observe(context);
  const page = await context.newPage(); debugPage=page; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(7000);
  const pageRequests = []; page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/streams/')) pageRequests.push(request.url()); });
  if(variant.cpu!==1){const cdp=await context.newCDPSession(page);await cdp.send('Emulation.setCPUThrottlingRate',{rate:variant.cpu});}
  await page.goto(origin + '/?stream=synthetic', { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  const phase = expected => page.waitForFunction(expected => document.querySelector('.dl-stream-status')?.dataset.phase === expected, expected);
  await phase('awaiting-snapshot'); check('new browser waits for publisher; no bundled course');
  check('uses native EventSource', await page.evaluate(() => EventSource === window.__realSSE && /native code/.test(Function.prototype.toString.call(EventSource))));
  async function hello() {
    await reader?.cancel();
    const response = await fetch(base + '/publisher-events'); assert.equal(response.status,200); reader = response.body.getReader();
    let buffer=''; for (;;) { const part=await reader.read(); assert.equal(part.done,false); buffer += new TextDecoder().decode(part.value); const match=/data: (.+)\n/.exec(buffer); if(match) return JSON.parse(match[1]); }
  }
  let cursor = await hello();
  let lesson = { title:'Synthetic stream course', nodes:[{id:'sender',label:'Sender'},{id:'receiver',label:'Receiver'}], edges:[{id:'send',from:'sender',to:'receiver',label:'Message'}], steps:[{id:1,title:'First explanation',narration:'Original body',focus:['sender']},{id:2,title:'Second explanation',narration:'Keep this reading position',focus:['receiver']}] };
  lesson.sourceRepo = { owner:'example-org', repo:'synthetic', commit:'1234567' };
  lesson.groups = [{ id:'source-group', label:'Source group', children:['sender'], step:1,
    refs:[{code:'GroupSource',src:'synthetic/group.py:34'}] }];
  let revision=teachingCourseRevision(lesson);
  const session=()=>({sessionId:'test-course',lesson});
  async function publish(kind, fields={},expected=202) {
    const response = await fetch(base+'/publish',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({schemaVersion:1,kind,epoch:cursor.epoch,publisherId:'test-publisher',baseRevision:cursor.courseRevision,courseRevision:revision,...fields})});
    const result=await response.json(); assert.equal(response.status,expected,JSON.stringify(result));
    if(response.ok) cursor={...cursor,...result}; return result;
  }
  await publish('snapshot',{session:session()}); await phase('live');
  await page.waitForFunction(()=>window.__dlApi?.getSceneElements().some(el=>el.id==='receiver'));
  check('full snapshot renders and is cached');
  check('stream status and canvas fit viewport in requested theme', await page.evaluate(theme=>{const box=document.querySelector('.canvas-wrap').getBoundingClientRect();return document.querySelector('.app').dataset.theme===theme && box.bottom<=innerHeight+1 && document.documentElement.scrollWidth<=innerWidth;},variant.theme));
  await cameraSettled(page);
  await pointerClick(page, await canvasPoint(page, 'source-group'));
  // 2026-11-10 17:35：源码功能已删除，点带源码字段的分组也不显示源码卡片。
  check('clicking a streamed group shows no source card', await page.locator('.dl-source-card, [aria-label="源码引用"]').count() === 0);
  // 2026-11-10：目录和讲解合成一列，不再有标签。
  await pickToc(page,2); await cameraSettled(page);
  await page.evaluate(()=>window.__dlApi.updateScene({appState:{scrollX:123,scrollY:234,zoom:{value:.8}}}));
  const camera=()=>page.evaluate(()=>{const s=window.__dlApi.getAppState();return [s.scrollX,s.scrollY,s.zoom.value];});
  await cameraSettled(page); const before=await camera();
  lesson={...lesson,steps:lesson.steps.map(step=>step.id===2?{...step,narration:'Body-only streamed replacement'}:step)}; revision=teachingCourseRevision(lesson);
  await publish('patch',{sessionId:'test-course',patch:{lesson:{steps:lesson.steps}}});
  await page.waitForFunction(()=>document.body.textContent.includes('Body-only streamed replacement'));
  check('body-only delta updates without resetting reading',await page.locator('.dl-pr-card').getAttribute('data-step')==='2');
  assert.deepEqual(await camera(),before); check('delta preserves camera');
  const action={schemaVersion:1,eventId:'live-one',sessionId:'test-course',courseRevision:revision,diagramId:'main',frames:[{id:'focus',title:'Live focus',text:'New transient explanation',focus:['receiver'],demo:[]}]};
  await publish('action',{expiresAt:Date.now()+20000,action});
  await page.waitForFunction(()=>document.querySelector('.dl-teaching')?.dataset.status==='ready');
  check('live action queues without autoplay',await page.locator('.dl-teaching h3').count()===0);
  await publish('snapshot',{session:session()}); await wait(100);
  check('same full snapshot for another viewer does not cancel queued action',await page.locator('.dl-teaching').getAttribute('data-status')==='ready');
  await page.getByRole('button',{name:'开始',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.dl-teaching h3')?.textContent==='Live focus');
  check('manual live action reaches actual canvas');
  await page.getByRole('button',{name:'关闭实时讲解',exact:true}).click();
  await publish('action',{expiresAt:Date.now()+1000,action:{...action,eventId:'must-expire'}});
  await page.waitForFunction(()=>document.querySelector('.dl-teaching')?.dataset.status==='ready');
  await wait(1100); await page.getByRole('button',{name:'开始',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.dl-teaching')?.dataset.status==='cancelled');
  check('expired manual action cannot start after waiting',await page.locator('.dl-teaching').innerText().then(text=>text.includes('已过期')));
  await reader.cancel(); reader=null;
  await page.reload({waitUntil:'domcontentloaded'}); await phase('awaiting-snapshot');
  await page.waitForFunction(()=>document.querySelector('.dl-pr-dot[data-step="2"]'));
  check('reload restores cached course while publisher is absent');
  check('reload never restores old action',await page.locator('.dl-teaching').count()===0);
  const freshContext=await browser.newContext({ locale: 'zh-CN',viewport:{width:820,height:1180},colorScheme:'dark'}); await observe(freshContext);
  const fresh=await freshContext.newPage(); fresh.on('pageerror',error=>errors.push(error.message)); await fresh.goto(origin+'/?stream=synthetic', { timeout: NAV_TIMEOUT_MS });
  await fresh.waitForFunction(()=>document.querySelector('.dl-stream-status')?.dataset.phase==='awaiting-snapshot');
  check('new Pad browser cannot obtain course from relay storage',await fresh.locator('.dl-pr-dot').count()===0);
  cursor=await hello(); await publish('snapshot',{session:session()}); await phase('live');
  await fresh.waitForFunction(()=>document.querySelector('.dl-stream-status')?.dataset.phase==='live');
  check('new device receives publisher full snapshot');
  if(evidence){await page.screenshot({path:join(evidence,`${process.env.STREAM_MATRIX_CASE??'pc-light'}-stream.png`)});await fresh.screenshot({path:join(evidence,'pad-stream.png')});}
  await publish('action',{expiresAt:Date.now()+20000,action:{...action,eventId:'cancel-on-browser-offline'}});
  await page.waitForFunction(()=>document.querySelector('.dl-teaching')?.dataset.status==='ready');
  await context.setOffline(true); await phase('disconnected');
  check('window offline immediately cancels native SSE and pending actions',await page.evaluate(()=>navigator.onLine===false && document.querySelector('.dl-teaching')?.dataset.status==='cancelled'));
  check('browser offline keeps the last saved course',await page.locator('.dl-pr-dot[data-step="2"]').count()===1);
  const offlineRequests=pageRequests.length; await wait(2200);
  check('browser offline pauses context and full-snapshot retries',pageRequests.length===offlineRequests);
  await page.getByRole('button',{name:'关闭实时讲解',exact:true}).click();
  lesson={...lesson,title:'Recovered after browser online'}; revision=teachingCourseRevision(lesson);
  await publish('patch',{sessionId:'test-course',patch:{lesson:{title:lesson.title}}});
  check('offline browser does not consume live deltas',await page.locator('.dl-pr-bar').getAttribute('aria-description')!==lesson.title);
  const contextReads=pageRequests.filter(url=>url.endsWith('/context')).length;
  await context.setOffline(false); await phase('awaiting-snapshot');
  check('window online reauthorizes and waits for a full snapshot',pageRequests.filter(url=>url.endsWith('/context')).length===contextReads+1);
  cursor=await hello(); await publish('snapshot',{session:session()}); await phase('live');
  check('online full snapshot recovers latest content without old actions',await page.locator('.dl-pr-bar').getAttribute('aria-description')===lesson.title && await page.locator('.dl-teaching').count()===0);
  router.dispose(); await reader.cancel().catch(()=>{}); reader=null; router=createLocalStreamRouter({enabled:true});
  await phase('disconnected');
  check('disconnect retains the last browser course',await page.locator('.dl-pr-dot[data-step="2"]').count()===1);
  await page.getByRole('button',{name:'重新连接',exact:true}).click(); await phase('awaiting-snapshot');
  cursor=await hello(); await publish('snapshot',{session:session()}); await phase('live');
  check('new relay epoch recovers via full snapshot with no action replay',await page.locator('.dl-teaching').count()===0);
  assert.deepEqual(legacy,[]); assert.deepEqual(external,[]); assert.deepEqual(errors,[]); check('no legacy API, remote requests, or browser exceptions');
  console.log(`Stream browser: ${results.length} acceptance checks passed.`);
} catch(error) {
  if(debugPage) console.error(await debugPage.evaluate(()=>({status:document.querySelector('.dl-stream-status')?.outerHTML,body:document.body.innerText.slice(0,500),scene:window.__dlApi?.getSceneElements().length})), errors);
  throw error;
} finally {
  clearTimeout(deadline); await reader?.cancel().catch(()=>{}); await browser?.close(); router.dispose(); server?.closeAllConnections(); if(server) await new Promise(resolve=>server.close(resolve));
}
