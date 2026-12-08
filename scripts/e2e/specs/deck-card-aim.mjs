import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { POINT_LABEL_PX } from '../../../src/lib/pointFraming.ts';
import { projectPopupFocus } from '../../../src/lib/popupPosition.ts';
import { replayAimFit } from '../aim-fit-evidence.mjs';
import { saveDeckFailure } from '../deck-failure.mjs';
import { cameraSettled } from '../helpers.mjs';
import { specFailure } from '../specs.mjs';

// 连续滑动卡片上下切子点：卡片屏幕位置不变，但镜头要把当前子点高亮的框都放到卡片外、屏幕内，
// 指针要对准当前取景主体；最后一个子点的段落要能滚到段首（不露上一子点的结尾）。
// 11-12 19:15：第 2 步 7/7 的派工台分景中 回执台 整个压在卡片下，指针指着空白，正文顶上还有上一子点的尾巴。
export const name = 'deck-card-aim';
export const tier = 'fast';
export const timeoutMs = 120000;

const LONG = '这一段故意写长，保证正文超出卡片高度、需要在卡内滚动。'.repeat(14);
// 夹具第 2 步 7/7 使用合成分景：取景主体 派工台，高亮四个横向铺开的框（并集超过视口 60%）。
function fixture() {
  const f = JSON.parse(readFileSync(new URL('../../fixtures/e2e-lesson.json', import.meta.url), 'utf8'));
  const focus = ['station_008', 'station_009', 'station_010', 'station_011'];
  const nodeIds = new Set(f.lesson.nodes.map(n => n.id)), groupIds = new Set((f.lesson.groups ?? []).map(g => g.id));
  for (const id of groupIds) nodeIds.delete(id);
  for (const step of [...(f.lesson.steps ?? []), ...(f.steps ?? [])]) if (step.id === 2) for (const p of step.points ?? []) {
    // 最后一个子点正文很短（比正文区矮），其余很长：这样没补底部空白时最后一段滚不到顶。
    if (p.id === 'point_02_07') { p.text = '派工台编排三个工序。'; p.focus = focus; p.frames = [{ id: 'dispatch-detail', title: p.title, text: '派工台登记工单、记录回执，再把纸卡送到制作台。', focus, anchor: 'station_008' }]; continue; }
    p.text = `${p.text ?? ''}\n\n${LONG}`;
    // 其余子点也给作者分景：取景主体是第一个节点，测试逐个子点检查指针对准它。
    const anchor = (p.focus ?? []).find(id => nodeIds.has(id));
    if (anchor) p.frames = [{ id: `f_${p.id}`, title: p.title, text: `${p.title}。`, focus: p.focus, anchor }];
  }
  return f;
}

export const measure = (page, collect = false) => page.evaluate(collect => {
  const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value), wrap = document.querySelector('.canvas-wrap').getBoundingClientRect();
  const c = document.querySelector('.dl-pr-card'), cr = c.getBoundingClientRect(), card = { x: cr.left - wrap.left, y: cr.top - wrap.top, w: cr.width, h: cr.height };
  const scene = api.getSceneElements();
  const els = scene.filter(e => !e.isDeleted && !e.customData?.dlDecor);
  const rect = id => { const es = els.filter(e => e.id === id || e.containerId === id); if (!es.length) return null;
    const x0 = Math.min(...es.map(e => e.x)), y0 = Math.min(...es.map(e => e.y)), x1 = Math.max(...es.map(e => e.x + e.width)), y1 = Math.max(...es.map(e => e.y + e.height));
    return { x: (x0 + s.scrollX) * z, y: (y0 + s.scrollY) * z, w: (x1 - x0) * z, h: (y1 - y0) * z }; };
  const inter = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const view = { x: 0, y: 0, w: wrap.width, h: wrap.height };
  const box = id => { const r = rect(id); return r && { id, r, on: inter(r, view) / (r.w * r.h || 1), under: inter(r, card) / (r.w * r.h || 1) }; };
  const body = c.querySelector('.dl-pr-body'), sec = body.querySelector('.dl-pr-sec.on');
  const measured = { count: document.querySelector('.dl-pr-count')?.textContent, point: c.dataset.point, card, side: c.dataset.side, tail: parseFloat(c.style.getPropertyValue('--tail')) || 0,
    focus: window.__dlDeckFocus ?? [], box: Object.fromEntries((window.__dlDeckFocus ?? []).map(id => [id, box(id)]).filter(([, v]) => v)),
    secPoint: sec?.dataset.point ?? null, secOffset: sec ? sec.getBoundingClientRect().top - body.getBoundingClientRect().top : null,
    scrollable: body.scrollHeight > body.clientHeight + 1 };
  if (collect || (measured.point==='point_02_07' && ['station_008','station_009','station_010','station_011'].some(id=>{
    const b=measured.box[id]; return !(b && b.on>=.95 && b.under===0);
  }))) {
    try {
      const ids=['station_008','station_009','station_010','station_011'];
      measured.fitGeometry={
        observed: Object.fromEntries(ids.map(id=>[id,measured.box[id] ?? box(id)])),
        state:{width:s.width,height:s.height,scrollX:s.scrollX,scrollY:s.scrollY,zoom:{value:z},offsetLeft:s.offsetLeft,offsetTop:s.offsetTop},
        wrap:{left:wrap.left,top:wrap.top}, insets:window.__dlViewInsets, aim:window.__dlDeckAim,
        elements:scene.filter(e=>!e.isDeleted && (ids.includes(e.id)||ids.includes(e.containerId)))
          .map(({id,type,containerId,x,y,width,height,points,fontSize,customData})=>
            ({id,type,containerId,x,y,width,height,points,fontSize,customData:{dlDecor:customData?.dlDecor,dlModuleChip:customData?.dlModuleChip}})),
      };
    } catch (error) { measured.captureError=error.message; }
  }
  return measured;
},collect);

function measuredGeometry(m) {
  const {state,wrap,insets,aim,elements,observed}=m.fitGeometry;
  const ids=Object.keys(observed), zoom=state.zoom.value;
  const fonts=elements.filter(e=>e.type==='text' && ids.includes(e.containerId) && e.fontSize>0)
    .map(e=>({id:e.id,owner:e.containerId,fontSize:e.fontSize,px:e.fontSize*zoom}));
  const minZoom=Math.min(zoom,Math.max(.3,...fonts.map(f=>POINT_LABEL_PX/f.fontSize)));
  const camera={scrollX:state.scrollX,scrollY:state.scrollY,zoom};
  const view={width:state.width,height:state.height,left:28+insets.left,right:28+insets.right,top:Math.max(84,insets.top),bottom:Math.max(28,insets.bottom)};
  const card={x:m.card.x,y:m.card.y,width:m.card.w,height:m.card.h};
  const boxes=ids.flatMap(id=>{const r=projectPopupFocus(elements,[id],state,wrap);return r ? [{id,...r}] : [];});
  return {card,observed,camera,aim,insets,view,boxes,fonts,labelFloorPx:POINT_LABEL_PX,minZoom};
}
function explainFit(m) {
  const geometry = measuredGeometry(m);
  const {boxes,card,view,camera,minZoom,observed} = geometry;
  const valid = boxes.length===Object.keys(observed).length;
  return {...geometry, replay:valid ? replayAimFit(boxes,card,view,camera,minZoom) : null,
    lowFloorComparison:valid ? replayAimFit(boxes,card,view,camera,.3) : null};
}
async function settle(page, point) {
  await page.waitForFunction(p => window.__dlDeckAim?.point === p, point, { timeout: 8000 });
  await cameraSettled(page);
}
// 指针尖：卡片哪条边、沿边多少。
const tip = m => m.side === 'right' ? { x: m.card.x, y: m.card.y + m.tail } : m.side === 'left' ? { x: m.card.x + m.card.w, y: m.card.y + m.tail }
  : m.side === 'bottom' ? { x: m.card.x + m.tail, y: m.card.y } : m.side === 'top' ? { x: m.card.x + m.tail, y: m.card.y + m.card.h } : null;
function pointsAt(m, a) {
  const t = tip(m); if (!t || !a) return false;
  const across = m.side === 'right' ? a.x + a.w <= m.card.x + 1 : m.side === 'left' ? a.x >= m.card.x + m.card.w - 1 : m.side === 'bottom' ? a.y + a.h <= m.card.y + 1 : a.y >= m.card.y + m.card.h - 1;
  const [lo, hi, v, min, max] = m.side === 'right' || m.side === 'left' ? [a.y, a.y + a.h, t.y, m.card.y + 22, m.card.y + m.card.h - 22] : [a.x, a.x + a.w, t.x, m.card.x + 22, m.card.x + m.card.w - 22];
  // 主体和尖能到的范围有重叠时尖必须落在主体上；没重叠时尖顶到离主体最近的一端。
  const ok = Math.max(lo, min) <= Math.min(hi, max) ? v >= Math.max(lo, min) - 2 && v <= Math.min(hi, max) + 2 : Math.abs(v - (hi < min ? min : max)) <= 2;
  return across && ok;
}

function checkCardAndPointer(label, m, start, anchorId, lastPointCheck) {
  const check = lastPointCheck ?? ((_id, value, message) => assert.ok(value, message));
  check('card', Math.abs(m.card.x - start.card.x) <= 2 && Math.abs(m.card.y - start.card.y) <= 2 && Math.abs(m.card.w - start.card.w) <= 2 && Math.abs(m.card.h - start.card.h) <= 2,
    `${label}: ${m.count} 卡片位置和尺寸不变（${JSON.stringify(start.card)} → ${JSON.stringify(m.card)}）`);
  const anchor = anchorId && m.box[anchorId]?.r;
  // 中途子点沿用可选锚点；末点的固定主体缺失时，指针不能记为通过。
  if (anchor || lastPointCheck) check('pointer', pointsAt(m, anchor), `${label}: ${m.count} 指针对准取景主体 ${anchorId}（side=${m.side} tail=${m.tail} card=${JSON.stringify(m.card)} anchor=${JSON.stringify(anchor)}）`);
}

export function assertLastPointAim(label, m, start, anchorId) {
  const assertions = [];
  let firstFailure;
  function check(id, value, message) {
    try {
      assert.ok(value, message);
      assertions.push({ id, status: 'pass' });
    } catch (error) {
      firstFailure ??= error;
      assertions.push({ id, status: 'fail', ...specFailure(error) });
    }
  }

  checkCardAndPointer(label, m, start, anchorId, check);
  const targetIds = ['station_008', 'station_009', 'station_010', 'station_011'];
  for (const id of targetIds) {
    const b = m.box[id];
    check(id, b && b.on >= 0.95 && b.under === 0, `${label}: 7/7 高亮框 ${id} 在画面里且不在卡片下（${JSON.stringify(b)}）`);
  }
  check('scrollable', m.scrollable, `${label}: 正文超出卡片（夹具够长）`);
  check('secOffset', m.point === 'point_02_07' && m.secPoint === m.point && Number.isFinite(m.secOffset) && Math.abs(m.secOffset) <= 2,
    `${label}: 最后一个子点段首对齐正文顶（卡片 ${m.point}，活动段 ${m.secPoint}，偏 ${m.secOffset}px）`);
  if (firstFailure) {
    firstFailure.assertions = assertions;
    throw firstFailure;
  }
  if (label === 'desktop') {
    const {view,camera,fonts} = measuredGeometry(m);
    const targets = targetIds.map(id => m.box[id])
      .map(({id,r,on,under}) => ({id,r,on,under,labelPx:fonts.filter(f => f.owner===id).map(f => f.px)}));
    console.log('AIM_VISIBLE '+JSON.stringify({label,point:m.point,card:m.card,camera,view,targets}));
    for (const {id,r,labelPx} of targets) {
      assert.ok(labelPx.length && labelPx.every(px => px>=POINT_LABEL_PX), id+' 标签至少 12 CSS px');
      assert.ok(r.x>=view.left && r.x+r.w<=view.width-view.right && r.y>=view.top && r.y+r.h<=view.height-view.bottom,
        id+' 在 cameraViewport 安全区内');
    }
  }
  return assertions;
}

export async function run(h) {
  const f = fixture();
  const anchors = Object.fromEntries(f.lesson.steps.find(s => s.id === 2).points.map(p => [p.id, p.frames?.[0]?.anchor]));
  let ipadAssertions;
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await h.openPage({ viewport, touch, fixture: f });
    let last;
    try {
      await page.waitForSelector('.dl-pr-bar');
      await page.locator('.dl-pr-dot[data-step="2"]').click();
      await page.waitForFunction(() => / 1\//.test(document.querySelector('.dl-pr-count')?.textContent ?? ''), null, { timeout: 8000 });
      await page.locator('.canvas-wrap').focus();
      const first = await page.evaluate(() => document.querySelector('.dl-pr-card').dataset.point);
      await settle(page, first);
      const start = await measure(page);
      last = start;
      const ids = await page.evaluate(() => [...document.querySelectorAll('.dl-pr-sec')].map(s => s.dataset.point));
      assert.ok(ids.length >= 7 && ids.at(-1) === 'point_02_07', `${label}: 第 2 步有 7 个子点（${ids}）`);
      for (let i = 1; i < ids.length; i++) {
        await page.keyboard.press('ArrowDown'); await settle(page, ids[i]);
        const desktopAim = label==='desktop' && ids[i]==='point_02_07';
        const m = await measure(page, desktopAim);
        last = m;
        const anchorId = anchors[ids[i]];
        if (ids[i] === 'point_02_07') {
          const assertions = assertLastPointAim(label, m, start, anchorId);
          if (label === 'ipad') ipadAssertions = assertions;
        } else {
          checkCardAndPointer(label, m, start, anchorId);
        }
      }
    } catch (error) {
      const details={viewport,point:last?.point,assertedCard:last?.card,assertedBoxes:last?.box,
        scrollable:last?.scrollable,secPoint:last?.secPoint,secOffset:last?.secOffset,assertions:error.assertions};
      try {
        const sample=last?.fitGeometry ? last : await measure(page,true);
        details.geometrySource=sample===last ? 'assertion-read' : 'after-failure';
        details.geometry=explainFit(sample);
      } catch (captureError) { details.captureError=captureError.message; }
      await saveDeckFailure(name,label,error,details);
      throw error;
    }
    await h.closePage(page);
  }
  return { assertions: ipadAssertions };
}
