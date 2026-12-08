import type { Lesson } from './types';
import type { NarrationRef } from './canvasPick';
export function nodeStops(lesson: Lesson | null | undefined, refs: NarrationRef[] | undefined): NarrationRef[];
export function initialStop(stops: NarrationRef[], currentStep: number): number;
export function stopNeighbors(stops: NarrationRef[], index: number, currentStep?: number | null): { previous: NarrationRef | null; next: NarrationRef | null };
export function stepHasEdge(lesson: Lesson | null | undefined, stepId: number | null | undefined, edgeId: string | null | undefined): boolean;
export function hopKeepsStep(stops: NarrationRef[] | null | undefined, currentStep: number | null | undefined): boolean;
