/// <reference types="vite/client" />
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { OverviewPad } from './lib/overviewFit.mjs';
import type { LessonDiagram } from './lib/types';

export interface TuringViewInsets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

declare global {
  var __dlDirectDraw: ((el: ExcalidrawElement) => boolean) | undefined;
  var __dlRawLines: boolean | undefined;
  var __dlModuleChips: boolean | undefined;

  interface Window {
    __dlApi?: ExcalidrawImperativeAPI;
    __dlViewInsets?: TuringViewInsets;
    __dlFrameInsets?: TuringViewInsets;
    __dlDiag?: { current: string; list: LessonDiagram[]; lastSwitchMs: number };
    __dlLive?: { rev: string; checks: number; applied: number; lastApplyMs: number };
    __dlFrames?: unknown;
    __dlPick?: Record<string, unknown>;
    __dlDeckFocus?: string[];
    __dlDeckOwn?: { x: number; y: number; width: number; height: number } | null;
    __dlDeckAim?: { point: string | null; moved: boolean };
    __dlOverviewPad?: OverviewPad;
    __dlDirectDraw?: (el: ExcalidrawElement) => boolean;
    __dlMotion?: unknown;
    __dlSel?: unknown;
    __dlUiWait?: unknown;
  }
}
