// 总览取景：把图的外框装进视口安全区。
// 水平方向以「左右 inset + side pad」计算缩放，再在 inset 之间居中。
// 垂直方向顶对齐；装得下且要求居中时放在 top/bottom pad 之间的正中。
export const OVERVIEW_PAD = { top: 84, bottom: 28, side: 28, maxZoom: 0.9 };
/** 嵌入整图总览（embed=1&step=0）：不给隐藏顶栏留 84px，允许缩放到 1.0，四周约 12px。 */
export const EMBED_OVERVIEW_PAD = { top: 12, bottom: 12, side: 12, maxZoom: 1 };

/**
 * @param {{ minX: number, minY: number, maxX: number, maxY: number }} bounds
 * @param {{ width: number, height: number, insetLeft?: number, insetRight?: number, insetTop?: number, insetBottom?: number }} view
 * @param {{ minZoom?: number, centerVertically?: boolean, pad?: typeof OVERVIEW_PAD }} [options]
 * @returns {{ scrollX: number, scrollY: number, zoom: number } | undefined}
 */
export function overviewCamera(bounds, view, options = {}) {
  const W = view.width, H = view.height;
  if (!W || !H) return;
  const pad = options.pad ?? OVERVIEW_PAD;
  const insetLeft = view.insetLeft ?? 0, insetRight = view.insetRight ?? 0;
  const insetTop = view.insetTop ?? 0, insetBottom = view.insetBottom ?? 0;
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const top = Math.max(pad.top, insetTop), bottom = Math.max(pad.bottom, insetBottom);
  const raw = Math.min((W - 2 * pad.side - insetRight - insetLeft) / bw, (H - top - bottom) / bh, pad.maxZoom);
  const minimumZoom = options.minZoom ?? 0.1;
  const precision = minimumZoom < 0.1 ? 1000 : 100;
  const zoom = Math.max(minimumZoom, Math.floor(raw * precision) / precision);
  const scrollX = (insetLeft + (W - insetRight - insetLeft) / 2) / zoom - bw / 2 - bounds.minX;
  const slack = H - top - bottom - bh * zoom;
  const scrollY = (top + (options.centerVertically && slack > 0 ? slack / 2 : 0)) / zoom - bounds.minY;
  return { scrollX, scrollY, zoom };
}
