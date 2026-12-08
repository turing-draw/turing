import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The parent runs this test under timeout 60s. Diagnostics can observe that deadline but never own it.
const limit = 128;
const fontMessage = 'step-analysis-fonts ';
function pathOf(request) {
  const url = new URL(request.url());
  if (request.resourceType() !== 'font' && !/\.(?:woff2?|ttf|otf)$/i.test(url.pathname)) return null;
  return ['http:','https:'].includes(url.protocol) ? url.pathname.slice(0,512) : url.protocol;
}
export function stepAnalysisProgress(out = process.env.FONT_TRACE_OUT || process.env.OUT || process.env.VERIFY_LOG_DIR) {
  const sinceStart = () => Math.round(performance.now());
  let phase = 'startup', active = null, page = null, sampling = null, closed = false;
  const views = [];
  function publish(reason) {
    const report = { reason, atMs:sinceStart(), phase, viewport:active?.viewport ?? null, views };
    try {
      if (out) {
        mkdirSync(out, { recursive:true });
        writeFileSync(join(out,'step-analysis-'+reason+'.json'), JSON.stringify(report,null,2)+'\n');
      } else if (reason !== 'finished') console.error('STEP_ANALYSIS '+JSON.stringify(report));
    } catch (error) { console.error('step-analysis evidence:', error.message); }
  }
  const timer = setTimeout(() => {
    publish('before-deadline'); // Durable even if the renderer never answers the next read.
    const view = active;
    if (!view || !page) return;
    const stage = phase;
    let open = true;
    const finish = value => {
      if (!open || closed) return;
      open = false; clearTimeout(sampling);
      view.fontSample = { stage, ...value }; publish('font-sample');
    };
    sampling = setTimeout(() => finish({ status:'renderer-unresponsive' }), 800).unref();
    void page.evaluate(() => ({ status:document.fonts.status, faces:[...document.fonts]
      .filter(face => face.status === 'loading' || face.status === 'error').slice(0,64)
      .map(face => ({ family:face.family, status:face.status })) }))
      .then(finish,error => finish({ status:'read-failed', error:error.message }));
  }, Math.max(0,55000-performance.now())).unref();

  return {
    stage(value) {
      phase = value;
      if (active && active.stages.length < limit) active.stages.push({ atMs:sinceStart(), phase });
    },
    viewport(viewport) {
      page = null;
      active = { viewport, stages:[], requests:[], events:[], droppedRequests:0, droppedEvents:0 };
      views.push(active); this.stage('open-page');
    },
    async watch(newPage) {
      page = newPage;
      const view = active, pending = new Map();
      newPage.on('request', request => {
        const path = pathOf(request);
        if (!path) return;
        if (view.requests.length === limit) {
          // Prefer pending/failed fonts, even when many subsets already completed.
          const completed = view.requests.findIndex(row => row.status === 'finished');
          view.droppedRequests++;
          if (completed < 0) return;
          view.requests.splice(completed, 1);
        }
        const row = { path, startMs:sinceStart(), endMs:null, status:'pending' };
        view.requests.push(row); pending.set(request,row);
      });
      newPage.on('response', response => {
        const row = pending.get(response.request());
        if (row) row.httpStatus = response.status();
      });
      function end(request, failed) {
        const row = pending.get(request);
        if (!row) return;
        row.endMs = sinceStart(); row.status = failed || row.httpStatus >= 400 ? 'failed' : 'finished';
        if (failed) row.error = request.failure()?.errorText;
        pending.delete(request);
      }
      newPage.on('requestfinished', r => end(r,false));
      newPage.on('requestfailed', r => end(r,true));
      newPage.on('console', message => {
        const text = message.text();
        if (!text.startsWith(fontMessage)) return;
        if (view.events.length >= limit) { view.droppedEvents++; return; }
        try { view.events.push({ atMs:sinceStart(), ...JSON.parse(text.slice(fontMessage.length)) }); } catch { /* optional evidence */ }
      });
      await newPage.addInitScript(() => {
        for (const type of ['loading','loadingdone','loadingerror']) document.fonts.addEventListener(type, event => {
          console.debug('step-analysis-fonts '+JSON.stringify({ type, status:document.fonts.status,
            faces:Array.from(event.fontfaces ?? []).slice(0,64).map(f => ({family:f.family,status:f.status})) }));
        });
      });
    },
    failed() { publish('failure'); },
    finish() { closed = true; clearTimeout(timer); clearTimeout(sampling); publish('finished'); },
  };
}
