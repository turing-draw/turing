import type { FontFamilyValues } from '@excalidraw/excalidraw/element/types';

export type CanvasFontStyle = 'hand' | 'normal';
export interface CanvasFontSpec {
  readonly family: string;
  readonly descriptor: string;
}

export const CANVAS_FONT_KEY: string;
export const DEFAULT_CANVAS_FONT: CanvasFontStyle;
export const CANVAS_FONT_STYLES: readonly CanvasFontStyle[];
export const CANVAS_FONT_FAMILY: Readonly<Record<CanvasFontStyle, FontFamilyValues>>;

type StorageAccess = () => Pick<Storage, 'getItem' | 'setItem'> | undefined;

export function normalizeCanvasFont(value: unknown): CanvasFontStyle;
export function readCanvasFont(getStorage?: StorageAccess): CanvasFontStyle;
export function writeCanvasFont(style: CanvasFontStyle, getStorage?: StorageAccess): void;
export function canvasFontFamily(style?: CanvasFontStyle): FontFamilyValues;
export function canvasFontSpecs(style?: CanvasFontStyle): readonly CanvasFontSpec[];
