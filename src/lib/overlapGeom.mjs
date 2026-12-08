// 画面重叠检测（纯几何，无依赖）：文字压线、文字压文字、文字压方块、文字压组框。
// 输入是 Excalidraw 场景元素（实测宽高）；检测脚本和渲染期避让共用这一份口径。
// 文字框四周略内缩：Excalidraw 文字框按行高 1.25 留了上下空白，真正的字形更窄。
export function textRect(t, inset = 0) {
  const fs = t.fontSize || 16;
  const vy = Math.max(0, (t.height - fs * (t.lineHeight || 1.25) * Math.max(1, (t.text || '').split('\n').length)) / 2) + fs * 0.12;
  return { x0: t.x + 1 + inset, y0: t.y + vy + inset, x1: t.x + Math.abs(t.width) - 1 - inset, y1: t.y + Math.abs(t.height) - vy - inset };
}
// 线段在矩形内的长度（Liang–Barsky 裁剪）
export function clipLen(a, b, r) {
  let t0 = 0, t1 = 1; const dx = b.x - a.x, dy = b.y - a.y;
  const p = [-dx, dx, -dy, dy], q = [a.x - r.x0, r.x1 - a.x, a.y - r.y0, r.y1 - a.y];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) { if (q[i] < 0) return 0; continue; }
    const t = q[i] / p[i];
    if (p[i] < 0) { if (t > t1) return 0; if (t > t0) t0 = t; } else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return Math.max(0, t1 - t0) * Math.hypot(dx, dy);
}
export function segmentsOf(el) {
  const pts = (el.points || []).map(([x, y]) => ({ x: el.x + x, y: el.y + y }));
  const out = []; for (let k = 1; k < pts.length; k++) out.push([pts[k - 1], pts[k]]); return out;
}
// 文字框与方块/菱形/椭圆真实形状的相交面积（菱形、椭圆按 4px 网格采样，够判定）
export function shapeArea(r, s) {
  const w = Math.min(r.x1, s.x + s.width) - Math.max(r.x0, s.x), h = Math.min(r.y1, s.y + s.height) - Math.max(r.y0, s.y);
  if (w <= 1 || h <= 1) return 0;
  if (s.type !== 'diamond' && s.type !== 'ellipse') return w * h;
  const cx = s.x + s.width / 2, cy = s.y + s.height / 2, hw = s.width / 2, hh = s.height / 2;
  const inside = (x, y) => s.type === 'diamond' ? Math.abs(x - cx) / hw + Math.abs(y - cy) / hh <= 1 : ((x - cx) / hw) ** 2 + ((y - cy) / hh) ** 2 <= 1;
  const x0 = Math.max(r.x0, s.x), y0 = Math.max(r.y0, s.y); let n = 0;
  for (let x = x0 + 2; x < x0 + w; x += 4) for (let y = y0 + 2; y < y0 + h; y += 4) if (inside(x, y)) n++;
  return n * 16;
}
// 图上交接序号（SequenceLayer）画在带 seq 的连线路径长度中点，约 26x22（随画布缩放）。
export function markerRect(el, w = 26, h = 22) {
  const segs = segmentsOf(el); const total = segs.reduce((t, [a, b]) => t + Math.hypot(b.x - a.x, b.y - a.y), 0);
  if (!total) return null;
  let left = total / 2;
  for (const [a, b] of segs) {
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= L) { const f = L ? left / L : 0, x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f; return { x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 }; }
    left -= L;
  }
  return null;
}
const live = el => !el.isDeleted && (el.opacity ?? 100) > 0;
const isText = el => el.type === 'text' && (el.text || '').trim();
const owner = el => el.containerId || el.customData?.dlOwner || null;
// 返回 { textLine, textText, textNode, textFrame }；每项带元素 id 和重叠量。
export function detectOverlaps(elements, { minLine = 3, minArea = 4, nodeIds, markerEdges } = {}) {
  const els = elements.filter(live);
  const texts = els.filter(isText).map(t => ({ el: t, r: textRect(t) }));
  const lines = els.filter(el => el.type === 'arrow' || el.type === 'line');
  const groups = els.filter(el => el.type === 'rectangle' && el.customData?.dlGroup && !el.customData?.dlFlattened);
  const shapes = els.filter(el => (nodeIds ? nodeIds.has(el.id) : ['rectangle', 'ellipse', 'diamond'].includes(el.type) && !el.customData?.dlGroup && !el.customData?.dlModuleChip && !el.customData?.dlDecor));
  const res = { textLine: [], textText: [], textNode: [], textFrame: [], textMarker: [] };
  const markers = markerEdges ? lines.filter(l => markerEdges.has(l.id)).map(l => ({ id: l.id, r: markerRect(l) })).filter(m => m.r) : [];
  const z = new Map(elements.map((el, i) => [el.id, i]));
  const chipBack = new Map(els.filter(el => el.type === 'rectangle' && el.customData?.dlModuleChip).map(el => [owner(el), el]));
  for (const { el: t, r } of texts) {
    for (const ln of lines) {
      let len = 0; for (const [a, b] of segmentsOf(ln)) len += clipLen(a, b, r);
      if (len < minLine) continue;
      // 模块标签自带实心底块且画在线之上：线被底块盖住，不算字压线。
      const back = t.customData?.dlModuleChip ? chipBack.get(owner(t)) : undefined;
      const masked = !!back && z.get(back.id) > z.get(ln.id);
      res.textLine.push({ text: t.id, line: ln.id, own: owner(t) === ln.id, masked, len: Math.round(len) });
    }
    for (const g of groups) {
      if (owner(t) === g.id) continue;
      const x1 = g.x + g.width, y1 = g.y + g.height;
      const border = [[{ x: g.x, y: g.y }, { x: x1, y: g.y }], [{ x: x1, y: g.y }, { x: x1, y: y1 }], [{ x: x1, y: y1 }, { x: g.x, y: y1 }], [{ x: g.x, y: y1 }, { x: g.x, y: g.y }]];
      let len = 0; for (const [a, b] of border) len += clipLen(a, b, r);
      if (len >= minLine) res.textFrame.push({ text: t.id, frame: g.id, len: Math.round(len) });
    }
    for (const m of markers) {
      const w = Math.min(r.x1, m.r.x1) - Math.max(r.x0, m.r.x0), h = Math.min(r.y1, m.r.y1) - Math.max(r.y0, m.r.y0);
      if (w > 1 && h > 1 && w * h >= minArea) res.textMarker.push({ text: t.id, marker: m.id, area: Math.round(w * h) });
    }
    for (const s of shapes) {
      if (t.containerId === s.id || owner(t) === s.id) continue;
      const area = shapeArea(r, s);
      if (area >= minArea) res.textNode.push({ text: t.id, node: s.id, area: Math.round(area) });
    }
  }
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const a = texts[i].r, b = texts[j].r;
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (w > 1 && h > 1 && w * h >= minArea) res.textText.push({ a: texts[i].el.id, b: texts[j].el.id, area: Math.round(w * h) });
  }
  return res;
}
