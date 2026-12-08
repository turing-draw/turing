// Real stream viewer and reader UI. Only the loopback stream transport and its snapshots are controlled.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { verifyCourseCacheRecord } from '../src/lib/course-cache-schema.mjs';
import { cameraSettled, pickToc, revealTocPoint, waitNarration } from './e2e/helpers.mjs';
import { freePort } from './lib/preview.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';

const streamId = 'reader-state', sessionId = 'shared-session';
function course(title, kind) {
  const step = { id: 1, title: '工作交接', narration: '新版正文讲后段。', focus: ['b','c','bc'] };
  if (kind === 'plan') step.frames = [
    { id:'front', title:'旧前段', text:'旧分镜讲前段。', anchor:'a', focus:['a','b','ab'] },
    { id:'back', title:'旧后段', text:'旧分镜讲后段。', anchor:'c', focus:['b','c','bc'] },
  ];
  if (kind === 'glide') step.points = ['p','mid','last'].map(id => ({
    id, title:id, text:('读 ' + id + ' 的连续正文。').repeat(145), focus:['b'],
  }));
  return { title, nodes: ['a','b','c','d','e','f','g'].map(id => ({ id, label:id, step:1 })),
    edges:[{id:'ab',from:'a',to:'b',step:1},{id:'bc',from:'b',to:'c',step:1}], steps:[step] };
}
const camera = page => page.evaluate(() => {
  const s = window.__dlApi.getAppState(); return [s.scrollX,s.scrollY,s.zoom.value];
});
async function exercise(page, base, scenario) {
  let owner = 'one', denied = false, seq = 0;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      constructor() { super(); window.readerSource = this; }
      close() { this.closed = true; }
    };
  });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== new URL(base).origin) return route.abort();
    if (u.pathname === '/api/streams/' + streamId + '/context') return route.fulfill(denied ? {status:403,json:{}} :
      {json:{ok:true,schemaVersion:1,ownerId:owner,streamId,permissions:{read:true}}});
    if (u.pathname.endsWith('/snapshot-request')) return route.fulfill({status:202,json:{ok:true}});
    if (u.pathname.startsWith('/api/')) return route.fulfill({status:404,json:{}});
    return route.continue();
  });
  const send = async lesson => {
    const common = { schemaVersion:1, ownerId:owner, streamId, epoch:'epoch-' + owner };
    const snapshot = { courseRevision:teachingCourseRevision(lesson), session:{sessionId,lesson} };
    await verifyCourseCacheRecord({format:1,scope:{ownerId:owner,streamId},...snapshot});
    const events = seq ? [] : [{...common,kind:'hello',seq:0,needsSnapshot:true}];
    events.push({...common,kind:'snapshot',seq:++seq,...snapshot});
    await page.waitForFunction(() => window.readerSource && !window.readerSource.closed);
    await page.evaluate(events => {
      for (const event of events) window.readerSource.dispatchEvent(new MessageEvent('turing-stream',{data:JSON.stringify(event)}));
    }, events);
    await page.waitForFunction(title => document.querySelector('.dl-pr-bar')?.getAttribute('aria-description') === title, lesson.title);
    await page.locator('.dl-stream-status[data-phase="live"]').first().waitFor({state:'attached'});
  };
  await page.goto(base + '?stream=' + streamId, {waitUntil:'domcontentloaded',timeout:NAV_TIMEOUT_MS});
  if (scenario === 'plan') {
    const original = course('同名课程','plan');
    const openPlan = async () => {
      // The viewport resize can finish before React unmounts the compact TOC.
      // Keep the desktop condition on the actual click so its actionability wait also checks stability.
      const desktop = page.locator('body:not(:has(.dl-toc-fab))');
      const toc = desktop.locator('#dl-popup-toc');
      if (!await toc.isVisible()) await desktop.locator('.dl-pr-toc-btn').click({ timeout: 30_000 });
      await toc.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click();
      await waitNarration(page);
      await page.waitForFunction(() => window.__dlFrames?.label === '旧前段' && document.querySelector('.canvas-wrap').dataset.edgeFlow === 'ab');
    };
    await send(original); await openPlan();
    await page.setViewportSize({width:390,height:844}); await cameraSettled(page);
    const compactCount = await page.evaluate(() => window.__dlFrames.count);
    await page.setViewportSize({width:1440,height:900}); await openPlan();
    await page.evaluate(() => window.__dlApi.updateScene({appState:{scrollX:123,scrollY:234,zoom:{value:.9}}}));
    const chosen = await camera(page);
    const visible = () => page.evaluate(() => {
      const wrap = document.querySelector('.canvas-wrap'), text = document.querySelector('.dl-pr-body')?.textContent ?? '';
      return { count:window.__dlFrames.count, flow:wrap.dataset.edgeFlow ?? '', current:text.includes('新版正文讲后段。'),
        stale:text.includes('旧分镜讲前段。'), nodes:(wrap.dataset.breathe ?? '').split(/\s+/).filter(id => ['a','b','c'].includes(id)).sort() };
    });
    await send(course('正文换版','plain')); await cameraSettled(page);
    const revised = await visible(), after = await camera(page);
    await send(original); await openPlan();
    denied = true;
    await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); });
    await page.locator('.dl-stream-status[data-phase="auth-required"]').first().waitFor({state:'attached'});
    const revoked = await page.evaluate(() => ({ count:window.__dlFrames.count,flow:document.querySelector('.canvas-wrap')?.dataset.edgeFlow ?? '' }));
    owner = 'two'; denied = false; seq = 0;
    await page.locator('.dl-stream-status:visible button').first().click();
    await send(course('同名课程','plain')); await pickToc(page,1); await waitNarration(page);
    const other = await visible();
    console.log('READER_PLAN ' + JSON.stringify({compactCount,revised,revoked,other,chosen,after}));
    const expected = { count:0, flow:'bc', current:true, stale:false, nodes:['b','c'] };
    assert.deepEqual({compactCount,revised,revoked,other}, {compactCount:0,revised:expected,revoked:{count:0,flow:''},other:expected});
    assert.deepEqual(after,chosen);
  } else {
    const first = course('滑行前','glide');
    await send(first); await revealTocPoint(page,'p'); await page.locator('.dl-toc-sub[data-point="p"]').click();
    await waitNarration(page);
    const body = page.locator('.dl-pr-body');
    // Interrupt only the physical destination of the native smooth scroll. App ownership,
    // the 1520ms callback, layout, real wheel input and the frame clock run normally.
    await body.evaluate(el => {
      const native = el.scrollTo.bind(el), set = window.setTimeout.bind(window), clear = window.clearTimeout.bind(window);
      const section = id => el.querySelector('.dl-pr-sec[data-point="' + id + '"]');
      const offset = id => { const r = section(id).getBoundingClientRect(); return el.scrollTop + r.top - el.getBoundingClientRect().top; };
      const state = window.readerGlide = { started:false, timer:null, cleared:false, fired:false, physical:null };
      el.scrollTo = (...args) => {
        const opt = args[0];
        if (opt?.behavior === 'smooth' && !section('last').textContent.includes('新版段首') && opt.top > offset('mid')) {
          state.started = true;
          return native({...opt,top:offset('mid')});
        }
        return native(...args);
      };
      window.setTimeout = (fn,ms,...args) => {
        if (!state.started || ms !== 1520 || state.timer !== null) return set(fn,ms,...args);
        state.timer = set(() => { state.fired = true; fn(...args); },ms); return state.timer;
      };
      window.clearTimeout = id => { if (state.timer !== null && id === state.timer) state.cleared = true; return clear(id); };
    });
    await revealTocPoint(page,'last'); await page.locator('.dl-toc-sub[data-point="last"]').click();
    await page.waitForFunction(() => {
      const el = document.querySelector('.dl-pr-body'), mid = el.querySelector('[data-point="mid"]');
      return window.readerGlide.started && window.readerGlide.timer !== null &&
        Math.abs(mid.getBoundingClientRect().top - el.getBoundingClientRect().top) <= 2;
    });
    const input = scenario === 'glide-input';
    if (input) {
      await body.hover(); await page.mouse.wheel(0,48);
      await page.waitForFunction(() => {
        const el = document.querySelector('.dl-pr-body');
        return el.getBoundingClientRect().top - el.querySelector('[data-point="mid"]').getBoundingClientRect().top > 8;
      });
    }
    const before = await body.evaluate(el => ({ midOffset:el.getBoundingClientRect().top - el.querySelector('[data-point="mid"]').getBoundingClientRect().top,
      lastTop:el.querySelector('[data-point="last"]').offsetTop, active:!window.readerGlide.cleared && !window.readerGlide.fired }));
    assert.equal(before.active,true,'refresh must begin during an unfinished normal-motion glide');
    await page.evaluate(() => window.__dlApi.updateScene({appState:{scrollX:123,scrollY:234,zoom:{value:.9}}}));
    const chosen = await camera(page), next = structuredClone(first);
    next.title = '滑行换版'; next.steps[0].points[1].text += '前段重排。'.repeat(90);
    next.steps[0].points[2].text += '新版段首';
    await send(next);
    const retained = await page.evaluate(() => !window.readerGlide.cleared);
    assert.equal(retained,true,'revision must retain the running 1520ms fallback');
    const point = input ? 'mid' : 'last', expectedOffset = input ? before.midOffset : 0;
    await page.waitForFunction(({point,expectedOffset}) => {
      const el = document.querySelector('.dl-pr-body'), sec = el.querySelector('[data-point="'+point+'"]');
      return document.querySelector('.dl-pr-card').dataset.point === point &&
        Math.abs(el.getBoundingClientRect().top - sec.getBoundingClientRect().top - expectedOffset) <= 2;
    }, {point,expectedOffset}, {timeout:5000});
    const final = await body.evaluate(el => ({point:document.querySelector('.dl-pr-card').dataset.point,
      lastTop:el.querySelector('[data-point="last"]').offsetTop, timer:window.readerGlide.timer}));
    assert.notEqual(final.lastTop,before.lastTop,'the destination section actually moved');
    if (!input) { await cameraSettled(page); assert.deepEqual(await camera(page),chosen); }
    console.log('READER_GLIDE ' + JSON.stringify({scenario,before,retained,final}));
  }
  assert.deepEqual(errors,[]);
  console.log('PASS reader browser / ' + scenario);
}

async function saveFailure(page, scenario, error) {
  const dir = process.env.READER_FAILURE_DIR || await mkdtemp(join(tmpdir(), 'reader-runtime-failure-'));
  await mkdir(dir, { recursive: true });
  const prefix = join(dir, 'fail-' + scenario);
  const report = { scenario, at: new Date().toISOString(), error: error.stack ?? String(error), viewport: page.viewportSize() };
  try {
    report.dom = await page.evaluate(() => ({
      width: innerWidth, height: innerHeight, compact: matchMedia('(width < 700px), (height < 520px)').matches,
      buttons: [...document.querySelectorAll('.dl-toc-fab, .dl-pr-toc-btn, .dl-overview-toc')].map(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { className: button.className, text: button.textContent.trim(), controls: button.getAttribute('aria-controls'),
          expanded: button.getAttribute('aria-expanded'), visible: !!(width && height) && getComputedStyle(button).visibility === 'visible',
          rect: { x, y, width, height } };
      }),
      panels: [...document.querySelectorAll('#dl-popup-toc, #dl-toc-panel')].map(panel => panel.id),
      frameCount: window.__dlFrames?.count ?? null, flow: document.querySelector('.canvas-wrap')?.dataset.edgeFlow ?? null,
    }));
  } catch (cause) { report.domError = String(cause); }
  try { await page.screenshot({ path: prefix + '.png', timeout: 10_000 }); }
  catch (cause) { report.screenshotError = String(cause); }
  await writeFile(prefix + '.json', JSON.stringify(report, null, 2) + '\n');
  console.error('READER_FAILURE ' + prefix + '.json');
}

const cases = process.argv.slice(2);
assert.ok(cases.every(c => ['plan','glide','glide-input'].includes(c)));
const temp = await mkdtemp(join(tmpdir(),'reader-runtime-'));
process.env.VITE_TURING_MODE = 'stream';
let server, browser;
try {
  server = await createServer({configLoader:'runner',envDir:temp,cacheDir:join(temp,'vite-cache'),
    server:{host:'127.0.0.1',port:await freePort(),strictPort:true}});
  await server.listen(); browser = await chromium.launch();
  for (const scenario of cases.length ? cases : ['plan','glide','glide-input']) {
    const page = await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900},reducedMotion:'no-preference'});
    try { await exercise(page,server.resolvedUrls.local[0],scenario); }
    catch (error) {
      await saveFailure(page, scenario, error).catch(cause => console.error('Cannot save reader failure', cause));
      throw error;
    } finally { await page.close(); }
  }
} finally { await browser?.close(); await server?.close(); await rm(temp,{recursive:true,force:true}); }
