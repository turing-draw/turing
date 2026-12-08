// 渲染期避让（只改显示位置，不改课程、不改布局缓存）：
// ELK/fixRoutes 按估算字宽给连线标签留位，只避开方块和别的标签；真正画出来的字宽由 Excalidraw 实测，
// 且别的连线、组框、组标题、模块标签都不算障碍，于是会出现字压线、字压字。
// 这里拿 Excalidraw 实测的元素框，把压到东西的连线标签（连同它的源码名）、模块标签和组标题挪到附近的空位。
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { clipLen, markerRect, segmentsOf, shapeArea, textRect } from './overlapGeom.mjs';

type R = { x0: number; y0: number; x1: number; y1: number };
type Pt = { x: number; y: number };
type El = ExcalidrawElement & { text?: string; containerId?: string | null; points?: readonly (readonly number[])[]; fontSize?: number; lineHeight?: number };
type Block = { ids: string[]; texts: El[]; owner: string; kind: 'edge' | 'chip' | 'title'; dx: number; dy: number };

const CLEAR = 3; // 文字四周至少留 3px
const ownerOf = (el: El) => (el.containerId || (el.customData?.dlOwner as string | undefined)) ?? null;
const grow = (r: R, d: number): R => ({ x0: r.x0 - d, y0: r.y0 - d, x1: r.x1 + d, y1: r.y1 + d });
const shift = (r: R, dx: number, dy: number): R => ({ x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy });
const hit = (a: R, b: R) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const area = (a: R, b: R) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

export function avoidOverlaps<T extends ExcalidrawElement>(input: readonly T[], nodeIds: Set<string>, groupTitleIds: Map<string, string>, markerEdges: Set<string> = new Set()): T[] {
  const elements = input as unknown as El[];
  const live = elements.filter(el => !el.isDeleted);
  const byId = new Map(live.map(el => [el.id, el]));
  const lines = live.filter(el => el.type === 'arrow' || el.type === 'line').map(el => {
    const segs = segmentsOf(el as never);
    const xs = segs.flatMap(([a, b]) => [a.x, b.x]), ys = segs.flatMap(([a, b]) => [a.y, b.y]);
    return { id: el.id, segs, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } as R };
  });
  const shapes = live.filter(el => nodeIds.has(el.id));
  const frames = live.filter(el => el.type === 'rectangle' && el.customData?.dlGroup && !el.customData?.dlFlattened).map(g => {
    const x1 = g.x + g.width, y1 = g.y + g.height;
    return { id: g.id, r: { x0: g.x, y0: g.y, x1, y1 } as R, segs: [[{ x: g.x, y: g.y }, { x: x1, y: g.y }], [{ x: x1, y: g.y }, { x: x1, y: y1 }], [{ x: x1, y: y1 }, { x: g.x, y: y1 }], [{ x: g.x, y: y1 }, { x: g.x, y: g.y }]] as [Pt, Pt][] };
  });
  const titleOwner = new Map([...groupTitleIds].map(([group, title]) => [title, group]));

  // 可移动块：连线标签+源码名一起动；模块标签底块+文字一起动；组标题连同挂在它后面的模块标签一起横移。
  const blocks: Block[] = [];
  const inBlock = new Set<string>();
  const chipParts = (owner: string) => live.filter(el => el.customData?.dlModuleChip && el.customData?.dlOwner === owner);
  for (const [group, titleId] of groupTitleIds) {
    const title = byId.get(titleId); if (!title) continue;
    const chips = nodeIds.has(group) ? [] : chipParts(group);
    const ids = [title.id, ...chips.map(c => c.id)];
    ids.forEach(id => inBlock.add(id));
    blocks.push({ ids, texts: [title, ...chips.filter(c => c.type === 'text')], owner: group, kind: 'title', dx: 0, dy: 0 });
  }
  for (const el of live) {
    if (inBlock.has(el.id) || el.type !== 'text' || el.containerId || el.customData?.dlDecor) continue;
    const owner = ownerOf(el); if (!owner) continue;
    if (el.customData?.dlModuleChip) {
      const parts = chipParts(owner); parts.forEach(p => inBlock.add(p.id));
      blocks.push({ ids: parts.map(p => p.id), texts: parts.filter(p => p.type === 'text'), owner, kind: 'chip', dx: 0, dy: 0 });
    } else if (lines.some(l => l.id === owner)) {
      const parts = live.filter(t => t.type === 'text' && !t.containerId && ownerOf(t) === owner && !t.customData?.dlModuleChip);
      parts.forEach(p => inBlock.add(p.id));
      blocks.push({ ids: parts.map(p => p.id), texts: parts, owner, kind: 'edge', dx: 0, dy: 0 });
    }
  }
  if (!blocks.length) return input as T[];
  const rectOf = (t: El) => grow(textRect(t as never), CLEAR);
  const blockOf = new Map<string, Block>(); blocks.forEach(b => b.ids.forEach(id => blockOf.set(id, b)));
  // 固定文字：节点内文字、装饰文字等不动的字。
  const fixedTexts = live.filter(el => el.type === 'text' && (el.text || '').trim() && !blockOf.has(el.id)).map(rectOf);

  // 交接序号是画布上方的 DOM 标记，位置取连线路径中点；路线横移后要按新路线重算。
  const markerBoxes = () => lines.filter(l => markerEdges.has(l.id)).map(l => {
    const pts = l.segs.length ? [l.segs[0][0], ...l.segs.map(([, z]) => z)] : [];
    return markerRect({ x: 0, y: 0, points: pts.map(q => [q.x, q.y]) });
  }).filter((r): r is R => !!r).map(r => grow(r, 2));
  let markers = markerBoxes();
  const cost = (b: Block, dx: number, dy: number) => {
    let c = 0;
    const own = b.kind === 'edge' ? b.owner : null;
    for (const t of b.texts) {
      const r = shift(rectOf(t), dx, dy);
      for (const l of lines) {
        if (!hit(r, l.box)) continue;
        let len = 0; for (const [a, z] of l.segs) len += clipLen(a, z, r);
        c += len * (l.id === own ? 6 : 10);
      }
      for (const f of frames) {
        if (b.kind === 'title' && f.id === b.owner) continue;
        if (!hit(r, grow(f.r, 1))) continue;
        let len = 0; for (const [a, z] of f.segs) len += clipLen(a, z, r);
        c += len * 4;
      }
      for (const s of shapes) if (s.id !== b.owner && hit(r, { x0: s.x, y0: s.y, x1: s.x + s.width, y1: s.y + s.height })) c += shapeArea(r, s as never) * 2;
      for (const f of fixedTexts) c += area(r, f) * 3;
      for (const m of markers) c += area(r, m) * 3;
      for (const o of blocks) if (o !== b) for (const ot of o.texts) c += area(r, shift(rectOf(ot), o.dx, o.dy)) * 3;
    }
    return c;
  };
  const ownLine = (b: Block) => lines.find(l => l.id === b.owner);
  const candidates = (b: Block): [number, number][] => {
    const box = b.texts.map(rectOf).reduce((u, r) => ({ x0: Math.min(u.x0, r.x0), y0: Math.min(u.y0, r.y0), x1: Math.max(u.x1, r.x1), y1: Math.max(u.y1, r.y1) }));
    const w = box.x1 - box.x0, h = box.y1 - box.y0, cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
    const out: [number, number][] = [];
    if (b.kind === 'title') {
      // 标题只在本组的标题带里横移（组框宽度允许时），不离开所属组。
      const g = byId.get(b.owner); if (!g) return out;
      const maxDx = g.x + g.width - 8 - box.x1;
      for (let dx = 8; dx <= maxDx; dx += 8) out.push([dx, 0]);
      return out;
    }
    // 先沿自己那条线找：横段放上/下，竖段放左/右，紧贴线；再在原位附近小范围挪。
    const line = b.kind === 'edge' ? ownLine(b) : undefined;
    if (line) for (const [a, z] of line.segs) {
      const horiz = Math.abs(a.y - z.y) < 0.5, vert = Math.abs(a.x - z.x) < 0.5;
      if (!horiz && !vert) continue;
      const L = Math.abs(a.x - z.x) + Math.abs(a.y - z.y); if (L < 24) continue;
      for (const f of [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]) {
        const x = a.x + (z.x - a.x) * f, y = a.y + (z.y - a.y) * f;
        if (horiz) out.push([x - cx, y - h / 2 - 2 - cy], [x - cx, y + h / 2 + 2 - cy]);
        else out.push([x + w / 2 + 2 - cx, y - cy], [x - w / 2 - 2 - cx, y - cy]);
      }
    }
    for (const r of [8, 16, 24, 32, 44, 56]) for (const [ux, uy] of [[0, -1], [0, 1], [1, 0], [-1, 0], [1, -1], [-1, -1], [1, 1], [-1, 1]]) out.push([ux * r * (Math.abs(ux) && Math.abs(uy) ? 1 : 1.5), uy * r]);
    return out;
  };
  // 先处理组标题被竖线穿过：多半是跨组连线在标题带里竖直进/出某个节点。在那个节点宽度允许的范围内，
  // 把这段竖线横移到标题文字之外（相邻段必须是横段，只是变长/变短，不新增拐点）。
  // 这条线自己的标签之后会按新线重新找位，所以这里不把它算作障碍。
  const arrowPts = new Map<string, Pt[]>();
  const ptsOf = (id: string) => arrowPts.get(id) ?? segmentsOf(byId.get(id) as never).reduce<Pt[]>((acc, [a, z], k) => (k ? acc.push(z) : acc.push(a, z), acc), []);
  for (const b of blocks) {
    if (b.kind !== 'title') continue;
    const title = b.texts[0], tr = shift(rectOf(title), b.dx, b.dy);
    for (const l of lines) {
      const el = byId.get(l.id)!; if (el.type !== 'arrow') continue;
      const pts = ptsOf(l.id); if (pts.length < 3) continue;
      for (const end of ['end', 'start'] as const) {
        const [p0, p1, p2] = end === 'end' ? [pts[pts.length - 1], pts[pts.length - 2], pts[pts.length - 3]] : [pts[0], pts[1], pts[2]];
        if (Math.abs(p0.x - p1.x) > 0.5 || Math.abs(p1.y - p2.y) > 0.5) continue; // 末段竖、前一段横
        if (clipLen(p0, p1, tr) < 1) continue;
        const bound = (end === 'end' ? (el as unknown as { endBinding?: { elementId: string } }).endBinding : (el as unknown as { startBinding?: { elementId: string } }).startBinding)?.elementId;
        const node = bound ? byId.get(bound) : undefined; if (!node || !nodeIds.has(node.id)) continue;
        const lo = node.x + 14, hi = node.x + node.width - 14;
        const opts: number[] = [];
        for (let x = tr.x1 + 6; x <= hi; x += 6) opts.push(x);
        for (let x = tr.x0 - 6; x >= lo; x -= 6) opts.push(x);
        opts.sort((u, v) => Math.abs(u - p0.x) - Math.abs(v - p0.x));
        const x = opts.find(x => {
          const a = { x, y: p0.y }, z = { x, y: p1.y };
          return !blocks.some(o => o.owner !== l.id && o.texts.some(t => clipLen(a, z, shift(rectOf(t), o.dx, o.dy)) > 0)) && !fixedTexts.some(r => clipLen(a, z, r) > 0)
            && !shapes.some(s => s.id !== node.id && clipLen(a, z, { x0: s.x, y0: s.y, x1: s.x + s.width, y1: s.y + s.height }) > 0);
        });
        if (x === undefined) continue;
        const next = pts.map(q => ({ ...q }));
        if (end === 'end') { next[next.length - 1].x = x; next[next.length - 2].x = x; } else { next[0].x = x; next[1].x = x; }
        arrowPts.set(l.id, next);
        l.segs = next.slice(1).map((q, k) => [next[k], q] as [Pt, Pt]);
        l.box = { x0: Math.min(...next.map(q => q.x)), y0: Math.min(...next.map(q => q.y)), x1: Math.max(...next.map(q => q.x)), y1: Math.max(...next.map(q => q.y)) };
      }
    }
  }
  markers = markerBoxes();
  // 先挪代价大的，挪两轮（第二轮能利用第一轮让出的空位）。
  for (let pass = 0; pass < 2; pass++) {
    const order = blocks.map(b => ({ b, c: cost(b, b.dx, b.dy) })).filter(x => x.c > 0).sort((u, v) => v.c - u.c);
    let moved = false;
    for (const { b } of order) {
      const now = cost(b, b.dx, b.dy); if (now <= 0) continue;
      // 代价优先，其次离原位近；不接受「换个地方继续压」的移动，只接受严格变好。
      let best = { dx: b.dx, dy: b.dy, c: now, s: now * 1000 };
      for (const [dx, dy] of candidates(b)) {
        const c = cost(b, dx, dy), sc = c * 1000 + Math.hypot(dx, dy);
        if (c < now && sc < best.s) best = { dx, dy, c, s: sc };
      }
      if (best.c < now) { b.dx = best.dx; b.dy = best.dy; moved = true; }
    }
    if (!moved) break;
  }
  const delta = new Map<string, [number, number]>();
  for (const b of blocks) if (b.dx || b.dy) for (const id of b.ids) delta.set(id, [Math.round(b.dx), Math.round(b.dy)]);
  if (!delta.size && !arrowPts.size) return input as T[];
  return input.map(el => {
    const pts = arrowPts.get(el.id);
    if (pts) {
      const x0 = pts[0].x, y0 = pts[0].y, xs = pts.map(q => q.x - x0), ys = pts.map(q => q.y - y0);
      return { ...el, x: x0, y: y0, points: pts.map(q => [q.x - x0, q.y - y0]), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys),
        customData: { ...el.customData, dlNudgedRoute: true } };
    }
    const d = delta.get(el.id);
    return d ? { ...el, x: el.x + d[0], y: el.y + d[1], customData: { ...el.customData, dlNudged: d } } : el;
  });
}
