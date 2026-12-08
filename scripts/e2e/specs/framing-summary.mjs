import { navigationFailure, frameFailure, assertReturnCamera } from '../frame-failure.mjs';
import { revealTocPoint, movePointFrame, pointFrameAtBoundary, frameStatus, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';
import { toDiskSession } from '../../sync-content.mjs';

export const name = 'framing-summary';
export const tier = 'fast';
export const timeoutMs = 180000;
// 17.4 is a five-checkpoint recap; the detailed handoffs belong to steps 5–16.
const milestones = ['station_037', 'station_067', 'station_091', 'station_108', 'station_119'];

export async function run(h) {
  const raw = JSON.parse(await readFile('scripts/fixtures/authored-course.json', 'utf8'));
  const fixture = await sessionResponseWithLayouts(toDiskSession(raw, raw.sessionId));
  fixture.test = true;
  const summary = fixture.lesson.steps.find(step => step.id === 17).points.find(point => point.id === 'point_17_04');
  assert.deepEqual(summary.focus, milestones, '总结应按五里程碑顺序提供局部入口');
  assert.deepEqual(summary.demo, [], '总结不连续播放整张细图');
  const rows = [], out = process.env.SUMMARY_OUT || (process.env.OUT ? `${process.env.OUT}/../summary` : undefined);
  if (out) await mkdir(out, { recursive: true });
  for (const [width, height] of [[1440, 900], [1024, 1366], [1024, 768], [1366, 1024]]) {
    const page = await h.openPage({ fixture, viewport: { width, height }, touch: width !== 1440 });
    const where={out,spec:name,viewport:{width,height},theme:'light',step:17,point:summary.id,frame:1,direction:'forward',ids:milestones};
    try {
      await page.locator('.dl-diagram-tab[data-diagram="module"]').click(); await cameraSettled(page);
      const pick = async () => {

        await revealTocPoint(page, 'point_17_04');
        await page.locator('.dl-toc-sub[data-point="point_17_04"]').click(); await cameraSettled(page);
      };
      await pick();
      // 2026-11-10 批次 1：讲解跟着图走，选链路图上的总结会自动切到链路图。
      assert.equal(await page.evaluate(() => window.__dlDiag.current), 'flow', '选总结自动切到它的链路图');
      await page.locator('.dl-diagram-tab[data-diagram="flow"]').click(); await cameraSettled(page);
      assert.equal((await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(),'17.4','切图不关闭总结讲解');
      const total = +((await frameStatus(page))).match(/^取景 1\/(\d+)$/)[1];
      assert.ok(total >= 1 && total <= milestones.length, '五入口可合屏，但不能膨胀为更长的取景序列');
      assert.equal(await page.locator('button.dl-demo').count(), 0, '总结不能提供全链播放按钮');
      const camera = () => page.evaluate(() => { const s = window.__dlApi.getAppState(); return { x: s.scrollX, y: s.scrollY, z: s.zoom.value }; });
      const frames = []; let covered = 0, last;
      const labels = milestones.map(id=>fixture.lesson.nodes.find(node=>node.id===id).label.split(/\\n|\n/)[0]);
      const meta = (index,direction) => ({out,spec:name,viewport:{width,height},theme:'light',step:17,point:summary.id,frame:index+1,index,direction,ids:milestones});
      const fail = (error,data,index) => frameFailure(error,out,name,()=>({...meta(index,'forward'),out:undefined,...data,covered,total}));
      for (let index = 0; index < total; index++) {
        where.frame=index+1;
        assert.equal((await frameStatus(page)), `取景 ${index + 1}/${total}`);
        const data = await page.evaluate(({ids,labels,covered,lastFrame}) => {
          const s = window.__dlApi.getAppState(), z = s.zoom.value, i = window.__dlViewInsets;
          const safe = {left:28+i.left,right:s.width-i.right-28,top:Math.max(84,i.top),bottom:s.height-Math.max(28,i.bottom)};
          const scene = window.__dlApi.getSceneElements();
          const inside = e => (e.points || [[0, 0], [e.width, e.height]]).every(([x, y]) => {
            const sx = (e.x + x + s.scrollX) * z, sy = (e.y + y + s.scrollY) * z;
            return sx >= safe.left - 1 && sx <= safe.right + 1 && sy >= safe.top - 1 && sy <= safe.bottom + 1;
          });
          const targets = ids.map(id => {
            const elements = scene.filter(e => !e.isDeleted && !e.customData?.dlDecor && !e.customData?.dlModuleChip &&
              (e.id === id || e.containerId === id || e.customData?.dlOwner === id));
            const labels = elements.filter(e => e.type === 'text' && e.containerId === id && !e.customData?.dlCodeName);
            return { id, complete: elements.length > 0 && elements.every(inside), labelPx: labels.map(e => e.fontSize * z),
              highlighted: elements.find(e => e.id === id)?.opacity };
          });
          const data = { zoom:z, safe, targets, caption:window.__dlFrames.label };
          const next = targets.slice(covered).filter(t=>t.complete && t.labelPx.length && t.labelPx.every(px=>px>=12-1e-6));
          const ordered = next.every((t,k)=>t.id===ids[covered+k] && t.highlighted===100);
          const titled = next.length && [next[0],next.at(-1)].every(t=>data.caption?.includes(labels[ids.indexOf(t.id)]));
          if (!ordered || !titled || (lastFrame && covered+next.length!==ids.length)) {
            data.camera={scrollX:s.scrollX,scrollY:s.scrollY,zoom:z};
            try { data.elements=scene.filter(e=>ids.includes(e.id)||ids.includes(e.containerId)||ids.includes(e.customData?.dlOwner)); }
            catch { data.elements=[]; data.captureError='target geometry unavailable'; }
          }
          return data;
        }, {ids:milestones,labels,covered,lastFrame:index===total-1});
        last=data;
        const readable = target => target.complete && target.labelPx.length > 0 && target.labelPx.every(px => px >= 12 - 1e-6);
        const next = data.targets.filter((target, position) => position >= covered && readable(target));
        try {
          assert.ok(next.length > 0, `${width}x${height} 第${index + 1}段应新增完整可读的里程碑`);
          assert.deepEqual(next.map(target => target.id), milestones.slice(covered, covered + next.length), '五目标应按叙述顺序出现，不跳过中间入口');
          for (const target of next) assert.equal(target.highlighted, 100, `${target.id} 应保持焦点高亮`);
          for (const target of [next[0], next.at(-1)]) {
            const label = fixture.lesson.nodes.find(node => node.id === target.id).label.split(/\\n|\n/)[0];
            assert.ok(data.caption.includes(label), `第${index + 1}段标题应对应当前入口 ${target.id}`);
          }
        } catch (error) { throw fail(error,data,index); }
        covered += next.length;
        frames.push({ ...data, camera: await camera() });
        if (out) await page.screenshot({ path: `${out}/${width}x${height}-17.4-frame-${index + 1}.png` });
        if (index < total - 1) { await movePointFrame(page, 1); await cameraSettled(page); }
      }
      try { assert.equal(covered, milestones.length, '五里程碑必须全部完整可读，不能漏掉主线入口'); }
      catch (error) { throw fail(error,last,total-1); }
      assert.ok(await pointFrameAtBoundary(page, true), '最后入口是终点');
      for (let index = total - 2; index >= 0; index--) {
        Object.assign(where,{frame:index+1,direction:'reverse'});
        await movePointFrame(page, -1); await cameraSettled(page);
        assert.equal((await frameStatus(page)), `取景 ${index + 1}/${total}`);
        await assertReturnCamera(page, frames[index].camera, '逆向逐段返回应恢复原镜头', meta(index,'reverse'));
      }
      assert.ok(await pointFrameAtBoundary(page, false));
      await movePointFrame(page, 1); await cameraSettled(page);
      Object.assign(where,{frame:1,direction:'reselect'});
      await pick();
      assert.equal((await frameStatus(page)), `取景 1/${total}`, '重新选择总结从第一入口开始');
      await assertReturnCamera(page, frames[0].camera, '重复选择应恢复相同第一入口', meta(0,'reselect'));
      assert.equal(await page.evaluate(() => window.__dlDiag.current), 'flow', '重选总结应保持手选链路图');
      rows.push({ width, height, total: frames.length, frames });
      if (out) await writeFile(`${out}/measurements.json`, JSON.stringify(rows, null, 2) + '\n');
      console.log(`framing-summary ${width}x${height}: five ordered readable checkpoints in ${total} frames; reverse/reselect retained`);
    } catch (error) { throw await navigationFailure(error,page,where); }
    await h.closePage(page);
  }
}
