import assert from 'node:assert/strict';
import { placePopup, popupIntersects, projectPopupFocus, projectPopupObstacles, aimPopupTail } from '../src/lib/popupPosition.ts';
const view = { width: 1180, height: 820, top: 64, bottom: 80 };
const card = { width: 340, height: 240 };
const anchor = { x: 300, y: 220, width: 160, height: 100 };
const p = placePopup(anchor, anchor, card, view);
assert.equal(p.side, 'right');
assert.equal(p.visible, true);
assert.equal(popupIntersects({ ...p, ...card }, anchor), false);
const huge = placePopup({ ...anchor, width: 600 }, anchor, card, view);
// 01:16 + review #405：大范围也先贴边（这里下方放得下），不再固定右下角。
assert.ok(huge.oversized && huge.side === 'bottom' && !popupIntersects({ ...huge, ...card }, { ...anchor, width: 600 }, 8), `大范围贴边：${huge.side}`);
const off = { ...anchor, x: -1000 };
assert.equal(placePopup(off, off, card, view).visible, false, '离屏时只隐藏');
assert.equal(placePopup(anchor, anchor, card, view).visible, true, '拖回时恢复');
// Crowded edge placements must avoid the complete highlight, not only the clicked node.
for (const width of [1024, 1180, 1440]) for (const height of [768, 820, 900]) {
 for (const x of [-50, 10, 300, width - 80]) for (const y of [70, 300, height - 90]) {
  const a = { x, y, width: 100, height: 50 };
  const h = { x: x - 30, y: y - 20, width: 180, height: 100 };
  const r = placePopup(a, h, card, { ...view, width, height });
  if (!r.visible) continue;
  // 01:16：硬约束只有「不盖当前元素、不出视口」；完整高亮改为重罚分。
  // 有空间时（锚点不贴边）仍必须完全避开高亮。
  assert.equal(popupIntersects({ ...r, ...card }, a, 8), false, '卡片不能盖住当前元素');
  if (x === 300 && y === 300) assert.equal(popupIntersects({ ...r, ...card }, h), false, '有空间时不能盖住高亮');
  assert.ok(r.x >= 0 && r.x + card.width <= width && r.y >= view.top && r.y + card.height <= height - view.bottom);
 }
}
const firstFrame = { x: 130, y: 200, width: 244.8, height: 100 };
const completeHighlight = { x: 130, y: 230, width: 1000, height: 40 };
const legacy = placePopup(firstFrame, completeHighlight, { width: 340, height: 200 }, view);
assert.ok(legacy.visible && !legacy.oversized);
assert.equal(popupIntersects({ ...legacy, width: 340, height: 200 }, completeHighlight), false, '避让包括本景之外仍高亮的长连线');
// cx review #403/#404 反例，按 01:16 的产品判断：硬约束只有不盖当前元素、不出视口；
// 完整高亮是重罚分。有不盖当前元素的位置就贴着元素放，不收起。
{
  const v = { width: 1024, height: 768, top: 64, bottom: 80 }, c = { width: 340, height: 400 };
  const a = { x: 800, y: 300, width: 150, height: 150 }, h = { x: 100, y: 100, width: 850, height: 540 };
  const r = placePopup(a, h, c, v);
  assert.ok(r.visible && r.side !== 'none', `高亮很大时仍贴着当前元素：${r.key}`);
  assert.equal(popupIntersects({ ...r, ...c }, a, 8), false, '不能盖住当前元素');
  const a2 = { x: 200, y: 300, width: 150, height: 150 };
  const r2 = placePopup(a2, h, c, v);
  assert.ok(r2.visible && r2.side !== 'none' && !popupIntersects({ ...r2, ...c }, a2, 8));
  const big = { x: 550, y: 300, width: 600, height: 400 };
  const rb = placePopup(big, big, c, v);
  // review #405：大范围左侧放得下，先贴边而不是去角落。
  assert.ok(rb.visible && rb.oversized && rb.side === 'left');
  assert.equal(popupIntersects({ ...rb, ...c }, big, 8), false, '大范围贴边且不压当前元素');
  // 大范围且四角都压到当前元素：不收起，取遮挡最少的角。
  const all = { x: 80, y: 80, width: 900, height: 600 };
  const ra = placePopup(all, all, c, v);
  assert.equal(ra.visible, true, '四角都被挡住时不收起');
  const ov = rr => Math.max(0, Math.min(rr.x + c.width, all.x + all.width) - Math.max(rr.x, all.x)) * Math.max(0, Math.min(rr.y + c.height, all.y + all.height) - Math.max(rr.y, all.y));
  for (const [x, y] of [[14, 64], [670, 64], [14, 288], [670, 288]]) assert.ok(ov(ra) <= ov({ x, y }) + 1, '选遮挡最少的角');
}
// 「最少遮挡」：四个方向、贴边、避开其他节点、迟滞、无解兜底（00:48）。
{
  const v = { width: 1440, height: 900, top: 64, bottom: 80 }, c = { width: 560, height: 190 };
  const at = (x, y) => ({ x, y, width: 160, height: 80 });
  const near = (r, a) => Math.hypot(Math.max(0, a.x - (r.x + c.width), r.x - (a.x + a.width)), Math.max(0, a.y - (r.y + c.height), r.y - (a.y + a.height)));
  // 右侧有地方：放右边，紧贴（间距 20）。
  let a = at(200, 400), r = placePopup(a, a, c, v);
  assert.equal(r.side, 'right'); assert.ok(r.visible && near(r, a) <= 21);
  // 贴右边：右侧放不下，翻到左边。
  a = at(1240, 400); r = placePopup(a, a, c, v);
  assert.equal(r.side, 'left'); assert.ok(r.visible && near(r, a) <= 21 && r.x >= 14);
  // 左右都放不下（锚点居中、卡片宽）：放下方或上方，不出视口。
  const narrow = { width: 1000, height: 900, top: 64, bottom: 80 };
  a = at(420, 150); r = placePopup(a, a, c, narrow);
  assert.equal(r.side, 'bottom'); assert.ok(r.y >= a.y + a.height && r.x >= 14 && r.x + c.width <= 1000 - 14);
  a = at(420, 600); r = placePopup(a, a, c, narrow);
  assert.equal(r.side, 'top'); assert.ok(r.y + c.height <= a.y && r.y >= 64);
  // 贴上边：顶部对齐被夹进视口，仍不压锚点。
  a = at(200, 70); r = placePopup(a, a, c, v);
  assert.ok(r.visible && r.y >= 64 && !popupIntersects({ ...r, ...c }, a));
  // 其他节点占住右侧：改放不挡节点的一侧。
  a = at(500, 400);
  const block = [{ x: 680, y: 300, width: 600, height: 300, kind: 'node' }];
  r = placePopup(a, a, c, v, 'right', 'right', { obstacles: block });
  assert.ok(r.visible && !popupIntersects({ ...r, ...c }, block[0]), `应避开其他节点：${r.key}`);
  // 迟滞：分差很小时保持上次的位置。
  const free = placePopup(a, a, c, v, 'right', 'right', { obstacles: [] });
  const kept = placePopup(a, a, c, v, 'right', 'right', { obstacles: [], previousKey: 'right-start' });
  assert.equal(free.key, 'right-center'); assert.equal(kept.key, 'right-start', '分差小于迟滞阈值时不跳');
  const forced = placePopup(a, a, c, v, 'right', 'right', { obstacles: block, previousKey: 'right-center' });
  assert.notEqual(forced.key, 'right-center', '上次位置被挡住时必须换');
  // 高亮铺满全屏：高亮只是罚分，仍贴着当前元素放。
  const wide = { x: 0, y: 64, width: 1440, height: 756 };
  r = placePopup(at(300, 400), wide, c, v);
  assert.ok(r.visible && r.side !== 'none' && !popupIntersects({ ...r, ...c }, at(300, 400), 8), `高亮铺满时贴着元素：${r.key}`);
  // 无解：当前元素（44% 宽高）四周都放不下 → 预留条也压到它 → 选遮挡最少的位置，不收起。
  const huge = { x: 400, y: 250, width: 630, height: 395 };
  r = placePopup(huge, huge, c, v);
  assert.equal(r.visible, true, '无解时不收起');
  assert.ok(r.x >= 14 && r.x + c.width <= 1440 - 14 && r.y >= 64 && r.y + c.height <= 900 - 80, '无解时也不出视口');
  // 贴边：大元素占住中间，仍要找到不压它、不出视口的位置。
  const edgeAnchor = { x: 300, y: 100, width: 600, height: 700 };
  r = placePopup(edgeAnchor, edgeAnchor, { width: 500, height: 190 }, v);
  assert.ok(r.visible && !popupIntersects({ ...r, width: 500, height: 190 }, edgeAnchor, 8), `应找到不压元素的位置：${r.key}`);
  // 高亮只有一条水平长连线（包围盒高 0）：也要避开，不能横压在线上。
  const flatA = { x: 197, y: 387, width: 245, height: 58 }, flatH = { x: 198, y: 387, width: 834, height: 0 };
  r = placePopup(flatA, flatH, { width: 500, height: 147 }, { width: 1180, height: 820, top: 64, bottom: 80 });
  assert.ok(!popupIntersects({ ...r, width: 500, height: 147 }, { ...flatH, y: flatH.y - 6, height: 12 }), `不能压住细长高亮：${r.key}`);
  // review #406：普通大小锚点 + 展开大卡片四周都放不下时，最终遮挡不劣于四角。
  for (const [vw, vh, cw, chh, ax] of [[1024, 768, 500, 399, { x: 300, y: 250, width: 400, height: 300 }], [1440, 900, 560, 440, { x: 450, y: 260, width: 600, height: 350 }]]) {
    const vv = { width: vw, height: vh, top: 64, bottom: 80 }, cc = { width: cw, height: chh };
    const rr = placePopup(ax, ax, cc, vv);
    const ovA = q => Math.max(0, Math.min(q.x + cw, ax.x + ax.width) - Math.max(q.x, ax.x)) * Math.max(0, Math.min(q.y + chh, ax.y + ax.height) - Math.max(q.y, ax.y));
    const mx = vw - cw - 14, my = vh - 80 - chh;
    assert.ok(rr.visible);
    for (const [x, y] of [[14, 64], [mx, 64], [14, my], [mx, my]]) assert.ok(ovA(rr) <= ovA({ x, y }) + 1, `无解时遮挡不劣于四角：${rr.key}`);
  }
  // review #405：锚点在上下预留带里但仍在画布内，不收起。
  for (const ay of [835, 10]) {
    const band = { x: 500, y: ay, width: 160, height: ay > 400 ? 40 : 30 };
    const rb2 = placePopup(band, band, c, v);
    assert.ok(rb2.visible && !popupIntersects({ ...rb2, ...c }, band, 8), `预留带内的锚点仍显示：${ay}`);
  }
  // review #405：超过 45% 但四周放得下时，仍贴着元素放（不提前去角落）。
  const wideShort = { x: 100, y: 100, width: 700, height: 100 };
  const rw = placePopup(wideShort, wideShort, c, v);
  assert.ok(rw.oversized && rw.side !== 'none' && !popupIntersects({ ...rw, ...c }, wideShort, 8), `宽而矮的大元素贴边：${rw.key}`);
  const tallNarrow = { x: 100, y: 64, width: 120, height: 720 };
  const rt = placePopup(tallNarrow, tallNarrow, c, v);
  assert.ok(rt.oversized && rt.side === 'right' && !popupIntersects({ ...rt, ...c }, tallNarrow, 8), `窄而高的大元素贴边：${rt.key}`);
  // 连线：水平/竖直线有最小厚度，参与打分（review #404 第 2 条）。
  const obstacles = projectPopupObstacles([
    { id: 'h', type: 'arrow', x: 700, y: 440, width: 500, height: 0, points: [[0, 0], [500, 0]], strokeWidth: 2 },
    { id: 'v', type: 'arrow', x: 900, y: 300, width: 0, height: 300, points: [[0, 0], [0, 300]], strokeWidth: 2 },
  ], [], { scrollX: 0, scrollY: 0, zoom: { value: 1 }, offsetLeft: 0, offsetTop: 0 }, { left: 0, top: 0 }, { width: 1440, height: 900 });
  assert.ok(obstacles.every(o => o.width >= 6 && o.height >= 6), '直线障碍有非零面积');
  const lineA = at(500, 400);
  const withLines = placePopup(lineA, lineA, c, v, 'right', 'right', { obstacles });
  assert.ok(obstacles.every(o => !popupIntersects({ ...withLines, ...c }, o)), `应避开直线：${withLines.key}`);
}
const elements = [
 { id: 'node', type: 'rectangle', x: 100, y: 200, width: 80, height: 40 },
 { id: 'label', type: 'text', containerId: 'node', x: 110, y: 210, width: 100, height: 20 },
 { id: 'decor', type: 'rectangle', x: 0, y: 0, width: 999, height: 999, customData: { dlDecor: true } },
];
assert.deepEqual(projectPopupFocus(elements, ['node'], { scrollX: -20, scrollY: -10, zoom: { value: 2 }, offsetLeft: 30, offsetTop: 50 }, { left: 10, top: 20 }),
 { x: 180, y: 410, width: 220, height: 80 }, '投影包含绑定标签并正确处理画布偏移');
console.log('test-popup-position OK：边界、避让、离屏恢复和 appState 投影');

import { fitPopupSize, popupMaxBox, POPUP_VIEW_PAD } from '../src/lib/popupPosition.ts';
// 小窗口 + 高亮靠近边缘：卡片必须完整留在视口内，高度被视口限制。
{
  const v = { width: 420, height: 320, top: 48, bottom: 64 };
  const box = popupMaxBox(v);
  const tall = fitPopupSize({ width: 500, height: 800 }, v, { minWidth: 280, minHeight: 180 });
  assert.ok(tall.width <= box.maxWidth && tall.height <= box.maxHeight, '先夹进视口');
  assert.ok(tall.width < 280 || tall.width === box.maxWidth, '窗口比下限还窄时以视口为准');
  const a = { x: -20, y: -10, width: 80, height: 60 }; // 高亮贴着左上角，还露出一截
  const r = placePopup(a, a, { width: 500, height: 800 }, v);
  assert.equal(r.visible, true, '贴边高亮时仍显示');
  assert.ok(r.x >= POPUP_VIEW_PAD && r.y >= box.minY, `左上不越界：${r.x},${r.y}`);
  assert.ok(r.x + tall.width <= v.width - POPUP_VIEW_PAD, `右不越界：${r.x}+${tall.width}`);
  assert.ok(r.y + tall.height <= v.height - v.bottom, `下不越界：${r.y}+${tall.height}`);
  const btm = { x: 300, y: 250, width: 90, height: 80 };
  const r2 = placePopup(btm, btm, { width: 500, height: 800 }, v);
  assert.ok(r2.visible && r2.x >= POPUP_VIEW_PAD && r2.y >= box.minY && r2.y + tall.height <= v.height - v.bottom);
}
console.log('test-popup-position: viewport clamp OK');

{ // 卡片不动时指针对准当前取景主体（11-12 19:15）
  const c = { x: 800, y: 250, width: 560, height: 400 };
  assert.deepEqual(aimPopupTail(c, { x: 300, y: 400, width: 200, height: 60 }), { side: 'right', tail: 180 }, '主体在左：尖在左边、对准主体中线');
  assert.deepEqual(aimPopupTail(c, { x: 300, y: 100, width: 200, height: 60 }), { side: 'right', tail: 22 }, '主体在左上方够不着：顶到上端');
  assert.deepEqual(aimPopupTail(c, { x: 900, y: 700, width: 200, height: 60 }), { side: 'top', tail: 200 }, '主体在正下方：尖在下边');
  assert.equal(aimPopupTail(c, { x: 900, y: 300, width: 100, height: 60 }), null, '主体在卡片下：不改');
  console.log('PASS aimPopupTail');
}
