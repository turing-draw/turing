import type { Lesson } from './types';
import type { Locale } from './i18n.mjs';

export type SearchItemKind = 'step' | 'point' | 'term' | 'node';

export interface SearchItem {
  id: string;
  kind: SearchItemKind;
  title: string;
  subtitle: string;
  stepId?: number;
  pointId?: string | null;
  termId?: string;
  nodeId?: string;
  diagramId?: string;
  exactTerms: string[];
  bodyText: string;
  order: number;
}

export function buildSearchIndex(lesson: Lesson | null | undefined, locale?: Locale): SearchItem[];
export function searchLessonIndex(index: readonly SearchItem[], rawQuery: string, limit?: number): SearchItem[];
