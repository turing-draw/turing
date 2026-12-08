import type { Lesson } from "./types";
export function cameraForHistory<T>(diagram: string, current: T, pending: { diagram: string; camera: T | null } | null): T | null;
export function liveAppearIds(previous: Lesson | null, next: Lesson, session: { previousSessionId: string | null; sessionId: string; renderedSessionId: string | null }, pending?: ReadonlySet<string>): Set<string> | undefined;
export function livePosition(previous: Lesson | null, next: Lesson, position: { step: number; point: string | null; diagram: string }): { step: number; point: string | null; diagram: string };
