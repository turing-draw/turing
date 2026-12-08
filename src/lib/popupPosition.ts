import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { elementBounds } from './pointFraming.ts';

export type PopupSide = 'right' | 'left' | 'bottom' | 'top' | 'none';
export type PopupRect = { x: number; y: number; width: number; height: number };
export type PopupPlacement = { x: number; y: number; side: PopupSide; tail: number; visible: boolean; oversized: boolean };
export const POPUP_VIEW_PAD = 14;

/** 视口内可放卡片的盒子：上/下预留条和四周边距之内。 */
export function popupMaxBox(view: { width: number; height: number; top: number; bottom: number }) {
  const minX = POPUP_VIEW_PAD, minY = Math.max(POPUP_VIEW_PAD, view.top);
  const maxX = view.width - POPUP_VIEW_PAD, maxBottom = view.height - view.bottom;
  return { minX, minY, maxX, maxBottom, maxWidth: Math.max(0, maxX - minX), maxHeight: Math.max(0, maxBottom - minY) };
}

/** 把卡片宽高夹进视口（和可选的上下限）。小窗口时以视口为准，保证能完整放下。 */
export function fitPopupSize(card: { width: number; height: number }, view: { width: number; height: number; top: number; bottom: number },
  limits?: { minWidth?: number; minHeight?: number; maxWidth?: number; maxHeight?: number }) {
  const box = popupMaxBox(view);
  const maxW = Math.min(box.maxWidth, limits?.maxWidth ?? Infinity);
  const maxH = Math.min(box.maxHeight, limits?.maxHeight ?? Infinity);
  const minW = Math.min(limits?.minWidth ?? 0, maxW), minH = Math.min(limits?.minHeight ?? 0, maxH);
  return { width: Math.min(Math.max(minW, card.width), maxW), height: Math.min(Math.max(minH, card.height), maxH) };
}

/** Same subjects as the renderer's explicit highlight, including bound labels. */
export function projectPopupFocus(elements: readonly ExcalidrawElement[], ids: readonly string[],
  state: { scrollX: number; scrollY: number; zoom: { value: number }; offsetLeft: number; offsetTop: number },
  wrap: { left: number; top: number }): PopupRect | null {
  const selected = new Set(ids);
  const bounds = elementBounds(elements.filter(el => !el.customData?.dlDecor && !el.customData?.dlModuleChip &&
    (selected.has(el.id) || ('containerId' in el && !!el.containerId && selected.has(el.containerId)))));
  if (!bounds) return null;
  const z = Number(state.zoom.value);
  return { x: (bounds.minX + state.scrollX) * z + state.offsetLeft - wrap.left,
    y: (bounds.minY + state.scrollY) * z + state.offsetTop - wrap.top,
    width: (bounds.maxX - bounds.minX) * z, height: (bounds.maxY - bounds.minY) * z };
}

export const popupIntersects = (a: PopupRect, b: PopupRect, gap = 0) =>
  a.x < b.x + b.width + gap && a.x + a.width + gap > b.x && a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;

/** 当前高亮之外、屏内可见的节点和连线（屏幕坐标）。模块底框这类大容器不算遮挡对象。 */
export function projectPopupObstacles(elements: readonly ExcalidrawElement[], exclude: readonly string[],
  state: { scrollX: number; scrollY: number; zoom: { value: number }; offsetLeft: number; offsetTop: number },
  wrap: { left: number; top: number }, view: { width: number; height: number }): PopupObstacle[] {
  const skip = new Set(exclude), out: PopupObstacle[] = [];
  const z = Number(state.zoom.value), limit = view.width * view.height * .25;
  for (const el of elements) {
    if (el.isDeleted || el.customData?.dlDecor || el.customData?.dlModuleChip || skip.has(el.id)) continue;
    if ('containerId' in el && el.containerId) continue;
    const b = elementBounds([el]);
    if (!b) continue;
    const r = { x: (b.minX + state.scrollX) * z + state.offsetLeft - wrap.left, y: (b.minY + state.scrollY) * z + state.offsetTop - wrap.top,
      width: (b.maxX - b.minX) * z, height: (b.maxY - b.minY) * z };
    if (r.x > view.width || r.y > view.height || r.x + r.width < 0 || r.y + r.height < 0 || r.width * r.height > limit) continue;
    const edge = el.type === 'arrow' || el.type === 'line';
    if (edge) {
      // 水平/竖直连线的几何包围盒宽或高为 0；按描边给一个最小可见厚度，否则遮挡面积恒为 0。
      const t = Math.max(6, (el.strokeWidth ?? 1) * z);
      if (r.width < t) { r.x -= (t - r.width) / 2; r.width = t; }
      if (r.height < t) { r.y -= (t - r.height) / 2; r.height = t; }
    }
    out.push({ ...r, kind: edge ? 'edge' : 'node' });
  }
  return out;
}

const overlapArea = (a: PopupRect, b: PopupRect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const rectGap = (a: PopupRect, b: PopupRect) => Math.hypot(
  Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width)), Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height)));

/** 画布上会被卡片挡住的其他可见对象（屏幕坐标）；节点比连线重要。 */
export type PopupObstacle = PopupRect & { kind: 'node' | 'edge' };
export type PopupOptions = {
  /** 当前取景之外的可见节点和连线，用于「最少遮挡」打分。 */
  obstacles?: readonly PopupObstacle[];
  /** 上一次选中的候选；分差不大时保持不动（迟滞），避免卡片来回跳。 */
  previousKey?: string | null;
};
export type ScoredPlacement = PopupPlacement & { key: string; score: number };

// 打分权重：遮挡最重（当前元素 > 完整高亮 > 节点 > 连线），其次距离和对齐；候选都先夹进视口。
const W_HIGHLIGHT = 40, W_ANCHOR = 200, W_NODE = 6, W_EDGE = 1.5, W_DIST = 1 / 160, W_ALIGN = 1 / 800, HYSTERESIS = 0.25;

/**
 * 「最少遮挡」定位（00:48 / 01:16）。硬约束只有两条：不盖住当前元素（用户点的节点或当前子点锚点），
 * 不出视口（候选都先夹进视口）。完整高亮、其他节点、连线都是软罚分：在锚点上下左右 × 起/中/末对齐
 * 的候选里挑遮挡最少、离得最近的，带迟滞。没有不盖当前元素的候选才退到镜头预留条；预留条也会盖住
 * 当前元素时，选全部位置里遮挡最少的那个。卡片不因此收起，只在锚点整个离屏时收起。
 * 范围过大（>45%）时候选是视口四角，同样按遮挡打分。
 */
export function placePopup(anchor: PopupRect | null, highlight: PopupRect | null, wanted: { width: number; height: number },
  view: { width: number; height: number; top: number; bottom: number }, preferred: PopupSide = 'right',
  reserved: 'right' | 'bottom' = 'right', options: PopupOptions = {}): ScoredPlacement {
  const pad = POPUP_VIEW_PAD, gap = 20;
  const card = fitPopupSize(wanted, view);
  const box = popupMaxBox(view);
  const minY = box.minY, maxY = Math.max(minY, box.maxBottom - card.height);
  const maxX = Math.max(box.minX, box.maxX - card.width);
  const clampX = (x: number) => Math.max(pad, Math.min(maxX, x));
  const clampY = (y: number) => Math.max(minY, Math.min(maxY, y));
  const oversized = !!anchor && (anchor.width > view.width * .45 || anchor.height > view.height * .45);
  const corner = { x: maxX, y: maxY, side: 'none' as const, tail: 0, visible: true, oversized, key: 'corner-br', score: 0 };
  if (!anchor) return corner;
  // 离屏判断用整个画布；top/bottom 只是卡片避让顶部标签和底部控件的预留。
  const viewport = { x: 0, y: 0, width: view.width, height: view.height };
  if (!popupIntersects(anchor, viewport)) return { ...corner, visible: false };
  const area = card.width * card.height;
  const cx = anchor.x + anchor.width / 2, cy = anchor.y + anchor.height / 2;
  // 只有水平/竖直连线时包围盒高或宽为 0，重叠面积恒为 0；按可见描边给最小厚度。
  const thick = (r: PopupRect): PopupRect => ({ x: r.width < 12 ? r.x - (12 - r.width) / 2 : r.x, y: r.height < 12 ? r.y - (12 - r.height) / 2 : r.y,
    width: Math.max(12, r.width), height: Math.max(12, r.height) });
  const subject = thick(highlight ?? anchor);
  type Candidate = { key: string; side: PopupSide; x: number; y: number };
  const candidates: Candidate[] = [];
  // 范围过大时也先试贴边；四角只作为大范围的补充候选（贴边都盖住当前元素时才用）。
  // 四角对所有尺寸都列出：贴边和预留条都放不下时，按遮挡评分参与最后的比较（review #406）。
  {
    for (const [key, x, y] of [['corner-br', maxX, maxY], ['corner-bl', pad, maxY], ['corner-tr', maxX, minY], ['corner-tl', pad, minY]] as const)
      candidates.push({ key, side: 'none', x, y });
  }
  {
    const sides = [...new Set([preferred === 'none' ? 'right' : preferred, 'right', 'left', 'bottom', 'top'])] as Exclude<PopupSide, 'none'>[];
    // 先围着当前元素列候选；高亮比当前元素大（且不铺满视口）时，再围着高亮框列一组，
    // 这样贴着高亮外沿也能找到不压高亮的位置。
    const bases: [string, PopupRect][] = [['', anchor]];
    if (highlight && (highlight.width > anchor.width + 1 || highlight.height > anchor.height + 1)
      && highlight.width <= view.width * .45 && highlight.height <= view.height * .45) bases.push(['h-', highlight]);
    for (const [prefix, b] of bases) for (const side of sides) for (const align of ['center', 'start', 'end'] as const) {
      const bx = b.x + b.width / 2, by = b.y + b.height / 2;
      if (side === 'right' || side === 'left') {
        const x = side === 'right' ? b.x + b.width + gap : b.x - gap - card.width;
        const y = align === 'center' ? by - card.height / 2 : align === 'start' ? b.y : b.y + b.height - card.height;
        candidates.push({ key: `${prefix}${side}-${align}`, side, x: clampX(x), y: clampY(y) });
      } else {
        const y = side === 'bottom' ? b.y + b.height + gap : b.y - gap - card.height;
        const x = align === 'center' ? bx - card.width / 2 : align === 'start' ? b.x : b.x + b.width - card.width;
        candidates.push({ key: `${prefix}${side}-${align}`, side, x: clampX(x), y: clampY(y) });
      }
    }
  }
  // 预留条（横屏右侧、竖屏底部）作为最后一级候选。
  const strip: Candidate = reserved === 'bottom'
    ? { key: 'strip', side: 'none', x: clampX(cx - card.width / 2), y: maxY }
    : { key: 'strip', side: 'none', x: maxX, y: clampY(cy - card.height / 2) };
  const score = (c: Candidate) => {
    const rect = { x: c.x, y: c.y, ...card };
    let nodes = 0, edges = 0;
    for (const o of options.obstacles ?? []) {
      const f = overlapArea(rect, o) / area;
      if (o.kind === 'node') nodes += f; else edges += f;
    }
    const along = c.side === 'right' || c.side === 'left' ? Math.abs(c.y + card.height / 2 - cy) : Math.abs(c.x + card.width / 2 - cx);
    return W_HIGHLIGHT * overlapArea(rect, subject) / area + W_NODE * Math.min(1, nodes) + W_EDGE * Math.min(1, edges)
      + W_ANCHOR * overlapArea(rect, anchor) / area
      + (c.side === 'none' ? 0 : W_DIST * rectGap(rect, anchor) + W_ALIGN * along);
  };
  const pick = (c: Candidate & { score: number }): ScoredPlacement => {
    const rawTail = c.side === 'right' || c.side === 'left' ? cy - c.y : cx - c.x;
    const limit = c.side === 'right' || c.side === 'left' ? card.height : card.width;
    return { x: c.x, y: c.y, side: c.side, tail: c.side === 'none' ? 0 : Math.max(22, Math.min(limit - 22, rawTail)),
      visible: true, oversized, key: c.key, score: c.score };
  };
  const scored = candidates.map(c => ({ ...c, score: score(c), clear: !popupIntersects({ x: c.x, y: c.y, ...card }, anchor, 8) }));
  const clear = scored.filter(c => c.clear);
  const beside = clear.filter(c => c.side !== 'none').sort((a, b) => a.score - b.score);
  if (beside.length) {
    const previous = options.previousKey ? beside.find(c => c.key === options.previousKey) : undefined;
    return pick(previous && previous.score <= beside[0].score + HYSTERESIS ? previous : beside[0]);
  }
  // 贴边都会盖住当前元素：普通大小先退预留条，再试四角；都不行取全部位置中遮挡最少的。
  const stripScored = { ...strip, score: score(strip) };
  if (!oversized && !popupIntersects({ x: strip.x, y: strip.y, ...card }, anchor, 8)) return pick(stripScored);
  const corners = clear.sort((a, b) => a.score - b.score);
  if (corners.length) return pick(corners[0]);
  return pick([...scored, ...(oversized ? [] : [stripScored])].sort((a, b) => a.score - b.score)[0]);
}

/**
 * 卡片位置不动时让指针对准当前子点的取景主体（11-12 19:15）：主体在卡片哪一侧，尖就长在哪条边上、
 * 沿边对准主体（夹在离角 22px 内）。主体和卡片重叠时返回 null（保持原指针）。
 */
export function aimPopupTail(card: PopupRect, target: PopupRect): { side: Exclude<PopupSide, 'none'>; tail: number } | null {
  const gl = card.x - (target.x + target.width), gr = target.x - (card.x + card.width);
  const gt = card.y - (target.y + target.height), gb = target.y - (card.y + card.height);
  const h = Math.max(gl, gr), v = Math.max(gt, gb);
  if (h < 0 && v < 0) return null;
  const along = (lo: number, len: number, tlo: number, tlen: number) => {
    const a = Math.max(lo + 22, tlo), b = Math.min(lo + len - 22, tlo + tlen);
    const c = a <= b ? Math.max(a, Math.min(b, tlo + tlen / 2)) : tlo + tlen / 2;
    return Math.max(22, Math.min(len - 22, c - lo));
  };
  // 横向分开且（竖向有重叠或横向离得更远）时尖在左右边，否则在上下边。
  if (h >= 0 && (v < 0 || h >= v)) return { side: gl >= 0 ? 'right' : 'left', tail: along(card.y, card.height, target.y, target.height) };
  return { side: gt >= 0 ? 'bottom' : 'top', tail: along(card.x, card.width, target.x, target.width) };
}
