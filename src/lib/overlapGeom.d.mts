export type Rect = { x0: number; y0: number; x1: number; y1: number };
export type Pt = { x: number; y: number };
export function textRect(t: { x: number; y: number; width: number; height: number; fontSize?: number; lineHeight?: number; text?: string }, inset?: number): Rect;
export function clipLen(a: Pt, b: Pt, r: Rect): number;
export function segmentsOf(el: { x: number; y: number; points?: readonly (readonly number[])[] }): [Pt, Pt][];
export type Overlaps = {
  textLine: { text: string; line: string; own: boolean; masked: boolean; len: number }[];
  textText: { a: string; b: string; area: number }[];
  textNode: { text: string; node: string; area: number }[];
  textFrame: { text: string; frame: string; len: number }[];
  textMarker: { text: string; marker: string; area: number }[];
};
export function detectOverlaps(elements: readonly Record<string, unknown>[], opts?: { minLine?: number; minArea?: number; nodeIds?: Set<string>; markerEdges?: Set<string> }): Overlaps;
export function shapeArea(r: Rect, s: { type: string; x: number; y: number; width: number; height: number }): number;
export function markerRect(el: { x: number; y: number; points?: readonly (readonly number[])[] }, w?: number, h?: number): Rect | null;
