import type { LessonStep } from "./types";
export interface StartPosition { step: number; point: number }
export interface ViewParams {
  embed: boolean;
  /** 为 false 时嵌入模式隐藏目录、设置、状态点和缩放等浮动控件；非嵌入模式始终为 true。 */
  chrome: boolean;
  theme: "light" | "dark" | null;
  lang: "zh" | "en" | null;
  /** 打开时点开的位置（1 起算）；null 不动，step 0 为整图总览（不落到第 1 步、不弹出讲解卡）。 */
  start: StartPosition | null;
}
export function parseViewParams(search: string | URLSearchParams | null | undefined): ViewParams;
export function resolveStart(steps: readonly LessonStep[] | null | undefined, start: StartPosition | null): { stepId: number; pointId: string | null } | null;
export const viewParams: ViewParams;
