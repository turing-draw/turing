import { t, type Locale } from "./i18n.mjs";
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { Lesson, LessonEdge } from './types';
import { diagramLesson, elementDiagrams, isOverviewPoint, stepDiagram } from './lesson.mjs';
import { canvasLesson } from './noteRole.ts';
import { textW } from './groupLayoutCore.ts';
import { segHitsRect } from './routeFix.ts';

export type NoteDirection = 'outbound' | 'return' | 'both' | 'unknown';
export type NoteBox = { x: number; y: number; width: number; height: number };
export type NoteItem = NoteBox & {
  key: string; kind: 'takeaway' | 'step' | 'point' | 'track'; text: string;
  number?: string; step?: number; point?: string; owner?: string;
  group?: boolean; direction: NoteDirection; unlocated?: boolean;
};
export type NoteLayout = { notes: NoteItem[]; missing: NoteItem[] };
export type TrackLabelRequest = { key: string; edge: string; number: string; text: string; direction: NoteDirection };
type Element = ExcalidrawElement;
type Segment = { a: { x: number; y: number }; b: { x: number; y: number }; bounds: NoteBox };
const FONT = 14, GAP = 6;

export function noteDisplayText(note: Pick<NoteItem, 'kind' | 'direction' | 'text'>, locale: Locale = 'zh') {
  if (note.kind !== 'takeaway' || note.direction === 'unknown' || /^(去程|回程)\s*[：:]/u.test(note.text)) return note.text; // content-zh
  const label = t(locale, note.direction === 'outbound' ? 'outbound' : note.direction === 'return' ? 'return' : 'bothWays');
  return t(locale, "directionText", { direction: label, text: note.text });
}

const intersects = (a: NoteBox, b: NoteBox) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const expanded = (b: NoteBox, m: number): NoteBox => ({ x: b.x - m, y: b.y - m, width: b.width + 2 * m, height: b.height + 2 * m });
const rectangle = (b: NoteBox) => ({ x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height });
const boundsOf = (e: Element): NoteBox => ({ x: Math.min(e.x, e.x + e.width), y: Math.min(e.y, e.y + e.height), width: Math.abs(e.width), height: Math.abs(e.height) });

function segmentsOf(element: Element): Segment[] {
  if ((element.type !== 'arrow' && element.type !== 'line') || element.points.length < 2) return [];
  const raw = element.points.map(([x, y]) => ({ x: element.x + x, y: element.y + y }));
  const xs = raw.map(p => p.x), ys = raw.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const cos = Math.cos(element.angle), sin = Math.sin(element.angle);
  const pts = raw.map(p => ({ x: cx + (p.x - cx) * cos - (p.y - cy) * sin, y: cy + (p.x - cx) * sin + (p.y - cy) * cos }));
  return pts.slice(1).map((b, i) => {
    const a = pts[i], margin = Math.max(4, element.strokeWidth / 2 + 2);
    return { a, b, bounds: { x: Math.min(a.x, b.x) - margin, y: Math.min(a.y, b.y) - margin,
      width: Math.abs(a.x - b.x) + margin * 2, height: Math.abs(a.y - b.y) + margin * 2 } };
  });
}

/** Only explicit wording and back metadata establish direction; conflicts remain visible. */
export function noteEdgeDirection(lesson: Lesson, edge: LessonEdge): NoteDirection {
  if (edge.seq && typeof edge.seq === 'object') return edge.seq.dir === '去程' ? 'outbound' : 'return'; // content-zh
  const directions = new Set<'outbound' | 'return'>();
  const add = (text?: string) => {
    if (/^\s*去程/u.test(text || '')) directions.add('outbound'); // content-zh
    if (/^\s*回程/u.test(text || '')) directions.add('return'); // content-zh
  };
  add(edge.takeaway);
  if (edge.back) directions.add('return');
  for (const step of lesson.steps) for (const point of step.points || []) if (point.focus.includes(edge.id)) add(point.gist);
  return directions.size === 2 ? 'both' : directions.has('return') ? 'return' : directions.has('outbound') ? 'outbound' : 'unknown';
}

/** A normal learning step shows only conclusions attached to its current focus. */
export function currentTakeaways(lesson: Lesson, diagram: string, stepId: number, pointId: string | null) {
  const sub = canvasLesson(diagramLesson(lesson, diagram));
  const step = lesson.steps.find(item => item.id === stepId);
  const point = step?.points?.find(item => item.id === pointId);
  const focus = point?.focus.length ? point.focus : step?.focus ?? [];
  const ids = new Set(focus);
  return [...sub.nodes, ...sub.edges, ...(sub.groups || [])].filter(item => item.takeaway && (ids.size ? ids.has(item.id) : item.step === stepId));
}

/** Layout notes in scene coordinates; changing the camera never changes this geometry. */
export function buildNoteLayout(lesson: Lesson, diagram: string, elements: readonly Element[], tracks: readonly TrackLabelRequest[] = [], locale: Locale = "zh"): NoteLayout {
  const sub = canvasLesson(diagramLesson(lesson, diagram));
  const index = elementDiagrams(lesson);
  const visible = elements.filter(e => !e.isDeleted);
  const byId = new Map(visible.map(e => [e.id, e]));
  const nodes = new Set(sub.nodes.map(n => n.id)), groups = new Set((sub.groups || []).map(g => g.id));
  const edgeDefs = new Map(sub.edges.map(e => [e.id, e]));
  const titles = new Map<string, Element>();
  for (const e of visible) {
    const owner = e.customData?.dlOwner;
    if (e.type === 'text' && typeof owner === 'string' && groups.has(owner) && !e.customData?.dlDecor && !titles.has(owner)) titles.set(owner, e);
  }
  const lineSegments = visible.flatMap(segmentsOf);
  const obstacles: NoteBox[] = [];
  for (const e of visible) {
    const b = boundsOf(e);
    if (nodes.has(e.id) || e.type === 'text' || e.customData?.dlDecor || e.customData?.dlModuleChip) obstacles.push(expanded(b, 2));
    else if (groups.has(e.id)) {
      // A group is a container: its interior may hold a note, its border may not.
      const p = 2;
      obstacles.push({ x: b.x - p, y: b.y - p, width: b.width + 2 * p, height: 2 * p },
        { x: b.x - p, y: b.y + b.height - p, width: b.width + 2 * p, height: 2 * p },
        { x: b.x - p, y: b.y, width: 2 * p, height: b.height },
        { x: b.x + b.width - p, y: b.y, width: 2 * p, height: b.height });
    }
  }
  const allBounds = [...visible.map(boundsOf), ...lineSegments.map(s => s.bounds)];
  const maxX = Math.max(0, ...allBounds.map(b => b.x + b.width));
  let fallbackY = Math.min(0, ...allBounds.map(b => b.y));
  const placed: NoteItem[] = [], missing: NoteItem[] = [];
  const available = (box: NoteBox) => !obstacles.some(other => intersects(box, other))
    && !placed.some(other => intersects(expanded(box, 2), expanded(other, 2)))
    && !lineSegments.some(segment => intersects(expanded(box, 4), segment.bounds)
      && segHitsRect(segment.a, segment.b, rectangle(box), -4));

  const anchorsFor = (ids: readonly string[]): (NoteBox & { id: string })[] => {
    const result: (NoteBox & { id: string })[] = [], seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (index.get(id) !== diagram) continue;
      const e = byId.get(id);
      if (!e) continue;
      if (groups.has(id)) { result.push({ ...boundsOf(titles.get(id) || e), id }); continue; }
      if (e.type === 'arrow' || e.type === 'line') {
        const segments = segmentsOf(e);
        if (segments.length) {
          const s = segments[Math.floor(segments.length / 2)], x = (s.a.x + s.b.x) / 2, y = (s.a.y + s.b.y) / 2;
          result.push({ x, y, width: 0, height: 0, id }); continue;
        }
      }
      result.push({ ...boundsOf(e), id });
    }
    return result;
  };
  const place = (item: NoteItem, anchors: readonly (NoteBox & { id: string })[]) => {
    if (!anchors.length) { missing.push({ ...item, unlocated: true }); return; }
    // A point can focus several elements; use the nearest available spot by any of them.
    for (let distance = 0; distance <= 960; distance += 24) {
      for (const anchor of anchors) {
        const cx = anchor.x + anchor.width / 2, cy = anchor.y + anchor.height / 2;
        const left = anchor.x - item.width - GAP, right = anchor.x + anchor.width + GAP;
        const top = anchor.y - item.height - GAP, bottom = anchor.y + anchor.height + GAP;
        const x = cx - item.width / 2, y = cy - item.height / 2;
        const candidates: [number, number][] = distance === 0
          ? [[x, top], [x, bottom], [right, y], [left, y]]
          : [[x - distance, top], [x + distance, top], [x - distance, bottom], [x + distance, bottom],
            [right, y - distance], [right, y + distance], [left, y - distance], [left, y + distance],
            [x, top - distance], [x, bottom + distance], [right + distance, y], [left - distance, y]];
        for (const [px, py] of candidates) {
          const box = { x: px, y: py, width: item.width, height: item.height };
          if (available(box)) { placed.push({ ...item, owner: item.owner ?? anchor.id, ...box }); return; }
        }
      }
    }
    // A crowded diagram can always use a new margin; never cover an existing line.
    let box = { x: maxX + 32, y: fallbackY, width: item.width, height: item.height };
    while (!available(box)) box = { ...box, y: box.y + item.height + GAP };
    fallbackY = box.y + item.height + GAP;
    placed.push({ ...item, owner: item.owner ?? anchors[0].id, ...box });
  };
  const make = (item: Omit<NoteItem, keyof NoteBox>): NoteItem => ({ ...item, x: 0, y: 0,
    width: Math.ceil(textW(`${item.number ? item.number + '  ' : ''}${noteDisplayText(item, locale)}`, FONT)) + (item.group ? 6 : 20),
    height: item.group ? 19 : 24 });

  // Group conclusions have a dedicated reserved band, immediately below their title.
  for (const group of sub.groups || []) if (group.takeaway) {
    const title = titles.get(group.id), groupEl = byId.get(group.id);
    const note = make({ key: `takeaway:${group.id}`, kind: 'takeaway', owner: group.id, text: group.takeaway, group: true, direction: 'unknown' });
    if (!title || !groupEl) { missing.push({ ...note, unlocated: true }); continue; }
    const target = { x: title.x, y: title.y + title.height + 2, width: note.width, height: note.height };
    const g = boundsOf(groupEl);
    const choices = [target];
    for (let offset = 12; offset < g.width; offset += 12) choices.push({ ...target, x: target.x + offset }, { ...target, x: target.x - offset });
    const chosen = choices.find(box => box.x >= g.x + 2 && box.x + box.width <= g.x + g.width - 2 && available(box));
    if (chosen) placed.push({ ...note, ...chosen });
    else missing.push({ ...note, unlocated: true });
  }
  for (const item of [...sub.nodes, ...sub.edges]) if (item.takeaway) {
    const edge = edgeDefs.get(item.id), direction = edge ? noteEdgeDirection(lesson, edge) : 'unknown';
    place(make({ key: `takeaway:${item.id}`, kind: 'takeaway', owner: item.id, text: item.takeaway, direction }), anchorsFor([item.id]));
  }
  for (const step of lesson.steps) if (step.gist && stepDiagram(lesson, step, undefined, index) === diagram) {
    const fallback = [...sub.nodes, ...sub.edges, ...(sub.groups || [])].filter(item => item.step === step.id).map(item => item.id);
    place(make({ key: `step:${step.id}`, kind: 'step', number: String(step.id), step: step.id, text: step.gist, direction: 'unknown' }),
      anchorsFor(step.focus?.length ? step.focus : fallback));
  }
  for (const step of lesson.steps) {
    let ordinal = 0;
    for (const point of step.points || []) {
      if (!isOverviewPoint(point)) ordinal++;
      if (!point.gist || stepDiagram(lesson, step, point, index) !== diagram) continue;
      const number = isOverviewPoint(point) ? t(locale, "overviewNumber", { step: step.id }) : `${step.id}.${ordinal}`;
      place(make({ key: `point:${step.id}:${point.id}`, kind: 'point', number, step: step.id, point: point.id, text: point.gist, direction: 'unknown' }),
        anchorsFor(point.focus));
    }
  }
  for (const track of tracks) place(make({ key: track.key, kind: 'track', number: track.number,
    text: track.text, owner: track.edge, direction: track.direction }), anchorsFor([track.edge]));
  return { notes: placed, missing };
}
