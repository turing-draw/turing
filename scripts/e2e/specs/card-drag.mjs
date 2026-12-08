import { stepItemNeighbors } from '../../../src/lib/learningNav.mjs';
import { choosePlacement, legalPan, observeEntry, overlaps, readPlacement } from '../card-drag-placement.mjs';
import { saveDeckFailure } from '../deck-failure.mjs';
import assert from 'node:assert/strict';
import { cameraSettled, waitNarration, uiSettled } from '../helpers.mjs';

export const name = 'card-drag';
export const tier = 'fast';
export const timeoutMs = 90000;

// 从 popup-scroll-restore 拆出（11-11 20:45 临时拖动卡片）：拖动头部移动卡片、同一步切子点留在原处、
// 镜头避开拖到的位置（强制遮挡）、限制在视口内、切步后恢复自动定位。
const settle = page => uiSettled(page, '.dl-pr-card, .dl-pr-body');

export async function run(h) {
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await h.openPage({ viewport, touch });
    const witness = { viewport };
    try { await checkDrag(h,page,label,viewport,touch,witness); }
    catch (error) {
      try {
        witness.atFailure = await page.evaluate(() => {
          const c=document.querySelector('.dl-pr-card'), r=c?.getBoundingClientRect();
          return { step:c?.dataset.step, point:c?.dataset.point, card:r?.toJSON(), covered:window.__dlDeckOwn ?? null };
        });
      } catch (readError) { witness.readError=readError.message; }
      await saveDeckFailure(name,label,error,witness,page);
      throw error;
    }
    await page.close();
  }
}

async function checkDrag(h,page,label,viewport,touch,witness) {
  // 和拆分前一样用拉宽的卡片（旧版本存下的近满屏宽度，读取时夹到 60%）：卡片宽时取景的避让不够，只能靠镜头平移避开拖到的卡片。
  await page.waitForSelector('.dl-pr-bar');
  await page.evaluate(w => localStorage.setItem('turing-pr-card-size', JSON.stringify({ width: w, height: 500 })), viewport.width - 28);
  await page.reload(); await page.waitForSelector('.dl-pr-bar');
  await page.waitForSelector('.dl-pr-bar');
  await page.locator('.canvas-wrap').focus();
  for (let i = 0; i < 12 && await page.locator('.dl-pr-sec').count() < 3; i++) {
    await page.keyboard.press('ArrowRight'); await uiSettled(page);
    if (await page.locator('.dl-pr-sec').count() >= 3) break;
    await page.keyboard.press('ArrowDown'); await uiSettled(page);
  }
  const n = await page.locator('.dl-pr-sec').count();
  assert.ok(n >= 3, `${label}: 找到至少 3 个子点的步（${n}）`);
  await cameraSettled(page); await waitNarration(page); await settle(page);
  const covered = () => page.evaluate(lesson => {
    const api = window.__dlApi, st = api.getAppState(), z = Number(st.zoom.value), card = document.querySelector('.dl-pr-card'), cr = card.getBoundingClientRect();
    const wr = document.querySelector('.canvas-wrap').getBoundingClientRect();
    const pt = lesson.steps.find(x => x.id === Number(card.dataset.step))?.points?.find(x => x.id === card.dataset.point);
    const ids = new Set(window.__dlDeckFocus ?? pt?.focus ?? []), els = api.getSceneElements().filter(e => !e.isDeleted && ids.has(e.id));
    if (!els.length) return null;
    const x0 = Math.min(...els.map(e => e.x)), y0 = Math.min(...els.map(e => e.y)), x1 = Math.max(...els.map(e => e.x + e.width)), y1 = Math.max(...els.map(e => e.y + e.height));
    const r = { l: (x0 + st.scrollX) * z + wr.left, t: (y0 + st.scrollY) * z + wr.top, r: (x1 + st.scrollX) * z + wr.left, b: (y1 + st.scrollY) * z + wr.top };
    const big = r.r - r.l > wr.width * 0.6 || r.b - r.t > wr.height * 0.6 || r.l < wr.left || r.t < wr.top || r.r > wr.right || r.b > wr.bottom;
    // 用应用自己避让时用的高亮投影（相对画布）判断，再换成屏幕坐标和卡片比。
    const own = window.__dlDeckOwn;
    if (own) { const o = { l: own.x + wr.left, t: own.y + wr.top, r: own.x + own.width + wr.left, b: own.y + own.height + wr.top };
      const ob = own.width > wr.width * 0.6 || own.height > wr.height * 0.6 || o.l < wr.left || o.t < wr.top || o.r > wr.right || o.b > wr.bottom;
      // 证明当前场景确实留有可平移的空间。
      const room = own.width <= cr.left - wr.left - 24 || own.width <= wr.right - cr.right - 24 || own.height <= cr.top - wr.top - 80 || own.height <= wr.bottom - cr.bottom - 96;
      return { hit: !(o.r <= cr.left + 4 || o.l >= cr.right - 4 || o.b <= cr.top + 4 || o.t >= cr.bottom - 4), big: ob || !room, room, point: card.dataset.point,
        step:Number(card.dataset.step), camera:{scrollX:st.scrollX,scrollY:st.scrollY,zoom:z,left:wr.left,top:wr.top}, cx: (o.l + o.r) / 2, cy: (o.t + o.b) / 2, l: o.l, w: own.width, h: own.height }; }
    return { hit: !(r.r <= cr.left + 4 || r.l >= cr.right - 4 || r.b <= cr.top + 4 || r.t >= cr.bottom - 4), big, point: card.dataset.point, cx: (r.l + r.r) / 2, cy: (r.t + r.b) / 2 };
  }, h.fixture.lesson);
  // 临时拖动卡片头部（桌面鼠标、iPad 触摸）：限制在视口内；同一步切子点留在原处；拖动不算点空白关闭；切步后恢复自动定位。
  const cardBox = () => page.locator('.dl-pr-card').evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), dragged: el.dataset.dragged }; });
  const dragHead = async (dx, dy) => {
    const hb = await page.locator('.dl-pr-heading').boundingBox(), x0 = hb.x + 20, y0 = hb.y + hb.height / 2;
    if (touch) {
      const cdp = await page.context().newCDPSession(page), pts = k => [{ x: x0 + dx * k, y: y0 + dy * k, id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(0) });
      for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(k / 8) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await cdp.detach();
    } else { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x0 + dx, y0 + dy, { steps: 8 }); await page.mouse.up(); }
    await uiSettled(page);
  };
  await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowRight'); await page.waitForFunction(() => document.querySelectorAll('.dl-pr-sec').length >= 3, null, { timeout: 8000 }).catch(() => {});
  await cameraSettled(page); await uiSettled(page);
  const d0 = await cardBox();
  // 往有空位的一侧拖 260px（卡片自动定位随字体/取景而变，CI 上可能离左边不到 260px，往左会被视口夹住）。
  const dx = d0.x - 260 >= 8 ? -260 : 260;
  assert.ok(dx < 0 || d0.x + d0.w + 260 <= viewport.width - 8, `${label}: 卡片两侧都没有 260px 空位（${JSON.stringify(d0)}）`);
  await dragHead(dx, 40);
  const d1 = await cardBox();
  assert.ok(await page.locator('.dl-pr-card').isVisible() && d1.dragged === 'true' && Math.abs(d1.x - (d0.x + dx)) <= 3 && Math.abs(d1.y - (d0.y + 40)) <= 3, `${label}: 拖动卡片头部移动卡片、卡片不关闭（${JSON.stringify([d0, d1])}）`);
  const press = async key => { await page.keyboard.press(key); await cameraSettled(page); await cameraSettled(page); };
  await page.locator('.canvas-wrap').focus();
  let entry = await observeEntry(page, async () => { await press('ArrowDown'); await uiSettled(page); });
  const d2 = await cardBox();
  assert.ok(d2.x === d1.x && d2.y === d1.y, `${label}: 拖动后同一步切子点卡片留在拖到的位置（${JSON.stringify([d1, d2])}）`);

  const tried = witness.tried = [];
  let target, hl, site;
  for (let k=0; k<7; k++) {
    hl = await covered();
    site = await page.evaluate(readPlacement);
    if (hl && entry.current?.point===hl.point && entry.primary?.step===hl.step
      && hl.w<=480 && hl.h<=420 && hl.l>=0 && hl.l+hl.w<=viewport.width) {
      target = choosePlacement(entry.current.own,entry.primary.own,site.card,site.view);
    }
    tried.push({point:hl?.point, entry, site, target});
    if (target) break;
    const position = await page.locator('.dl-pr-card').evaluate(el => ({step:Number(el.dataset.step), point:el.dataset.point}));
    if (!stepItemNeighbors(h.fixture.lesson.steps,position.step,position.point).next) break;
    entry = await observeEntry(page, () => press('ArrowDown'));
  }
  assert.ok(target, `${label}: 本步找到一个可强制遮挡且能平移的小高亮`);
  await dragHead(Math.round(target.x-site.card.x), Math.round(target.y-site.card.y));
  const placed = await page.evaluate(readPlacement);
  await page.locator('.canvas-wrap').focus();
  const there = await page.locator('.dl-pr-card').getAttribute('data-point');
  const forced = overlaps(entry.current.own,placed.card) && overlaps(entry.primary.own,placed.card);
  const preflight = legalPan(entry.primary.own,placed.card,placed.view);
  Object.assign(witness,{point:there, highlight:hl, initial:entry, placed, forced, preflight});
  assert.equal(there,hl.point,'拖动后仍在原子点');
  assert.ok(forced,'原子点高亮与拖到的位置必须实际重叠');
  assert.ok(preflight && legalPan(entry.current.own,placed.card,placed.view),'实际放置没有合法平移余量');

  const {next,previous} = stepItemNeighbors(h.fixture.lesson.steps,hl.step,there);
  const neighbor = next ?? previous;
  assert.ok(neighbor && neighbor.pointId!==there,'强制遮挡的子点必须有可往返的邻居');
  const keys = next ? ['ArrowDown','ArrowUp'] : ['ArrowUp','ArrowDown'];
  Object.assign(witness,{neighbor:neighbor.pointId,keys});
  await press(keys[0]);
  witness.departed = await page.locator('.dl-pr-card').getAttribute('data-point');
  assert.equal(witness.departed,neighbor.pointId,'先到本步相邻的子点');
  const returned = await observeEntry(page, () => press(keys[1]));
  const back = await covered(), still = await page.evaluate(readPlacement);
  Object.assign(witness,{returned,back,still});
  assert.deepEqual(still.card,placed.card,`${label}: 拖到高亮上后切子点卡片仍不动`);
  assert.equal(back?.point,there,'返回到强制遮挡的原子点');
  assert.equal(back?.step,hl.step,'返回后仍在原步');
  const primary = returned.primary;
  assert.ok(primary?.point===there && primary.step===hl.step,'本次返回有已确认的取景测量');
  assert.deepEqual(primary.card,placed.card,'返回测量时卡片仍在放置位置');
  const forcedOnReturn = overlaps(primary.own,primary.card);
  assert.ok(forcedOnReturn,'真实返回主取景必须与原地卡片重叠');
  const returnPan = legalPan(primary.own,primary.card,still.view);
  assert.ok(returnPan && back.room && !back.big,'返回的高亮在画布内且卡片旁有避让空间');
  console.log('CARD_DODGE '+JSON.stringify({label,point:there,neighbor:neighbor.pointId,departed:witness.departed,
    returned:back.point,keys,forced,forcedOnReturn,room:back.room,hit:back.hit,preflight,returnPan,source:returned.source,
    view:still.view,initial:entry,primary,final:returned.current}));
  assert.ok(!back.hit,`${label}: 换子点后镜头把当前高亮移到卡片外（拖动后 ${JSON.stringify(back)} 卡片 ${JSON.stringify(still)}）`);
  await dragHead(-5000, -5000);
  const d3 = await cardBox();
  assert.ok(d3.x >= 0 && d3.y >= 0 && d3.x + d3.w <= viewport.width + 1, `${label}: 拖动限制在视口内（${JSON.stringify(d3)}）`);
  assert.ok(d3.x <= 2 && d3.dragged === 'true', `${label}: 拖到最左上角后卡片贴着左边（${JSON.stringify(d3)}）`);
  // 窗口变小会重新放卡片：拖动位置保留并夹在新视口内（用户反馈：拖动只在换步/换图/刷新时恢复）。
  await page.setViewportSize({ width: viewport.width - 120, height: viewport.height - 60 }); await cameraSettled(page);
  const d4 = await cardBox();
  assert.ok(d4.dragged === 'true' && d4.x <= 2 && d4.x + d4.w <= viewport.width - 120 + 1, `${label}: 改窗口后拖动位置保留并限制在视口内（${JSON.stringify(d4)}）`);
  await page.setViewportSize(viewport); await cameraSettled(page);
  await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowRight'); await cameraSettled(page);
  assert.equal((await cardBox()).dragged, 'false', `${label}: 切大步后恢复自动定位`);
  await page.keyboard.press('ArrowLeft'); await cameraSettled(page);
  assert.equal((await cardBox()).dragged, 'false', `${label}: 切回拖动过的那一步也恢复自动定位`);
}
