// 布线修正（在 ELK 结果上做）：
// 1) 找出压住非端点方块 / 穿过无关组的边，在稀疏正交网格上做 A*（代价 = 长度 + 拐弯 + 交叉 + 共线重叠）重布
// 2) 标签：压方块或互相压时沿折线找空位
// 3) 跳线：剩余交叉在「后画的那条」水平段上插小半圆桥（只影响显示，toSkeleton 调用）
type Pt = { x: number; y: number };
type Box = { x: number; y: number; width: number; height: number };
type R = { x0: number; y0: number; x1: number; y1: number };
export type RouteInput = {
  nodes: Record<string, Box>;
  groups: Record<string, Box>;
  edges: Record<string, { points: Pt[]; x: number; y: number }>;
};
type EdgeDef = { id: string; from: string; to: string; label?: string; labelBox?: { width: number; height: number } };

const M = 14;          // 线与方块的间距
const GM = 8;          // 线与无关组的间距
const BEND = 300, CROSS = 1500, OVERLAP = 3;
const toR = (b: Box, m = 0): R => ({ x0: b.x - m, y0: b.y - m, x1: b.x + b.width + m, y1: b.y + b.height + m });
const textW = (t: string, size = 16) => Array.from(t).reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? size : size * 0.6), 0);

/** 线段是否穿入矩形内部（缩 m） */
export function segHitsRect(a: Pt, b: Pt, r: R, m = 1): boolean {
  const x0 = r.x0 + m, y0 = r.y0 + m, x1 = r.x1 - m, y1 = r.y1 - m;
  if (x1 <= x0 || y1 <= y0) return false;
  let t0 = 0, t1 = 1; const dx = b.x - a.x, dy = b.y - a.y;
  // Most routed segments are exactly horizontal or vertical. Keep the same
  // clipped-parameter test without allocating four temporary segment pairs.
  if (dx === 0) {
    if (a.x < x0 || a.x > x1) return false;
    if (dy === 0) return a.y >= y0 && a.y <= y1;
    const u = (y0 - a.y) / dy, v = (y1 - a.y) / dy;
    return Math.min(1, Math.max(u, v)) - Math.max(0, Math.min(u, v)) > 1e-6;
  }
  if (dy === 0) {
    if (a.y < y0 || a.y > y1) return false;
    const u = (x0 - a.x) / dx, v = (x1 - a.x) / dx;
    return Math.min(1, Math.max(u, v)) - Math.max(0, Math.min(u, v)) > 1e-6;
  }
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as const) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t1 - t0 > 1e-6;
}
const polyHits = (pts: Pt[], r: R, m = 1) => { for (let k = 1; k < pts.length; k++) if (segHitsRect(pts[k - 1], pts[k], r, m)) return true; return false; };

function compress(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const q of pts) {
    const l = out[out.length - 1];
    if (l && Math.abs(l.x - q.x) < 0.5 && Math.abs(l.y - q.y) < 0.5) continue;
    const l2 = out[out.length - 2];
    if (l && l2 && ((Math.abs(l2.x - l.x) < 0.5 && Math.abs(l.x - q.x) < 0.5) || (Math.abs(l2.y - l.y) < 0.5 && Math.abs(l.y - q.y) < 0.5))) out.pop();
    out.push(q);
  }
  return out;
}

// 二叉堆
class Heap { a: number[] = []; k: number[] = [];
  push(v: number, key: number) { const a = this.a, k = this.k; a.push(v); k.push(key); let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; a[i] = a[p]; k[i] = k[p]; i = p; } a[i] = v; k[i] = key; }
  pop(): number { const a = this.a, k = this.k; const top = a[0]; const v = a.pop()!, key = k.pop()!;
    if (a.length) { let i = 0; const n = a.length;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= key) break; a[i] = a[c]; k[i] = k[c]; i = c; }
      a[i] = v; k[i] = key; }
    return top; }
  get size() { return this.a.length; } }

type Seg = { a: Pt; b: Pt; id: string };

/** 单条边 A*：from/to 方块四边中点出发/到达，避开 obstacles，交叉/重叠 existing 加代价 */
function astar(fromB: Box, toB: Box, obstacles: R[], existing: Seg[], pad: number, limit?: R,
  boundaries: { rect: R; exit: boolean }[] = []): Pt[] | null {
  const F = toR(fromB), T = toR(toB);
  const ports = (r: R) => {
    const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
    return [ // [border pt, outside pt, dir] dir: 0右 1下 2左 3上
      [{ x: r.x1, y: cy }, { x: r.x1 + M, y: cy }, 0], [{ x: cx, y: r.y1 }, { x: cx, y: r.y1 + M }, 1],
      [{ x: r.x0, y: cy }, { x: r.x0 - M, y: cy }, 2], [{ x: cx, y: r.y0 }, { x: cx, y: r.y0 - M }, 3],
    ] as [Pt, Pt, number][];
  };
  const isPt = (b: Box) => b.width === 0 && b.height === 0;
  const ptPorts = (b: Box) => [0, 1, 2, 3].map(d => [{ x: b.x, y: b.y }, { x: b.x, y: b.y }, d]) as [Pt, Pt, number][];
  const sp = isPt(fromB) ? ptPorts(fromB) : ports(F), tp = isPt(toB) ? ptPorts(toB) : ports(T);
  const reg: R = { x0: Math.min(F.x0, T.x0) - pad, y0: Math.min(F.y0, T.y0) - pad, x1: Math.max(F.x1, T.x1) + pad, y1: Math.max(F.y1, T.y1) + pad };
  if (limit) {
    reg.x0 = Math.max(reg.x0, limit.x0); reg.y0 = Math.max(reg.y0, limit.y0);
    reg.x1 = Math.min(reg.x1, limit.x1); reg.y1 = Math.min(reg.y1, limit.y1);
    if (reg.x0 >= reg.x1 || reg.y0 >= reg.y1) return null;
  }
  const obs = obstacles.filter(o => o.x1 > reg.x0 && o.x0 < reg.x1 && o.y1 > reg.y0 && o.y0 < reg.y1);
  const blockF = toR(fromB, M - 1), blockT = toR(toB, M - 1);
  const allObs = [...obs, ...(isPt(fromB) ? [] : [blockF]), ...(isPt(toB) ? [] : [blockT])];
  const xsSet = new Set<number>(), ysSet = new Set<number>();
  for (const o of allObs) { xsSet.add(o.x0); xsSet.add(o.x1); ysSet.add(o.y0); ysSet.add(o.y1); }
  // Include group borders as grid lines so a step cannot jump across a group.
  for (const { rect: r } of boundaries) { xsSet.add(r.x0); xsSet.add(r.x1); ysSet.add(r.y0); ysSet.add(r.y1); }
  for (const [, q] of [...sp, ...tp]) { xsSet.add(q.x); ysSet.add(q.y); }
  for (const s of existing) { if (s.a.x === s.b.x) xsSet.add(s.a.x); if (s.a.y === s.b.y) ysSet.add(s.a.y); }
  xsSet.add(reg.x0); xsSet.add(reg.x1); ysSet.add(reg.y0); ysSet.add(reg.y1);
  const clampS = (s: Set<number>, lo: number, hi: number) => {
    const v = [...s].filter(x => x >= lo && x <= hi).sort((a, b) => a - b);
    const out: number[] = [];
    for (let i = 0; i < v.length; i++) { out.push(v[i]); if (i + 1 < v.length && v[i + 1] - v[i] > 40) out.push((v[i] + v[i + 1]) / 2); }
    return out.filter((x, i, a) => i === 0 || x - a[i - 1] > 0.5);
  };
  const xs = clampS(xsSet, reg.x0, reg.x1), ys = clampS(ysSet, reg.y0, reg.y1);
  const NX = xs.length, NY = ys.length;
  // 顶点阻塞 / 段阻塞（相邻顶点中点在障碍内）。坐标有序，按障碍二分出下标区间直接标记，
  // 结果与逐点逐障碍判断相同，但不再是 NX×NY×障碍数。
  const blocked = new Uint8Array(NX * NY);
  const hBlk = new Uint8Array(NX * NY), vBlk = new Uint8Array(NX * NY);
  const mxs = xs.slice(0, -1).map((x, i) => (x + xs[i + 1]) / 2), mys = ys.slice(0, -1).map((y, j) => (y + ys[j + 1]) / 2);
  const lowerGt = (a: number[], v: number) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] > v) hi = m; else lo = m + 1; } return lo; };
  const span = (a: number[], lo: number, hi: number): [number, number] => { const s0 = lowerGt(a, lo); let e = s0; while (e < a.length && a[e] < hi) e++; return [s0, e]; };
  const mark = (arr: Uint8Array, ax: number[], ay: number[], o: R) => {
    const [i0, i1] = span(ax, o.x0 + 0.01, o.x1 - 0.01); if (i0 >= i1) return;
    const [j0, j1] = span(ay, o.y0 + 0.01, o.y1 - 0.01); if (j0 >= j1) return;
    for (let i = i0; i < i1; i++) arr.fill(1, i * NY + j0, i * NY + j1);
  };
  for (const o of allObs) { mark(blocked, xs, ys, o); mark(hBlk, mxs, ys, o); mark(vBlk, xs, mys, o); }
  // 已有线：顶点落在已有竖线/横线内部 → 穿越代价；沿已有线走 → 重叠代价
  const onV = new Uint8Array(NX * NY), onH = new Uint8Array(NX * NY);
  const xi = new Map(xs.map((x, i) => [x, i])), yj = new Map(ys.map((y, j) => [y, j]));
  for (const s of existing) {
    if (Math.abs(s.a.x - s.b.x) < 0.01) { const i = xi.get(s.a.x); if (i === undefined) continue; const lo = Math.min(s.a.y, s.b.y), hi = Math.max(s.a.y, s.b.y);
      for (let j = 0; j < NY; j++) if (ys[j] > lo && ys[j] < hi) onV[i * NY + j] = 1; }
    else if (Math.abs(s.a.y - s.b.y) < 0.01) { const j = yj.get(s.a.y); if (j === undefined) continue; const lo = Math.min(s.a.x, s.b.x), hi = Math.max(s.a.x, s.b.x);
      for (let i = 0; i < NX; i++) if (xs[i] > lo && xs[i] < hi) onH[i * NY + j] = 1; }
  }
  const idx = (p: Pt) => { const i = xi.get(p.x), j = yj.get(p.y); return i === undefined || j === undefined ? -1 : i * NY + j; };
  const S = NX * NY * 4;
  const g = new Float64Array(S).fill(Infinity), prev = new Int32Array(S).fill(-1);
  const heap = new Heap();
  const targets = new Map<number, number>(); // vertex → tp index
  tp.forEach(([, q], k) => { const v = idx(q); if (v >= 0) targets.set(v, k); });
  const tx = tp.map(t => t[1]);
  const hfun = (v: number) => { const x = xs[Math.floor(v / NY)], y = ys[v % NY]; let m = Infinity; for (const q of tx) m = Math.min(m, Math.abs(q.x - x) + Math.abs(q.y - y)); return m; };
  sp.forEach(([, q, d]) => { const v = idx(q); if (v < 0 || blocked[v]) return; const s = v * 4 + d; g[s] = 0; heap.push(s, hfun(v)); });
  let goal = -1;
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const inBorder = (x: number, y: number, r: R) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
  while (heap.size) {
    const s = heap.pop(); const v = s >> 2, d = s & 3; const gs = g[s];
    if (targets.has(v)) { const k = targets.get(v)!; const need = (tp[k][2] + 2) % 4; // 进入方向需与端口朝向相反
      if (d === need || isPt(toB)) { goal = s; break; } }
    const i = Math.floor(v / NY), j = v % NY;
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const ni = i + DX[nd], nj = j + DY[nd];
      if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue;
      const nv = ni * NY + nj; if (blocked[nv]) continue;
      if (nd === 0 && hBlk[v]) continue; if (nd === 2 && hBlk[nv]) continue;
      if (nd === 1 && vBlk[v]) continue; if (nd === 3 && vBlk[nv]) continue;
      if (boundaries.length && boundaries.some(({ rect, exit }) => {
        const was = inBorder(xs[i], ys[j], rect), next = inBorder(xs[ni], ys[nj], rect);
        return exit ? !was && next : was && !next;
      })) continue;
      const len = Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]);
      const horiz = nd === 0 || nd === 2;
      let c = len + (nd !== d ? BEND : 0);
      if (horiz ? onV[nv] : onH[nv]) c += CROSS;
      if (horiz ? onH[nv] && onH[v] : onV[nv] && onV[v]) c += len * OVERLAP;
      const ns = nv * 4 + nd; const ng = gs + c;
      if (ng < g[ns]) { g[ns] = ng; prev[ns] = s; heap.push(ns, ng + hfun(nv)); }
    }
  }
  if (goal < 0) return null;
  const path: Pt[] = [];
  for (let s = goal; s >= 0; s = prev[s]) { const v = s >> 2; path.push({ x: xs[Math.floor(v / NY)], y: ys[v % NY] }); }
  path.reverse();
  const s0 = sp.find(([, q]) => q.x === path[0].x && q.y === path[0].y)!;
  const t0 = tp[targets.get(goal >> 2)!];
  return compress([s0[0], ...path, t0[0]]);
}

function properCross(a: Pt, b: Pt, c: Pt, d: Pt) {
  const cr = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const o1 = cr(a, b, c), o2 = cr(a, b, d), o3 = cr(c, d, a), o4 = cr(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

// Count entries and exits, including paths that run along a group boundary.
function borderChanges(pts: Pt[], b: Box) {
  let prev: boolean | undefined, changes = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], q = pts[k], dx = q.x - a.x, dy = q.y - a.y;
    const ts = [0, 1];
    if (dx) for (const x of [b.x, b.x + b.width]) { const t = (x - a.x) / dx; if (t > 0 && t < 1) ts.push(t); }
    if (dy) for (const y of [b.y, b.y + b.height]) { const t = (y - a.y) / dy; if (t > 0 && t < 1) ts.push(t); }
    ts.sort((u, v) => u - v);
    for (let i = 1; i < ts.length; i++) {
      if (ts[i] - ts[i - 1] < 1e-6) continue;
      const t = (ts[i] + ts[i - 1]) / 2, x = a.x + dx * t, y = a.y + dy * t;
      const inside = x > b.x + 0.01 && x < b.x + b.width - 0.01 && y > b.y + 0.01 && y < b.y + b.height - 0.01;
      if (prev !== undefined && inside !== prev) changes++;
      prev = inside;
    }
  }
  return changes;
}

export type FixStats = { rerouted: string[]; failed: string[]; detoured?: string[]; ms: number };

/** 修正穿方块/穿无关组的边；就地返回新 edges；同时重放标签 */
export function fixRoutes(input: RouteInput, edgeDefs: EdgeDef[], ancestors: (id: string) => string[]): { edges: RouteInput['edges']; stats: FixStats } {
  const t = (globalThis.performance ?? Date).now();
  const edges: RouteInput['edges'] = {};
  for (const [k, v] of Object.entries(input.edges)) edges[k] = { ...v, points: v.points.map(p => ({ ...p })) };
  const nodeR = Object.fromEntries(Object.entries(input.nodes).map(([k, b]) => [k, toR(b)]));
  const nodeRects = Object.values(nodeR);
  const groupIds = Object.keys(input.groups);
  const bad = (e: EdgeDef, pts: Pt[]) => {
    for (const r of nodeRects) if (polyHits(pts, r)) return true;
    const A = new Set([...ancestors(e.from), ...ancestors(e.to)]);
    for (const gid of groupIds) if (!A.has(gid) && polyHits(pts, toR(input.groups[gid]), 2)) return true;
    return false;
  };
  const segsOf = (skip: string) => {
    const out: Seg[] = [];
    for (const [id, e] of Object.entries(edges)) if (id !== skip) for (let k = 1; k < e.points.length; k++) out.push({ a: e.points[k - 1], b: e.points[k], id });
    return out;
  };
  const rerouted: string[] = [], failed: string[] = [], detoured: string[] = [];
  const boxes = [...Object.values(input.nodes), ...Object.values(input.groups)];
  const allPoints = Object.values(input.edges).flatMap(e => e.points);
  const bounds = { x0: Math.min(...boxes.map(b => b.x), ...allPoints.map(p => p.x)), x1: Math.max(...boxes.map(b => b.x + b.width), ...allPoints.map(p => p.x)),
    y0: Math.min(...boxes.map(b => b.y), ...allPoints.map(p => p.y)), y1: Math.max(...boxes.map(b => b.y + b.height), ...allPoints.map(p => p.y)) };
  for (const e of edgeDefs) {
    const cur = edges[e.id]; if (!cur || e.from === e.to) continue;
    const fb = input.nodes[e.from], tb = input.nodes[e.to]; if (!fb || !tb) continue;
    const isBad = bad(e, cur.points);
    // 绕远路：ELK 跨层级边经组端口时，可能产生过多拐点和过长路径。
    const plen = cur.points.reduce((s, q, k) => k ? s + Math.abs(q.x - cur.points[k - 1].x) + Math.abs(q.y - cur.points[k - 1].y) : 0, 0);
    const direct = Math.abs((fb.x + fb.width / 2) - (tb.x + tb.width / 2)) + Math.abs((fb.y + fb.height / 2) - (tb.y + tb.height / 2));
    const detour = plen > 1.8 * direct + 600 || cur.points.length >= 8;
    const existing = segsOf(e.id);
    let crossCount = 0;
    for (let k = 1; k < cur.points.length; k++) for (const s of existing)
      if (properCross(cur.points[k - 1], cur.points[k], s.a, s.b)) crossCount++;
    if (!isBad && !detour && crossCount < 2) continue;
    const A = new Set([...ancestors(e.from), ...ancestors(e.to)]);
    const af = ancestors(e.from), at = ancestors(e.to);
    const common = af.filter(id => at.includes(id)).map(id => input.groups[id]).filter(Boolean);
    const limit = common.length ? {
      x0: Math.max(...common.map(b => b.x)), y0: Math.max(...common.map(b => b.y)),
      x1: Math.min(...common.map(b => b.x + b.width)), y1: Math.min(...common.map(b => b.y + b.height)),
    } : undefined;
    const boundaries = isBad ? [
      ...af.filter(id => !at.includes(id) && input.groups[id]).map(id => ({ rect: toR(input.groups[id]), exit: true })),
      ...at.filter(id => !af.includes(id) && input.groups[id]).map(id => ({ rect: toR(input.groups[id]), exit: false })),
    ] : [];
    const obstacles: R[] = [];
    for (const [nid, b] of Object.entries(input.nodes)) if (nid !== e.from && nid !== e.to) obstacles.push(toR(b, M));
    for (const gid of groupIds) if (!A.has(gid)) obstacles.push(toR(input.groups[gid], GM));
    const cost = (pts: Pt[]) => {
      let c = 0, bends = 0, cr = 0;
      for (let k = 1; k < pts.length; k++) { c += Math.abs(pts[k].x - pts[k - 1].x) + Math.abs(pts[k].y - pts[k - 1].y); if (k > 1) bends++; }
      for (let k = 1; k < pts.length; k++) for (const sg of existing) if (properCross(pts[k - 1], pts[k], sg.a, sg.b)) cr++;
      return c + bends * BEND + cr * CROSS;
    };
    const cands: Pt[][] = [];
    const full = (() => { for (const pad of [400, 1200, 4000]) { const r = astar(fb, tb, obstacles, existing, pad, limit, boundaries); if (r) return r; } return null; })();
    if (full) cands.push(full);
    // 局部修：保留 ELK 前后缀，只重布出问题的那几段
    const P = cur.points; const segBad = (k: number) => bad(e, [P[k - 1], P[k]]);
    let first = -1, last = -1; for (let k = 1; k < P.length; k++) if (segBad(k)) { if (first < 0) first = k; last = k; }
    if (first > 1 || (last >= 0 && last < P.length - 1)) {
      const a = first > 1 ? P[first - 1] : null, b = last < P.length - 1 ? P[last] : null;
      const A0: Box = a ? { x: a.x, y: a.y, width: 0, height: 0 } : fb, B0: Box = b ? { x: b.x, y: b.y, width: 0, height: 0 } : tb;
      const okPt = (q: Pt | null) => !q || !obstacles.some(o => q.x > o.x0 && q.x < o.x1 && q.y > o.y0 && q.y < o.y1);
      if (okPt(a) && okPt(b)) for (const pad of [400, 1200]) {
        const mid = astar(A0, B0, obstacles, existing, pad, limit, boundaries);
        if (mid) { cands.push(compress([...(a ? P.slice(0, first - 1) : []), ...mid, ...(b ? P.slice(last + 1) : [])])); break; }
      }
    }
    const extra = 2;
    const bound = 8;
    const boundary = [...new Set([...af, ...at])].filter(id => !(af.includes(id) && at.includes(id))).map(id => input.groups[id]).filter(Boolean);
    const oldBorders = boundary.map(b => borderChanges(cur.points, b));
    const insideCommon = (pts: Pt[]) => common.every(r => pts.every(p => p.x >= r.x - .5 && p.x <= r.x + r.width + .5 && p.y >= r.y - .5 && p.y <= r.y + r.height + .5));
    const valid = (pts: Pt[]) => pts.every(p => p.x >= bounds.x0 && p.x <= bounds.x1 && p.y >= bounds.y0 && p.y <= bounds.y1)
      && insideCommon(pts)
      && boundary.every((r, i) => borderChanges(pts, r) <= oldBorders[i]);
    const crosses = (pts: Pt[]) => {
      let n = 0;
      for (let k = 1; k < pts.length; k++) for (const s of existing) if (properCross(pts[k - 1], pts[k], s.a, s.b)) n++;
      return n;
    };
    let good = cands.filter(c => !bad(e, c) && insideCommon(c) && (isBad ? boundary.every(r => borderChanges(c, r) <= 1) : (valid(c) && c.length <= Math.max(cur.points.length + extra, bound)
      && crosses(c) <= crossCount))).sort((u, v) => cost(u) - cost(v));
    // A tight group can have no one-way route. Avoid leaving an edge through a
    // node when a valid route exists, preferring the fewest boundary crossings.
    if (isBad && !good.length && boundaries.length) {
      for (const pad of [400, 1200, 4000]) {
        const fallback = astar(fb, tb, obstacles, existing, pad, limit);
        if (fallback) { cands.push(fallback); break; }
      }
      const trips = (pts: Pt[]) => boundary.reduce((n, r) => n + borderChanges(pts, r), 0);
      good = cands.filter(c => !bad(e, c) && insideCommon(c)).sort((u, v) => trips(u) - trips(v) || cost(u) - cost(v));
    }
    if (!isBad) { // 只为绕远而重布：新线必须更省（长度+拐点+交叉）才换
      if (good.length && cost(good[0]) < cost(cur.points) * 0.8) { edges[e.id] = { ...cur, points: good[0] }; rerouted.push(e.id); detoured.push(e.id); }
      continue;
    }
    if (good.length) { edges[e.id] = { ...cur, points: good[0] }; rerouted.push(e.id); }
    else failed.push(e.id);
  }
  for (const id of shortcutRoutes(input, edgeDefs, ancestors, edges, bad)) {
    if (!rerouted.includes(id)) rerouted.push(id);
    if (!detoured.includes(id)) detoured.push(id);
  }
  placeLabels(input, edgeDefs, edges, new Set(rerouted));
  return { edges, stats: { rerouted, failed, detoured, ms: Math.round((globalThis.performance ?? Date).now() - t) } };
}

/** Remove needless zigzags without introducing intersections or coincident lanes. */
function shortcutRoutes(input: RouteInput, defs: EdgeDef[], ancestors: (id: string) => string[], edges: RouteInput['edges'], bad: (e: EdgeDef, pts: Pt[]) => boolean): string[] {
  const changed: string[] = [];
  const defsById = new Map(defs.map(d => [d.id, d]));
  const order = defs.filter(e => edges[e.id]?.points.length >= 3).sort((a, b) => edges[b.id].points.length - edges[a.id].points.length);
  const boxes = [...Object.values(input.nodes), ...Object.values(input.groups)];
  const points = Object.values(edges).flatMap(e => e.points);
  const bounds = { x0: Math.min(...boxes.map(b => b.x), ...points.map(p => p.x)), x1: Math.max(...boxes.map(b => b.x + b.width), ...points.map(p => p.x)),
    y0: Math.min(...boxes.map(b => b.y), ...points.map(p => p.y)), y1: Math.max(...boxes.map(b => b.y + b.height), ...points.map(p => p.y)) };
  const overlap = (a: Pt, b: Pt, c: Pt, d: Pt) => {
    if (Math.abs(a.y - b.y) < 0.5 && Math.abs(c.y - d.y) < 0.5 && Math.abs(a.y - c.y) <= 3)
      return Math.max(0, Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)));
    if (Math.abs(a.x - b.x) < 0.5 && Math.abs(c.x - d.x) < 0.5 && Math.abs(a.x - c.x) <= 3)
      return Math.max(0, Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)));
    return 0;
  };
  for (const e of order) {
    const edge = edges[e.id], source = input.nodes[e.from], target = input.nodes[e.to];
    if (!source || !target || e.from === e.to || bad(e, edge.points)) continue;
    const others: (Seg & { sameEnd: boolean })[] = [];
    for (const [id, line] of Object.entries(edges)) {
      if (id === e.id) continue;
      const od = defsById.get(id), sameEnd = !!od && (od.from === e.from || od.to === e.to);
      for (let k = 1; k < line.points.length; k++) others.push({ a: line.points[k - 1], b: line.points[k], id, sameEnd });
    }
    const af = ancestors(e.from), at = ancestors(e.to);
    const common = af.filter(id => at.includes(id)).map(id => input.groups[id]).filter(Boolean);
    const boundaryGroups = [...new Set([...af, ...at])].filter(id => !(af.includes(id) && at.includes(id))).map(id => input.groups[id]).filter(Boolean);
    const withinCommon = (pts: Pt[]) => common.every(r => pts.every(p => p.x >= r.x - 0.5 && p.x <= r.x + r.width + 0.5 && p.y >= r.y - 0.5 && p.y <= r.y + r.height + 0.5));
    const withinBounds = (pts: Pt[]) => pts.every(p => p.x >= bounds.x0 && p.x <= bounds.x1 && p.y >= bounds.y0 && p.y <= bounds.y1);
    const score = (pts: Pt[]) => {
      let cross = 0, over = 0, len = 0;
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1], b = pts[k];
        len += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
        for (const sg of others) {
          if (properCross(a, b, sg.a, sg.b)) cross++;
          if (!sg.sameEnd) over += overlap(a, b, sg.a, sg.b);
        }
      }
      return { cross, over, len };
    };
    let cur = edge.points, curr = score(cur), did = false;
    let borders = boundaryGroups.map(b => borderChanges(cur, b));
    const direction = (a: Pt, b: Pt) => {
      const dx = b.x - a.x, dy = b.y - a.y;
      if (Math.abs(dx) >= 0.5 && Math.abs(dy) >= 0.5) return -1;
      return Math.abs(dx) >= 0.5 ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3);
    };
    const startDirection = direction(cur[0], cur[1]);
    const endDirection = direction(cur[cur.length - 2], cur[cur.length - 1]);
    if (startDirection < 0 || endDirection < 0) continue;
    const onPortSide = (p: Pt, b: Box, dir: number, sourceEnd: boolean) => {
      const d = sourceEnd ? dir : (dir + 2) % 4;
      if (d === 0) return Math.abs(p.x - b.x - b.width) < 0.5 && p.y > b.y && p.y < b.y + b.height;
      if (d === 1) return Math.abs(p.y - b.y - b.height) < 0.5 && p.x > b.x && p.x < b.x + b.width;
      if (d === 2) return Math.abs(p.x - b.x) < 0.5 && p.y > b.y && p.y < b.y + b.height;
      return Math.abs(p.y - b.y) < 0.5 && p.x > b.x && p.x < b.x + b.width;
    };
    for (;;) {
      let best: { pts: Pt[]; cross: number; over: number; len: number } | undefined;
      for (let i = 0; i + 3 < cur.length; i++) for (let j = i + 3; j < cur.length; j++) {
        const a = cur[i], b = cur[j];
        const mids = [
          [{ x: a.x, y: b.y }], [{ x: b.x, y: a.y }],
          [{ x: (a.x + b.x) / 2, y: a.y }, { x: (a.x + b.x) / 2, y: b.y }],
          [{ x: a.x, y: (a.y + b.y) / 2 }, { x: b.x, y: (a.y + b.y) / 2 }],
        ];
        for (const mid of mids) {
          const pts = compress([...cur.slice(0, i + 1), ...mid, ...cur.slice(j)]);
          if (pts.length < 2 || pts.length >= cur.length || (best && pts.length > best.pts.length) || !withinCommon(pts)) continue;
          if (direction(pts[0], pts[1]) !== startDirection || direction(pts[pts.length - 2], pts[pts.length - 1]) !== endDirection) continue;
          if (polyHits(pts, toR(source)) || polyHits(pts, toR(target)) || bad(e, pts)) continue;
          const s = score(pts);
          if (s.cross > curr.cross || s.over > curr.over + 0.01 || s.len > curr.len + 0.01) continue;
          if (boundaryGroups.some((b, i) => borderChanges(pts, b) > borders[i])) continue;
          if (!best || pts.length < best.pts.length || (pts.length === best.pts.length && (s.cross < best.cross || (s.cross === best.cross && (s.over < best.over - 0.01 || (Math.abs(s.over - best.over) < 0.01 && s.len < best.len)))))) best = { pts, ...s };
        }
      }
      if (!best) break;
      cur = best.pts; curr = best; borders = boundaryGroups.map(b => borderChanges(cur, b)); did = true;
    }
    // Move an interior segment sideways to reduce crossings and coincident
    // lanes while keeping the ends, bends and diagram bounds unchanged.
    for (let attempts = 0; attempts < 5 && (curr.cross > 0 || curr.over > 1); attempts++) {
      let best: { pts: Pt[]; cross: number; over: number; len: number } | undefined;
      for (let k = 0; k + 1 < cur.length; k++) {
        const a = cur[k], b = cur[k + 1], vert = Math.abs(a.x - b.x) < 0.5;
        const deltas = new Set([-48, -32, -24, -16, -8, 8, 16, 24, 32, 48]);
        for (const sg of others) if (properCross(a, b, sg.a, sg.b)) {
          const lo = vert ? Math.min(sg.a.x, sg.b.x) : Math.min(sg.a.y, sg.b.y);
          const hi = vert ? Math.max(sg.a.x, sg.b.x) : Math.max(sg.a.y, sg.b.y);
          const pos = vert ? a.x : a.y;
          for (const d of [lo - 8 - pos, hi + 8 - pos]) if (Math.abs(d) <= 600) deltas.add(d);
        }
        for (const delta of deltas) {
          const pts = cur.map(p => ({ ...p }));
          if (vert) { pts[k].x += delta; pts[k + 1].x += delta; }
          else { pts[k].y += delta; pts[k + 1].y += delta; }
          const simple = compress(pts);
          if (simple.length < 2 || simple.length > cur.length || !withinCommon(simple) || !withinBounds(simple)) continue;
          if (direction(simple[0], simple[1]) !== startDirection || direction(simple[simple.length - 2], simple[simple.length - 1]) !== endDirection) continue;
          if (k === 0 && !onPortSide(simple[0], source, startDirection, true)) continue;
          if (k + 2 === cur.length && !onPortSide(simple[simple.length - 1], target, endDirection, false)) continue;
          if (polyHits(simple, toR(source)) || polyHits(simple, toR(target)) || bad(e, simple)) continue;
          const s = score(simple);
          if (s.cross > curr.cross || s.len > curr.len + 300) continue;
          if (s.cross === curr.cross && s.over >= curr.over - 1) continue;
          if (s.cross < curr.cross && s.over > curr.over + 500) continue;
          if (boundaryGroups.some((g, i) => borderChanges(simple, g) > borders[i])) continue;
          if (!best || s.cross < best.cross || (s.cross === best.cross && (s.over < best.over - 0.01 || (Math.abs(s.over - best.over) < 0.01 && s.len < best.len)))) best = { pts: simple, ...s };
        }
      }
      if (!best) break;
      cur = best.pts; curr = best; borders = boundaryGroups.map(b => borderChanges(cur, b)); did = true;
    }
    if (did) { edge.points = cur; changed.push(e.id); }
  }
  return changed;
}

/** 标签：压方块/压别的标签/被改线的边 → 沿各段中点找第一个空位（长段优先） */
function placeLabels(input: RouteInput, defs: EdgeDef[], edges: RouteInput['edges'], moved: Set<string>) {
  const nodes = Object.values(input.nodes).map(b => toR(b, 4));
  const placed: R[] = [];
  const boxAt = (x: number, y: number, w: number, h: number): R => ({ x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 });
  const hitR = (r: R, n: R) => r.x0 < n.x1 && r.x1 > n.x0 && r.y0 < n.y1 && r.y1 > n.y0;
  // 组框四条边（外扩 28）+ 组标题区：标签别压在组边线/组标题上
  const BW = 28;
  const borders: R[] = [];
  for (const g of Object.values(input.groups) as (Box & { titleH?: number; pad?: number })[]) {
    const x1 = g.x + g.width, y1 = g.y + g.height;
    borders.push({ x0: g.x - BW, y0: g.y - BW, x1: x1 + BW, y1: g.y + BW }, { x0: g.x - BW, y0: y1 - BW, x1: x1 + BW, y1: y1 + BW },
      { x0: g.x - BW, y0: g.y - BW, x1: g.x + BW, y1: y1 + BW }, { x0: x1 - BW, y0: g.y - BW, x1: x1 + BW, y1: y1 + BW });
    if (g.titleH) borders.push({ x0: g.x, y0: g.y, x1: x1, y1: g.y + (g.pad ?? 0) + g.titleH });
  }
  const okLoose = (r: R) => !nodes.some(n => hitR(r, n)) && !placed.some(n => hitR(r, n));
  const ok = (r: R) => okLoose(r) && !borders.some(n => hitR(r, n));
  for (const e of defs) {
    const ed = edges[e.id]; if (!ed || !e.label) continue;
    const w = e.labelBox?.width ?? textW(e.label) + 8, h = e.labelBox?.height ?? 20;
    if (!moved.has(e.id) && ok(boxAt(ed.x, ed.y, w, h))) { placed.push(boxAt(ed.x, ed.y, w, h)); continue; }
    const p = ed.points; const cands: [number, number, number][] = [];
    for (let k = 1; k < p.length; k++) {
      const a = p[k - 1], b = p[k]; const len = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; const horiz = Math.abs(a.y - b.y) < 0.5;
      // 横段：标签放线上方；竖段：放线右侧
      for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) {
        const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
        cands.push(horiz ? [x, y - Math.max(14, h / 2 + 4), len] : [x + w / 2 + 6, y, len]);
        cands.push(horiz ? [x, y + Math.max(14, h / 2 + 4), len - 1] : [x - w / 2 - 6, y, len - 1]);
      }
      void mx; void my;
    }
    cands.sort((u, v) => v[2] - u[2]);
    const hit = cands.find(c => ok(boxAt(c[0], c[1], w, h))) ?? cands.find(c => okLoose(boxAt(c[0], c[1], w, h)));
    if (hit) { ed.x = hit[0]; ed.y = hit[1]; }
    placed.push(boxAt(ed.x, ed.y, w, h));
  }
}

/** 跳线：对每个交叉点，在后一条边的水平段上插半圆桥（半径 r）。返回新点列（不改布局缓存）。 */
export function addBridges(order: string[], edges: Record<string, { points: Pt[] }>, r = 7): Record<string, Pt[]> {
  const out: Record<string, Pt[]> = {};
  const vert: Seg[] = [];
  for (const id of order) { const p = edges[id]?.points; if (p) for (let k = 1; k < p.length; k++) if (Math.abs(p[k - 1].x - p[k].x) < 0.5) vert.push({ a: p[k - 1], b: p[k], id }); }
  for (const id of order) {
    const pts = edges[id]?.points; if (!pts) continue;
    const res: Pt[] = [pts[0]];
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      const horiz = Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) > 4 * r;
      if (horiz) {
        const dir = Math.sign(b.x - a.x);
        const xsC = vert.filter(s => s.id !== id && Math.abs(s.a.x - s.b.x) < 0.5 && (s.a.x - a.x) * dir > 2 * r && (b.x - s.a.x) * dir > 2 * r
          && Math.min(s.a.y, s.b.y) < a.y - 0.5 && Math.max(s.a.y, s.b.y) > a.y + 0.5).map(s => s.a.x)
          .sort((u, v) => (u - v) * dir);
        let lastX = -Infinity * dir;
        for (const cx of xsC) {
          if ((cx - lastX) * dir < 2 * r + 2) continue; // 太近的两个交叉合并
          for (let s = 0; s <= 6; s++) { const th = Math.PI * s / 6; res.push({ x: cx - dir * r * Math.cos(th), y: a.y - r * Math.sin(th) }); }
          lastX = cx;
        }
      }
      res.push(b);
    }
    out[id] = res;
  }
  return out;
}
