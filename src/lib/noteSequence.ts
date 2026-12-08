import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { Lesson, LessonEdge } from './types';
import { diagramLesson } from './lesson.mjs';
import { noteRole } from './noteRole.ts';
import { pathLength, pointAt } from './flowMotion.ts';

export type SequenceEntry = {
  edge: LessonEdge;
  seq: Exclude<NonNullable<LessonEdge['seq']>, number>;
  from: string;
  to: string;
};

/** A sequence is explicitly authored on edges; neither steps nor names imply one. */
export function noteSequence(lesson: Lesson, diagram: string): SequenceEntry[] {
  const sub = diagramLesson(lesson, diagram);
  const nodes = new Map(sub.nodes.map(node => [node.id, node.label.split(/\r\n|\r|\n/u)[0] || node.id]));
  return sub.edges.flatMap(edge => edge.seq && typeof edge.seq === 'object' ? [{ edge, seq: edge.seq,
    from: nodes.get(edge.from) ?? edge.from, to: nodes.get(edge.to) ?? edge.to }] : [])
    .sort((a, b) => a.seq.n - b.seq.n);
}

export function sequenceNumber(n: number): string {
  return n >= 1 && n <= 20 ? String.fromCodePoint(0x245f + n) : `(${n})`;
}

/** Keep scope and legacy return notes verbatim apart from Markdown emphasis. */
export function noteScope(lesson: Lesson, diagram: string): string[] {
  return diagramLesson(lesson, diagram).nodes.filter(node => noteRole(node) === 'scope')
    .map(node => node.label.replace(/\*\*/gu, ''));
}
/** Each marker's centre is on its own routed edge, including rotated polylines. */
export function sequenceMarkers(lesson: Lesson, diagram: string, elements: readonly ExcalidrawElement[]) {
  const byId = new Map(elements.filter(element => !element.isDeleted).map(element => [element.id, element]));
  return noteSequence(lesson, diagram).flatMap(entry => {
    const element = byId.get(entry.edge.id);
    if (!element || (element.type !== 'arrow' && element.type !== 'line') || element.points.length < 2) return [];
    const points = element.points.map(([x, y]) => [element.x + x, element.y + y] as const);
    const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const c = Math.cos(element.angle), s = Math.sin(element.angle);
    const path = points.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s,
      cy + (x - cx) * s + (y - cy) * c] as const);
    if (!pathLength(path)) return [];
    const [x, y] = pointAt(path, .5);
    return [{ ...entry, x, y }];
  });
}
