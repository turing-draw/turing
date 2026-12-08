import type { CourseCache, CourseCacheLoad } from './course-cache.mjs';
import type { CourseCacheRecord, CourseScope, CourseSession } from './course-cache-schema.mjs';
export interface CourseStreamSnapshot {
  readonly scope: CourseScope | null;
  readonly applied: CourseCacheRecord | null;
  readonly needsSnapshot: boolean;
  readonly reason: string | null;
  readonly cacheStatus: 'empty' | 'disabled' | 'saved' | 'restored' | 'error' | 'corrupt';
  readonly lastError: string | null;
  readonly stopped: boolean;
}
export type CourseStreamResult = { status: 'applied' | 'unchanged'; record: CourseCacheRecord } | { status: 'stale' } | { status: 'rejected'; code: string };
export type CourseRestoreResult = Exclude<CourseCacheLoad, { status: 'hit' }> | { status: 'restored' | 'unchanged'; record: CourseCacheRecord } | { status: 'disabled' | 'stale' };
export interface CourseStreamState {
  getState(): CourseStreamSnapshot;
  setScope(scope: CourseScope | null): void;
  requireSnapshot(code?: string): void;
  restore(): Promise<CourseRestoreResult>;
  applySnapshot(value: unknown, options?: { isCurrent?: () => boolean }): Promise<CourseStreamResult>;
  applyDelta(value: unknown, options?: { isCurrent?: () => boolean }): Promise<CourseStreamResult>;
  acceptActionScope(value: { scope: CourseScope; sessionId: string; courseRevision: string }): { status: 'accepted' } | { status: 'rejected'; code: string };
  stop(): void;
}
export function mergeCourseSessionPatch(session: CourseSession, rawPatch: unknown): unknown;
export function createCourseStreamState(options?: { scope?: CourseScope | null; cache?: CourseCache | null; onChange?: (state: CourseStreamSnapshot) => void }): CourseStreamState;
