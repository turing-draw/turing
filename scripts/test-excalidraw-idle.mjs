import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { patchIdleLaser, patchDirectDraw } from './patch-excalidraw-idle.mjs';
import { readdir } from 'node:fs/promises';

for (const mode of ['prod', 'dev']) {
  const source = await readFile(new URL(`../node_modules/@excalidraw/excalidraw/dist/${mode}/index.js`, import.meta.url), 'utf8');
  const patched = patchIdleLaser(source);
  const frame = patched.match(/onFrame\(\)\{this\.updateCollabTrails\(\);return this\.app\.state\.collaborators\.size===0\}/);
  assert.ok(frame, `${mode}: 空协作者时停止循环`);
  assert.match(patched, /componentDidUpdate\([^)]*\)\{if\(this\.state\.collaborators\.size\)this\.animationFrameHandler\.start\(this\.laserTrails\)/, `${mode}: 协作者加入时重新启动`);
  const Probe = new Function(`return class { ${frame[0]} }`)();
  const probe = new Probe(); probe.app = { state: { collaborators: new Map() } };
  let updates = 0; probe.updateCollabTrails = () => { updates++; };
  assert.equal(probe.onFrame(), true);
  probe.app.state.collaborators.set('a', {}); assert.equal(probe.onFrame(), false);
  assert.equal(updates, 2, '保留协作者轨迹更新');
  if (mode === 'dev') {
    const start = patched.indexOf('var AnimationFrameHandler = class {');
    const end = patched.indexOf('\n};', start) + 3;
    assert.ok(start >= 0 && end > start);
    const frames = new Map(); let next = 0;
    const Handler = new Function('__publicField', 'requestAnimationFrame', 'cancelAnimationFrame',
      `${patched.slice(start, end)}; return AnimationFrameHandler;`)(
      (obj, key, value) => { obj[key] = value; },
      fn => { frames.set(++next, fn); return next; }, id => frames.delete(id));
    const scheduler = new Handler();
    const tick = () => { const batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(0)); };
    probe.app.state.collaborators.clear(); scheduler.register(probe, probe.onFrame.bind(probe));
    scheduler.start(probe); tick(); assert.equal(frames.size, 0, '无协作者时没有后续帧');
    probe.app.state.collaborators.set('a', {});
    new Function('if(this.state.collaborators.size)this.animationFrameHandler.start(this.laserTrails);')
      .call({ state: probe.app.state, animationFrameHandler: scheduler, laserTrails: probe });
    assert.equal(frames.size, 1, '加入协作者后重新排帧');
    tick(); assert.equal(frames.size, 1, '协作时继续更新轨迹');
    probe.app.state.collaborators.clear(); tick(); assert.equal(frames.size, 0, '协作者离开后停止');
  }
}
assert.throws(() => patchIdleLaser('different dependency version'), /no longer matches/);
for (const mode of ['prod', 'dev']) {
  const dir = new URL(`../node_modules/@excalidraw/excalidraw/dist/${mode}/`, import.meta.url);
  let hits = 0;
  for (const f of (await readdir(dir)).filter(f => f.endsWith('.js'))) hits += patchDirectDraw(await readFile(new URL(f, dir), 'utf8')).hits;
  assert.equal(hits, 1, `${mode}: 大元素直接画补丁恰好命中一处`);
}
console.log('PASS idle laser / direct draw: no collaborators stop rAF; collaborators resume; local trail untouched');
