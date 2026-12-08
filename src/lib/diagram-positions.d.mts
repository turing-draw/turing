import type { Lesson } from "./types";
export type DiagramPosition = { step: number; point: string | null };
export const DIAGRAM_POSITIONS_PREFIX: string;
export function readDiagramPositions(storage: Pick<Storage, "getItem"> | null | undefined, course: string | null | undefined): Map<string, DiagramPosition>;
export function writeDiagramPositions(storage: Pick<Storage, "setItem"> | null | undefined, course: string | null | undefined, map: Map<string, DiagramPosition>): void;
export function recordDiagramPosition(map: Map<string, DiagramPosition>, lesson: Lesson | null, elementIndex: Map<string, string> | undefined, position: { step: number; point: string | null; diagram: string }): boolean;
export function diagramEntryPosition(map: Map<string, DiagramPosition>, lesson: Lesson | null, elementIndex: Map<string, string> | undefined, diagram: string): (DiagramPosition & { remembered: boolean }) | null;
