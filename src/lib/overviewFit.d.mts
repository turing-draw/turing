export interface OverviewPad { top: number; bottom: number; side: number; maxZoom: number }
export const OVERVIEW_PAD: OverviewPad;
export const EMBED_OVERVIEW_PAD: OverviewPad;
export interface OverviewBounds { minX: number; minY: number; maxX: number; maxY: number }
export interface OverviewView {
  width: number; height: number;
  insetLeft?: number; insetRight?: number; insetTop?: number; insetBottom?: number;
}
export function overviewCamera(
  bounds: OverviewBounds,
  view: OverviewView,
  options?: { minZoom?: number; centerVertically?: boolean; pad?: OverviewPad },
): { scrollX: number; scrollY: number; zoom: number } | undefined;
