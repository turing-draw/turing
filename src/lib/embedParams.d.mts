import type { LessonStep } from "./types";
export interface StartPosition { step: number; point: number }

interface ViewParamsBase {
  theme: "light" | "dark" | null;
  lang: "zh" | "en" | null;
  /** 打开时点开的位置（1 起算）；null 不动，step 0 为整图总览（不落到第 1 步、不弹出讲解卡）。 */
  start: StartPosition | null;
}

export type ViewParams =
  | (ViewParamsBase & { embed: false; chrome: true })
  | (ViewParamsBase & { embed: true; chrome: boolean });

export function parseViewParams(search: string | URLSearchParams | null | undefined): ViewParams;
export function resolveStart(steps: readonly LessonStep[] | null | undefined, start: StartPosition | null): { stepId: number; pointId: string | null } | null;
export const viewParams: ViewParams;
