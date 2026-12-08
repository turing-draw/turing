import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const reported = new WeakSet();
const runTag = Date.now()+'-'+process.pid;

function inspectCandidates(ids, elements, camera, safe) {
  const result = [];
  for (const id of ids) {
    const subjects = elements.filter(e => !e.isDeleted && !e.customData?.dlDecor && !e.customData?.dlModuleChip &&
      (e.id === id || e.containerId === id || e.customData?.dlOwner === id));
    if (!subjects.length) result.push({ id, bounds:null, excluded:['missing'] });
    if (subjects.length && !subjects.some(e=>e.type==='text' && e.containerId===id && !e.customData?.dlCodeName)) {
      result.push({ id, bounds:null, excluded:['no-label'] });
    }
    for (const e of subjects) {
      const points = (e.points ?? [[0,0],[e.width,e.height]]).map(([x,y]) =>
        [(e.x+x+camera.scrollX)*camera.zoom, (e.y+y+camera.scrollY)*camera.zoom]);
      const xs = points.map(p=>p[0]), ys = points.map(p=>p[1]);
      const bounds = { left:Math.min(...xs), right:Math.max(...xs), top:Math.min(...ys), bottom:Math.max(...ys) };
      const fontSize = e.type === 'text' && !e.customData?.dlCodeName ? e.fontSize : null;
      const px = fontSize == null ? null : fontSize * camera.zoom;
      const excluded = [];
      if (bounds.left < safe.left-1 || bounds.right > safe.right+1 || bounds.top < safe.top-1 || bounds.bottom > safe.bottom+1) excluded.push('outside-safe');
      if (px != null && px < 12-1e-6) excluded.push('font<12');
      if (e.opacity != null && e.opacity !== 100) excluded.push('not-highlighted');
      result.push({ id, element:e.id, type:e.type, bounds, fontSize, px, opacity:e.opacity, excluded });
    }
  }
  return result;
}

// Called only in catch. Preserve the original assertion even if evidence or its destination is unavailable.
export function frameFailure(error, out, spec, describe) {
  try {
    const { elements, camera, safe, ids, candidates, expectedCamera, ...context } = describe();
    const delta = expectedCamera && Object.fromEntries(Object.keys(expectedCamera).map(k=>[k,camera[k]-expectedCamera[k]]));
    const record = { spec, ...context, message:error.message, actual:error.actual, expected:error.expected,
      camera, expectedCamera, delta, zoom:camera?.zoom ?? camera?.z ?? context.zoom, safe, ids,
      candidates:candidates ?? inspectCandidates(ids, elements, camera, safe) };
    const dir = out || process.env.E2E_OUT || process.env.OUT || '../review/e2e';
    mkdirSync(dir, {recursive:true});
    const file = [spec,context.viewport.width+'x'+context.viewport.height,context.theme,context.direction,runTag,'first-failure'].filter(Boolean).join('-')+'.json';
    writeFileSync(join(dir,file), JSON.stringify(record,null,2)+'\n', {flag:'wx'});
    reported.add(error);
  } catch (diagnosticError) {
    if (diagnosticError.code !== 'EEXIST') console.error('frame evidence:', diagnosticError.message);
  }
  return error;
}

// Identity/navigation checks can fail before a geometry assertion has a sample.
// Mark a post-failure read explicitly; it cannot substitute for the measured camera in a comparison.
export async function navigationFailure(error, page, meta) {
  if (reported.has(error) || error.code !== 'ERR_ASSERTION') return error;
  let deadline;
  try {
    const measurement = await Promise.race([page.evaluate(ids => {
      const s=window.__dlApi.getAppState(), i=window.__dlViewInsets, f=window.__dlFrames;
      const idsNow=ids.length ? ids : (window.__dlDeckFocus ?? []);
      const card=document.querySelector('.dl-pr-card');
      return { ids:idsNow, displayedStep:card?.dataset.step, displayedPoint:card?.dataset.point,
        displayedFrame:f && {index:f.index,count:f.count,label:f.label},
        safe:{left:28+i.left,right:s.width-i.right-28,top:Math.max(84,i.top),bottom:s.height-Math.max(28,i.bottom)},
        camera:{scrollX:s.scrollX,scrollY:s.scrollY,zoom:s.zoom.value},
        elements:window.__dlApi.getSceneElements().filter(e=>idsNow.includes(e.id)||idsNow.includes(e.containerId)||idsNow.includes(e.customData?.dlOwner)) };
    },meta.ids), new Promise((_,reject)=>{
      deadline=setTimeout(()=>reject(new Error('现场页无响应')),800);
    })]);
    return frameFailure(error,meta.out,meta.spec,()=>({...meta,out:undefined,...measurement,source:'after-navigation-assertion'}));
  } catch (diagnosticError) {
    return frameFailure(error,meta.out,meta.spec,()=>({...meta,out:undefined,candidates:[],captureError:diagnosticError.message}));
  } finally { clearTimeout(deadline); }
}

// A reverse/reselect comparison has one camera read. Collect scene details in that read only on mismatch.
export async function assertReturnCamera(page, expected, message, meta) {
  const sample = await page.evaluate(({expected, ids}) => {
    const s = window.__dlApi.getAppState();
    const camera = 'x' in expected ? {x:s.scrollX,y:s.scrollY,z:s.zoom.value} : {scrollX:s.scrollX,scrollY:s.scrollY,zoom:s.zoom.value};
    if (Object.keys(expected).every(k=>Object.is(camera[k],expected[k]))) return { camera };
    try {
      const i = window.__dlViewInsets;
      const safe = {left:28+i.left,right:s.width-i.right-28,top:Math.max(84,i.top),bottom:s.height-Math.max(28,i.bottom)};
      const elements = window.__dlApi.getSceneElements().filter(e=>ids.includes(e.id)||ids.includes(e.containerId)||ids.includes(e.customData?.dlOwner));
      return { camera, safe, elements };
    } catch { return {camera}; }
  }, {expected, ids:meta.ids});
  try { assert.deepEqual(sample.camera, expected, message); }
  catch (error) {
    throw frameFailure(error, meta.out, meta.spec, () => {
      const c = sample.camera;
      const canonical = 'x' in c ? {scrollX:c.x,scrollY:c.y,zoom:c.z} : c;
      return {...meta, out:undefined, camera:c, expectedCamera:expected, safe:sample.safe,
        candidates:inspectCandidates(meta.ids,sample.elements ?? [],canonical,sample.safe)};
    });
  }
}
