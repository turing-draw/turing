import type { CourseCacheRecord, CourseScope } from './course-cache-schema.mjs';
export type CourseCacheLoad = { status: 'hit'; record: CourseCacheRecord } | { status: 'miss' } | { status: 'corrupt' | 'error'; code: string };
export type CourseCacheSave = { status: 'saved' } | { status: 'error'; code: string };
export interface CourseCache {
  load(scope: CourseScope): Promise<CourseCacheLoad>;
  save(record: CourseCacheRecord, options?: { expectedRevision?: string | null }): Promise<CourseCacheSave>;
  close?(): void;
}
export const COURSE_CACHE_DATABASE: string;
export const COURSE_CACHE_STORE: string;
export function createCourseCache(options?: { indexedDB?: IDBFactory | null; databaseName?: string; openTimeoutMs?: number }): CourseCache;
