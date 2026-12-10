import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { Lesson, LessonFrame } from './types';
import type { MotionPoint } from './flowMotion.ts';

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
export type PointFrame = { ids: string[]; label: string; bounds: Bounds; zoom: number; id?: string; text?: string; focus?: string[]; anchor?: string; route?: { edge: string; points: MotionPoint[] } };
export const POINT_LABEL_PX = 12;

export function elementBounds(elements: readonly ExcalidrawElement[]): Bounds | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const el of elements) {
    if (el.isDeleted) continue;
    const points = 'points' in el && el.points?.length ? el.points : [[0, 0], [el.width, el.height]];
    for (const [x, y] of points) {
      minX = Math.min(minX, el.x + x); minY = Math.min(minY, el.y + y);
      maxX = Math.max(maxX, el.x + x); maxY = Math.max(maxY, el.y + y);
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/** Authored concepts own the sequence. Legacy lessons get readable object views,
 * never mandatory tours of arrow bends. An overview uses its own camera path.
 */
export function pointFrames(lesson: Lesson, elements: readonly ExcalidrawElement[], focus: readonly string[], width: number, height: number, _routeEdgeIds?: readonly string[], semanticFrames?: readonly LessonFrame[]): PointFrame[] {
  if (width <= 0 || height <= 0 || (!focus.length && !semanticFrames?.length)) return [];
  const nodes = new Map(lesson.nodes.map(node => [node.id, node]));
  const edges = new Map(lesson.edges.map(edge => [edge.id, edge]));
  const groups = new Map((lesson.groups ?? []).map(group => [group.id, group]));
  const present = new Set(elements.filter(el => !el.isDeleted).map(el => el.id));
  const selected = new Set<string>();
  const expand = (id: string) => {
    if (selected.has(id)) return;
    selected.add(id);
    for (const child of groups.get(id)?.children ?? []) expand(child);
  };
  focus.forEach(expand);
  // Only explicitly named edges describe relations. Adjacency is not chronology.
  const orderedEdges = focus.filter(id => edges.has(id));
  const units: string[][] = [], covered = new Set<string>();
  for (const id of orderedEdges) {
    const edge = edges.get(id)!;
    const ids = [edge.from, id, edge.to].filter(item => present.has(item));
    if (!ids.length) continue;
    units.push(ids); ids.forEach(item => covered.add(item));
  }
  for (const id of selected) if (nodes.has(id) && present.has(id) && !covered.has(id)) units.push([id]);
  if (!units.length && !semanticFrames) return [];
  const subjects = (ids: string[]) => {
    const set = new Set(ids);
    return elements.filter(el => !el.isDeleted && !el.customData?.dlDecor && !el.customData?.dlModuleChip &&
      (set.has(el.id) || ('containerId' in el && !!el.containerId && set.has(el.containerId)) ||
        (typeof el.customData?.dlOwner === 'string' && set.has(el.customData.dlOwner))));
  };
  const nodeName = (id: string) => (nodes.get(id)?.label ?? id).split(/\\n|\n/)[0];
  const make = (ids: string[]): PointFrame => {
    const items = subjects(ids), bounds = elementBounds(items)!;
    const fit = Math.min(width / (bounds.maxX - bounds.minX + 32), height / (bounds.maxY - bounds.minY + 32), 0.9);
    const labels = items.filter(el => el.type === 'text' && !el.customData?.dlCodeName && el.containerId && nodes.has(el.containerId));
    const minimum = labels.length ? Math.max(...labels.map(el => POINT_LABEL_PX / (el.type === 'text' ? el.fontSize : 20))) : 0;
    // Use the usual breathing room where possible, releasing it before splitting.
    const zoom = Math.min(fit, Math.max(minimum, fit * 0.8));
    const endpoints = ids.filter(id => nodes.has(id));
    return { ids, bounds, zoom, label: [...new Set([endpoints[0], endpoints.at(-1)])].filter((id): id is string => !!id).map(nodeName).join('、') };
  };
  const readable = (frame: PointFrame) => subjects(frame.ids).every(el => el.type !== 'text' || el.customData?.dlCodeName ||
    !el.containerId || !nodes.has(el.containerId) || el.fontSize * frame.zoom >= POINT_LABEL_PX - 1e-6);
  if (semanticFrames) return semanticFrames.flatMap(frame => {
    // A group frame/title does not own its children's labels in the scene;
    // an arrow likewise does not own endpoint labels. Include those subjects
    // for readability and fallback, without changing the authored highlight.
    const expanded = new Set<string>();
    const expandSubject = (id: string) => {
      if (expanded.has(id)) return;
      expanded.add(id);
      for (const child of groups.get(id)?.children ?? []) expandSubject(child);
      const edge = edges.get(id);
      if (edge) { expandSubject(edge.from); expandSubject(edge.to); }
    };
    frame.focus.forEach(expandSubject);
    const local = [...expanded].filter(id => present.has(id));
    // Wrong manual diagram: keep the lecture, but never fit to foreign objects.
    if (!local.length) return [];
    const cameraIds = frame.anchor ? [frame.anchor].filter(id => present.has(id)) : local;
    let camera = cameraIds.length ? make(cameraIds) : null;
    if (!camera || !readable(camera)) {
      // A broad relation still has one authored beat. Keep a readable subject;
      // inputs/results belong in its visible explanation, not tiny distant labels.
      const first = local.find(id => nodes.has(id));
      if (!first) return [];
      camera = make([first]);
    }
    return [{ ...camera, id: frame.id, label: frame.title, text: frame.text, focus: frame.focus, ...(frame.anchor !== undefined ? { anchor: frame.anchor } : {}) }];
  });
  const result: PointFrame[] = [], seen = new Set<string>();
  const append = (frame: PointFrame) => {
    const subjects = frame.ids.filter(id => nodes.has(id));
    if (!subjects.some(id => !seen.has(id))) return;
    result.push(frame); subjects.forEach(id => seen.add(id));
  };
  let pending: PointFrame | undefined;
  for (const ids of units) {
    const unit = make(ids);
    if (!readable(unit)) {
      if (pending) { append(pending); pending = undefined; }
      const endpoints = ids.filter(id => nodes.has(id));
      for (const id of endpoints) append({ ...make([id]), label: `${nodeName(id)} · ${unit.label}` });
      continue;
    }
    const joined = pending ? make([...new Set([...pending.ids, ...ids])]) : unit;
    if (pending && !readable(joined)) { append(pending); pending = unit; }
    else pending = joined;
  }
  if (pending) append(pending);
  return result;
}
