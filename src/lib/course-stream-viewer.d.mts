import type { CourseScope, CourseSession } from './course-cache-schema.mjs';
import type { CourseConnectionStatus } from './course-stream-connection.mjs';
import type { TeachingActionEvent } from './teaching-actions.mjs';
export function startCourseStreamViewer(options: {
  streamId: string;
  onSession: (session: CourseSession & { ok: true; courseRevision: string }, isCurrent: () => boolean) => unknown | Promise<unknown>;
  /** Includes a lesson already committed by the App while its renderer is still becoming ready. */
  hasCourse?: () => boolean;
  onAction?: (action: Readonly<TeachingActionEvent>, metadata: { expiresAt: number }) => void;
  onCancel?: (reason: string) => void;
  onStatus?: (status: CourseConnectionStatus) => void;
  onScopeChange?: (scope: CourseScope | null) => void;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}): { retry(): void; stop(): void };
export function lastScopeKey(streamId: string): string;
