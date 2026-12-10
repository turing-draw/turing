import type { Lesson } from './types';
import type { Locale } from './i18n.mjs';

export type SearchItemKind = 'step' | 'point' | 'term' | 'node';

interface SearchItemBase {
  id: string;
  title: string;
  subtitle: string;
  exactTerms: string[];
  bodyText: string;
  order: number;
}

export type StepSearchItem = SearchItemBase & {
  kind: 'step';
  stepId: number;
  diagramId?: string;
};

export type PointSearchItem = SearchItemBase & {
  kind: 'point';
  stepId: number;
  pointId: string;
  diagramId?: string;
};

export type TermSearchItem = SearchItemBase & {
  kind: 'term';
  termId: string;
};

export type NodeSearchItem = SearchItemBase & {
  kind: 'node';
  nodeId: string;
  diagramId?: string;
};

export type SearchItem = StepSearchItem | PointSearchItem | TermSearchItem | NodeSearchItem;

export function buildSearchIndex(lesson: Lesson | null | undefined, locale?: Locale): SearchItem[];
export function searchLessonIndex(index: readonly SearchItem[], rawQuery: string, limit?: number): SearchItem[];
