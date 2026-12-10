import type { Lesson } from './types';
export interface CourseScope { readonly ownerId: string; readonly streamId: string }
export interface CourseSession { readonly sessionId: string; readonly title: string; readonly lesson: Lesson }
export interface CourseCacheRecord { readonly format: 1; readonly scope: CourseScope; readonly courseRevision: string; readonly session: CourseSession }
export const COURSE_CACHE_FORMAT: 1;
export const MAX_COURSE_BYTES: number;
export function courseError(code: string, message: string): Error & { code: string };
export function courseString(value: unknown, field: string, max?: number): string;
export function normalizeCourseScope(scope: unknown): CourseScope;
export function sameCourseScope(a: CourseScope | null, b: CourseScope | null): boolean;
export function courseCacheKey(scope: CourseScope): string;
export function cloneCourseJson(input: unknown, maxBytes?: number): unknown;
export function freezeCourse<T>(value: T): Readonly<T>;
export function canonicalCourse(value: unknown): string;
export function isValidatedCourseSession(value: unknown): value is CourseSession;
export function validateCourseSession(input: unknown): CourseSession;
export function prepareCourseCacheRecord(input: unknown, expectedScope?: CourseScope): CourseCacheRecord;
export function verifyCourseCacheRecord(input: unknown, expectedScope?: CourseScope): Promise<CourseCacheRecord>;
export function courseContentRevision(lesson: unknown): Promise<string>;
