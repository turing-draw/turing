import type { Locale } from './i18n.mjs';
import type {
  DemoHop,
  GlossaryEntry,
  Lesson,
  LessonDiagram,
  LessonFrame,
  LessonLegendItem,
  LessonPoint,
  LessonStep,
  LineStyle,
  Op,
  PaletteColor,
} from './types';

export const STEP_KINDS: readonly ('module' | 'detail')[];
export const POINT_ROLES: readonly ('overview')[];
export const PALETTE: readonly PaletteColor[];
export const LINE_STYLES: readonly LineStyle[];
export const ROOT_DIRECTIONS: readonly ('right' | 'down')[];
export const NOTE_ROLES: readonly ('legend' | 'scope' | 'note')[];
export const NODE_LINK_RE: RegExp;

export function lessonDiagrams(lesson: Lesson, locale?: Locale): LessonDiagram[];
export function compactDiagramLabels(diagrams: readonly { kind?: string; short?: string }[], locale?: Locale): string[];
export function elementDiagrams(lesson: Lesson): Map<string, string>;
export function stepDiagram(lesson: Lesson, step?: LessonStep, point?: LessonPoint, elementIndex?: Map<string, string>): string;
export function diagramLesson(lesson: Lesson, diagramId?: string): Lesson;
export function checkDiagrams(lesson: Lesson): void;
export function checkNoteText(value: unknown, limit: number, at: string): string | undefined;
export function checkEdgeSeq(value: unknown, at?: string): Lesson['edges'][number]['seq'];
export function checkDemo(demo: unknown, at?: string, edgeIds?: Set<string>): DemoHop[] | undefined;
export function checkFrames(frames: unknown, at?: string, ids?: Set<string>): LessonFrame[] | undefined;
export function sanitizePoints(points: unknown, ids?: Set<string>): LessonPoint[] | undefined;
export function checkPoints(points: unknown): void;
export function pointContent(point: { text?: string; more?: string }): { text: string; more: string | undefined };
export function stripTitleEcho(title: string | undefined, text: string): string;
export function readerPointContent(point: { title?: string; text?: string; more?: string }): { text: string; more: string | undefined };
export function stepKind(step: { kind?: string; title?: string } | undefined): 'module' | 'detail';
export function isOverviewPoint(p: { role?: string; title?: string } | undefined): boolean;
export function plainTitle(title: string | undefined): string;
export function displayTitle(title: string | undefined): string;
export function checkStepKind(kind: unknown, at?: string): 'module' | 'detail' | undefined;
export function checkLegend(legend: unknown): LessonLegendItem[] | null;
export function sanitizeLegend(legend: unknown): LessonLegendItem[] | undefined;
export function checkGlossary(glossary: unknown): Record<string, GlossaryEntry> | undefined;
export function validateLesson(input: unknown): Lesson;
export function applyOps(input: Lesson, ops: Op[]): Lesson;
export function parseNodeLinks(md: string): { text: string; ids: string[] }[];
export function nodeLinkErrors(lesson: Lesson, stepIds?: Iterable<number>): string[];
export function checkNodeLinks(lesson: Lesson, stepIds?: Iterable<number>): void;
export function parseTermLinks(md: string): { text: string; id: string }[];
export function termLinkErrors(lesson: Lesson, stepIds?: Iterable<number>, includeGlossary?: boolean): string[];
export function checkTermLinks(lesson: Lesson, stepIds?: Iterable<number>, includeGlossary?: boolean): void;
