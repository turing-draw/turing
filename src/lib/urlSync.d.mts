import type { LessonStep } from './types';

export interface EncodedPosition {
  step: number;
  point: number | null;
}

export function positionToParams(
  steps: readonly LessonStep[] | null | undefined,
  stepId: number,
  pointId: string | null,
  overview?: boolean,
): EncodedPosition | null;

export function buildPositionUrl(
  currentHref: string,
  steps: readonly LessonStep[] | null | undefined,
  stepId: number,
  pointId: string | null,
  overview?: boolean,
): string;

export function syncDeepLinkUrl(
  loc: Pick<Location, 'href'> | null | undefined,
  historyObj: Pick<History, 'replaceState' | 'state'> | null | undefined,
  steps: readonly LessonStep[] | null | undefined,
  stepId: number,
  pointId: string | null,
  overview?: boolean,
): boolean;
