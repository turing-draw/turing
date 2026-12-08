import type { Locale } from "./i18n.mjs";
import type { LessonStep } from './types';
export type ReadingTarget = { stepId: number; pointId: string | null; label: string };
export function readingSequence(steps: LessonStep[], locale?: Locale): ReadingTarget[];
export function readingNeighbors(steps: LessonStep[], stepId: number, pointId: string | null, locale?: Locale): { previous: ReadingTarget | null; next: ReadingTarget | null };
export function subpointNeighbors(steps: LessonStep[], stepId: number, pointId: string | null, locale?: Locale): { previous: ReadingTarget | null; next: ReadingTarget | null };
export function stepItems(steps: LessonStep[], stepId: number, locale?: Locale): ReadingTarget[];
export function stepItemNeighbors(steps: LessonStep[], stepId: number, pointId: string | null, locale?: Locale): { previous: ReadingTarget | null; next: ReadingTarget | null };
export function stepEntry(steps: LessonStep[], stepId: number, locale?: Locale): ReadingTarget;
