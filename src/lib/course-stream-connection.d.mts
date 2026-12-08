import type { CourseScope, CourseSession } from './course-cache-schema.mjs';
import type { CourseStreamState } from './course-stream-state.mjs';
import type { TeachingActionEvent } from './teaching-actions.mjs';
export interface CourseConnectionStatus {
  phase: 'connecting' | 'awaiting-snapshot' | 'live' | 'disconnected' | 'auth-required' | 'storage-error';
  reason: string | null;
}
export function rendererRejected(result: unknown): boolean;
export function connectCourseStream(options: {
  scope: CourseScope;
  state: CourseStreamState;
  onSession: (session: CourseSession & { ok: true; courseRevision: string }, isCurrent: () => boolean) => unknown | Promise<unknown>;
  onAction?: (action: Readonly<TeachingActionEvent>, metadata: { expiresAt: number }) => void;
  onCancel?: (reason: string) => void;
  onStatus?: (status: CourseConnectionStatus) => void;
  fetchImpl?: typeof fetch;
  createEventSource?: (url: string) => EventSource;
  doc?: Document;
  networkTarget?: EventTarget & { readonly navigator?: Pick<Navigator, 'onLine'> };
  now?: () => number;
  setTimeoutImpl?: typeof setTimeout;
  clearTimeoutImpl?: typeof clearTimeout;
}): { retry(): void; stop(): void };
