import { t, type Locale } from "./i18n.mjs";
// 画布点击 → 反查讲解；命中测试（只读禅模式拿不到选择事件，自己算）
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { Lesson } from './types';
import { isOverviewPoint, displayTitle, elementDiagrams, stepDiagram } from './lesson.mjs';

export type NarrationRef = {
  diagram: string;
  stepId: number;
  pointId: string | null;
  /** 子要点序号（1 起，不计 role=overview 的点）；整步为 null；overview 点为 0 */
  pointIndex: number | null;
  kind: 'point' | 'step' | 'intro';
  title: string;
  text: string;
};

/** 建一次倒排索引；顺序与逐个元素反查相同。 */
export function buildRefIndex(lesson: Lesson, locale: Locale = "zh"): Map<string, NarrationRef[]> {
  const buckets = new Map<string, { pts: NarrationRef[]; steps: NarrationRef[]; ovs: NarrationRef[] }>();
  const ids = elementDiagrams(lesson);
  const add = (focus: string[] | undefined, kind: 'pts' | 'steps' | 'ovs', ref: NarrationRef) => {
    for (const id of new Set(focus || [])) {
      let bucket = buckets.get(id);
      if (!bucket) { bucket = { pts: [], steps: [], ovs: [] }; buckets.set(id, bucket); }
      bucket[kind].push(ref);
    }
  };
  for (const s of [...lesson.steps].sort((a, b) => a.id - b.id)) {
    let k = 0;
    (s.points || []).forEach((p) => {
      const ov = isOverviewPoint(p);
      if (!ov) k++;
      if (p.focus?.length) add(p.focus, ov ? 'ovs' : 'pts', { diagram: stepDiagram(lesson, s, p, ids), stepId: s.id, pointId: p.id, pointIndex: ov ? 0 : k, kind: 'point', title: ov ? t(locale, "moduleLocationTitle", { title: displayTitle(s.title) }) : p.title, text: p.text || '' });
    });
    if (s.focus?.length) add(s.focus, 'steps', { diagram: stepDiagram(lesson, s, undefined, ids), stepId: s.id, pointId: null, pointIndex: null, kind: 'step', title: displayTitle(s.title), text: s.narration || '' });
  }
  // 「在总图里的位置」类点排最后：点总图元素优先回到总图本身的讲解
  const out = new Map<string, NarrationRef[]>();
  for (const [id, b] of buckets) out.set(id, [...b.pts, ...b.steps, ...b.ovs]);
  const stepById = new Map(lesson.steps.map(s => [s.id, s]));
  for (const el of [...lesson.nodes, ...lesson.edges, ...(lesson.groups || [])]) {
    if (out.has(el.id)) continue;
    const s = stepById.get(el.step);
    if (s) out.set(el.id, [{ diagram: stepDiagram(lesson, s, undefined, ids), stepId: s.id, pointId: null, pointIndex: null, kind: 'intro', title: displayTitle(s.title), text: s.narration || '' }]);
  }
  return out;
}

/** 反查：子要点 → 步骤 → 引入步；首项为首选。 */
export function findRefs(lesson: Lesson, id: string, locale: Locale = "zh"): NarrationRef[] {
  return buildRefIndex(lesson, locale).get(id) ?? [];
}

/** Markdown 摘要：按段落/字符截断，返回 [摘要, 是否截断] */
export function summarize(md: string, max = 160): [string, boolean] {
  const t = md.trim();
  if (Array.from(t).length <= max) return [t, false];
  const chars = Array.from(t).slice(0, max);
  let cut = chars.join('');
  const br = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('。'), cut.lastIndexOf('；'));
  if (br > max * 0.5) cut = cut.slice(0, br + 1);
  // 别留下未闭合的 ` 或 **
  if ((cut.match(/`/g) || []).length % 2) cut = cut.replace(/`([^`]*)$/, '$1');
  if ((cut.match(/\*\*/g) || []).length % 2) cut = cut.replace(/\*\*([^*]*)$/, '$1');
  return [cut.trimEnd() + ' …', true];
}

const distSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const dx = bx - ax, dy = by - ay; const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

export function distToPolyline(points: readonly (readonly [number, number])[], x: number, y: number) {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) best = Math.min(best, distSeg(x, y, points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]));
  return best;
}

/** 解析流动层 path 的 d（M/L 折线）为点列。 */
export function parsePathPoints(d: string | null | undefined): [number, number][] {
  const nums = d?.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)?.map(Number).filter(n => Number.isFinite(n)) ?? [];
  const pts: [number, number][] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
  return pts;
}

/** 在命中半径内取离点最近的一条；并列取先出现的。maxDist 与描边半宽同单位。 */
export function nearestFlowHit(hits: readonly { id: string; points: readonly (readonly [number, number])[]; maxDist: number }[], x: number, y: number): string | null {
  let best: string | null = null, bestD = Infinity;
  for (const hit of hits) {
    const d = distToPolyline(hit.points, x, y);
    if (d <= hit.maxDist && d < bestD) { bestD = d; best = hit.id; }
  }
  return best;
}

export function toScenePoint(clientX: number, clientY: number, state: {
  offsetLeft: number; offsetTop: number; scrollX: number; scrollY: number; zoom: { value: number };
}) {
  const zoom = Number(state.zoom.value) || 1;
  return { x: (clientX - state.offsetLeft) / zoom - state.scrollX, y: (clientY - state.offsetTop) / zoom - state.scrollY, zoom };
}

export type ModuleChipHit = { target: string; name: string; owner: string };

export function isCanvasTap(down: { x: number; y: number; moved: boolean; touch: boolean }, x: number, y: number, button: number, remainingPointers: number) {
  const distance = Math.hypot(x - down.x, y - down.y);
  return !down.moved && !remainingPointers && button === 0 && (down.touch ? distance <= 8 : distance < 4);
}

/** 模块标签优先于底下的节点和组；只用背景矩形作命中区域。 */
export function hitModuleChip(elements: readonly ExcalidrawElement[], x: number, y: number, ids: Set<string>): ModuleChipHit | null {
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i], data = el.customData;
    if (el.isDeleted || el.type !== 'rectangle' || !data?.dlModuleChip) continue;
    const { dlModuleTarget: target, dlModuleName: name, dlOwner: owner } = data;
    if (typeof target !== 'string' || typeof name !== 'string' || typeof owner !== 'string' || !ids.has(target) || !ids.has(owner)) continue;
    const left = Math.min(el.x, el.x + el.width), top = Math.min(el.y, el.y + el.height);
    if (x >= left && x <= left + Math.abs(el.width) && y >= top && y <= top + Math.abs(el.height)) return { target, name, owner };
  }
  return null;
}

/** 与讲解链接共用跳转回调；只在未点中标签时才反查普通元素。 */
export function dispatchCanvasClick(
  chip: ModuleChipHit | null,
  elementAtPoint: () => string | null,
  followLink: (ids: string[]) => void,
  openElement: (id: string) => void,
  clear: () => void,
) {
  if (chip) { followLink([chip.target]); return; }
  const id = elementAtPoint();
  if (id) openElement(id); else clear();
}

/**
 * 命中测试（场景坐标）。从最上层往下找；文字映射到容器/所属元素；
 * 组框只在边框附近或标题文字上才算命中，组内空白不算。返回课程元素 id。
 */
export function hitTest(elements: readonly ExcalidrawElement[], x: number, y: number, zoom: number, ids: Set<string>): string | null {
  const tol = 8 / zoom; // 屏幕 8px
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i] as ExcalidrawElement & { containerId?: string | null; points?: readonly (readonly [number, number])[] };
    if (el.isDeleted || el.customData?.dlHighlight || el.customData?.dlDecor) continue;
    const x0 = Math.min(el.x, el.x + el.width), y0 = Math.min(el.y, el.y + el.height);
    const w = Math.abs(el.width), h = Math.abs(el.height);
    const inBox = (m: number) => x >= x0 - m && x <= x0 + w + m && y >= y0 - m && y <= y0 + h + m;
    if (el.type === 'text') {
      if (!inBox(2 / zoom)) continue;
      const owner = el.containerId || (el.customData?.dlOwner as string | undefined);
      if (owner && ids.has(owner)) return owner;
      continue;
    }
    if (!ids.has(el.id)) continue;
    if (el.type === 'arrow' || el.type === 'line') {
      const p = el.points || [];
      for (let k = 0; k + 1 < p.length; k++) if (distSeg(x, y, el.x + p[k][0], el.y + p[k][1], el.x + p[k + 1][0], el.y + p[k + 1][1]) <= tol) return el.id;
      continue;
    }
    if (el.customData?.dlGroup) {
      if (!inBox(tol)) continue;
      const nearEdge = x <= x0 + tol || x >= x0 + w - tol || y <= y0 + tol || y >= y0 + h - tol;
      if (nearEdge) return el.id;
      continue; // 组内空白：继续往下（不会命中别的）
    }
    if (!inBox(0)) continue;
    const cx = x0 + w / 2, cy = y0 + h / 2;
    if (el.type === 'ellipse') { if (((x - cx) / (w / 2)) ** 2 + ((y - cy) / (h / 2)) ** 2 <= 1.05) return el.id; continue; }
    if (el.type === 'diamond') { if (Math.abs(x - cx) / (w / 2) + Math.abs(y - cy) / (h / 2) <= 1.05) return el.id; continue; }
    return el.id;
  }
  return null;
}

// —— popover 避让 ——
export type Rect = { x: number; y: number; w: number; h: number };
export type PlaceCandidate = { name: string; x: number; y: number; overlap: number };
export type Placement = { x: number; y: number; overlap: number; name: string; candidates: PlaceCandidate[] };

export const interArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * 在 safe 区内给 w×h 的卡片找位置，避开 obstacles（已含被点元素）。
 * 候选顺序：右、左、下、上（相对所有障碍并集），再可视区四角（右上/左上/右下/左下）；
 * 第一个零重叠的胜出，否则取重叠面积最小（并列取靠前）。重叠按障碍外扩 gap 计算。
 */
export function placeAvoiding(obstacles: Rect[], anchor: Rect, size: { w: number; h: number }, safe: Rect, gap = 12): Placement {
  const { w, h } = size;
  const vis = obstacles.filter(o => interArea(o, safe) > 0);
  const all = [...vis, anchor];
  const U = all.reduce((u, r) => ({ x: Math.min(u.x, r.x), y: Math.min(u.y, r.y), r: Math.max(u.r, r.x + r.w), b: Math.max(u.b, r.y + r.h) }),
    { x: Infinity, y: Infinity, r: -Infinity, b: -Infinity });
  const cx = anchor.x + anchor.w / 2;
  const clampX = (x: number) => Math.max(safe.x, Math.min(safe.x + safe.w - w, x));
  const clampY = (y: number) => Math.max(safe.y, Math.min(safe.y + safe.h - h, y));
  const raw: [string, number, number][] = [
    ['right', U.r + gap, anchor.y],
    ['left', U.x - gap - w, anchor.y],
    ['below', cx - w / 2, U.b + gap],
    ['above', cx - w / 2, U.y - gap - h],
    ['top-right', Infinity, -Infinity],
    ['top-left', -Infinity, -Infinity],
    ['bottom-right', Infinity, Infinity],
    ['bottom-left', -Infinity, Infinity],
  ];
  const inflated = all.map(o => ({ x: o.x - gap, y: o.y - gap, w: o.w + gap * 2, h: o.h + gap * 2 }));
  const candidates = raw.map(([name, x, y]) => {
    const r = { x: clampX(x), y: clampY(y), w, h };
    return { name, x: r.x, y: r.y, overlap: Math.round(inflated.reduce((s, o) => s + interArea(r, o), 0)) };
  });
  let best = candidates[0];
  for (const c of candidates) { if (best.overlap === 0) break; if (c.overlap < best.overlap) best = c; }
  return { ...best, candidates };
}
