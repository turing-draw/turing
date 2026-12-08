// 连续滑动避让平移：镜头被别人移动/新平移即中止；实时更新保留镜头时不平移。
import assert from 'node:assert/strict';
import { deckPanCamera, deckPanAllowed, cancelDeckPan, deckPanOut, deckFitBoxes, deckMoveCamera } from '../src/lib/deckPan.ts';
const fake = () => { const st = { scrollX: 0, scrollY: 0, zoom: { value: 1 } }; return { st, getAppState: () => ({ ...st }), updateScene: ({ appState }) => Object.assign(st, appState) }; };
const runner = () => { let q = [], t = 0; return { raf: cb => q.push(cb), now: () => t, tick(ms) { t += ms; const cur = q; q = []; cur.forEach(cb => cb()); }, get pending() { return q.length; } }; };
{ const api = fake(), r = runner(); deckPanCamera(api, { dx: 100, dy: 0 }, { reduceMotion: false, raf: r.raf, now: r.now });
  for (let i = 0; i < 20 && r.pending; i++) r.tick(30);
  assert.equal(Math.round(api.st.scrollX), 100, '无人干预时平移到目标'); console.log('PASS pan reaches target'); }
{ const api = fake(), r = runner(); deckPanCamera(api, { dx: 100, dy: 0 }, { reduceMotion: false, raf: r.raf, now: r.now });
  r.tick(30); r.tick(30); api.st.scrollX = -500;
  for (let i = 0; i < 20 && r.pending; i++) r.tick(30);
  assert.equal(api.st.scrollX, -500, '镜头被别人移动后平移立即停止，不拉回'); console.log('PASS external camera move cancels pan'); }
{ const api = fake(), r = runner(); deckPanCamera(api, { dx: 100, dy: 0 }, { reduceMotion: false, raf: r.raf, now: r.now });
  r.tick(30); const at = api.st.scrollX; cancelDeckPan(api);
  for (let i = 0; i < 20 && r.pending; i++) r.tick(30);
  assert.equal(api.st.scrollX, at, 'cancelDeckPan 后不再移动'); console.log('PASS cancelDeckPan stops pan'); }
{
  const api = fake(), r = runner();
  deckPanCamera(api, { dx: 120, dy: 60 }, { raf: r.raf, now: r.now });
  r.tick(32);
  const before = [api.st.scrollX, api.st.scrollY];
  api.st.zoom = { value: 1.2 };
  r.tick(32);
  assert.deepEqual([api.st.scrollX, api.st.scrollY], before, '只缩放时也要终止旧平移');
}
{
  const a = fake(), b = fake(), r = runner(), options = { raf: r.raf, now: r.now };
  deckPanCamera(a, { dx: 100, dy: 0 }, options);
  deckMoveCamera(b, { scrollX: 20, scrollY: 5, zoom: 1.2 }, options);
  cancelDeckPan(b);
  r.tick(400);
  assert.equal(a.st.scrollX, 100, '另一画布发命令或取消不应截断本画布');
  assert.equal(b.st.scrollX, 0);
}
{ const api = fake(); deckPanCamera(api, { dx: 50, dy: 20 }, { reduceMotion: true });
  assert.deepEqual([api.st.scrollX, api.st.scrollY], [50, 20], '减少动态效果直接到位'); console.log('PASS reduced motion jumps'); }
{ const L = {}; assert.equal(deckPanAllowed({ preserveCamera: false, visitLesson: L, lesson: L }), true);
  assert.equal(deckPanAllowed({ preserveCamera: true, visitLesson: L, lesson: L }), false, '实时更新保留镜头时不平移');
  assert.equal(deckPanAllowed({ preserveCamera: false, visitLesson: L, lesson: {} }), false, '本次进入子点后内容被替换也不平移'); console.log('PASS live update keeps camera'); }
{ const v = { width: 1440, height: 900, top: 63, bottom: 80 };
  assert.deepEqual(deckPanOut({ x: 600, y: 200, width: 500, height: 400 }, { x: 650, y: 300, width: 200, height: 150 }, v), { dx: -266, dy: 0 }, '取最短方向');
  assert.equal(deckPanOut({ x: 0, y: 0, width: 1440, height: 900 }, { x: 100, y: 100, width: 100, height: 100 }, v), null, '四周放不下返回 null'); console.log('PASS deckPanOut'); }

// 当前子点高亮框有的压在卡片下：卡片不动，平移+缩小把它们都放进卡片旁的空白区（11-12 19:15）。
{ const v = { width: 1440, height: 900, left: 8, right: 8, top: 63, bottom: 80 }, card = { x: 617, y: 253, width: 560, height: 405 }, cam = { scrollX: 0, scrollY: 0, zoom: 0.72 };
  const boxes = [{ x: 309, y: 426, width: 222, height: 59 }, { x: 288, y: 560, width: 153, height: 59 }, { x: 649, y: 684, width: 173, height: 59 }, { x: 893, y: 542, width: 248, height: 95 }];
  const to = deckFitBoxes(boxes, card, v, cam, 0.35);
  assert.ok(to && to.zoom < 0.72 && to.zoom >= 0.35, `缩小到下限以上（${JSON.stringify(to)}）`);
  const k = to.zoom / cam.zoom, scr = b => ({ x: ((b.x / cam.zoom - cam.scrollX) + to.scrollX) * to.zoom, y: ((b.y / cam.zoom - cam.scrollY) + to.scrollY) * to.zoom, width: b.width * k, height: b.height * k });
  for (const b of boxes.map(scr)) assert.ok(b.x >= 8 && b.x + b.width <= card.x - 16 + 0.5 && b.y >= v.top && b.y + b.height <= v.height - v.bottom, `框放进卡片左边（${JSON.stringify(b)}）`);
  assert.equal(deckFitBoxes(boxes.slice(0, 2), card, v, cam, 0.35), null, '都在卡片外、屏内时不动');
  const far = deckFitBoxes(boxes, card, v, cam, 0.6);
  assert.equal(far, null, '下限太高放不下全部、能放下的不比现在多时不动');
  console.log('PASS deckFitBoxes'); }
{ const api = fake(), r = runner(); deckMoveCamera(api, { scrollX: 40, scrollY: -20, zoom: 0.5 }, { reduceMotion: false, raf: r.raf, now: r.now });
  for (let i = 0; i < 30 && r.pending; i++) r.tick(30);
  assert.deepEqual([api.st.scrollX, api.st.scrollY, api.st.zoom.value], [40, -20, 0.5], '平移+缩放到目标');
  const b = fake(), r2 = runner(); deckMoveCamera(b, { scrollX: 40, scrollY: 0, zoom: 0.5 }, { reduceMotion: false, raf: r2.raf, now: r2.now });
  r2.tick(30); r2.tick(30); b.st.zoom = { value: 2 }; for (let i = 0; i < 30 && r2.pending; i++) r2.tick(30);
  assert.equal(b.st.zoom.value, 2, '用户缩放后立即停'); console.log('PASS deckMoveCamera'); }
