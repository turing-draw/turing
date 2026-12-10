import { convertToExcalidrawElements } from '@excalidraw/excalidraw';
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { FontFamilyValues } from '@excalidraw/excalidraw/element/types';
import type { Lesson, LessonGroup, LessonNode } from './types';
import { CANVAS_FONT_FAMILY } from './canvasFont.mjs';
import { colors, deepenGroupTint } from './lineStyle';
import { parallelCountNode, parallelInfo, type ParallelInfo } from './parallel';

type Element = ReturnType<typeof convertToExcalidrawElements>[number];
type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type Segment = { a: Point; b: Point; clearance: number };
type Item = LessonGroup | LessonNode;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const inside = (a: Box, b: Box) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
const darken = (color: string) => `#${[1, 3, 5].map(i => Math.round(parseInt(color.slice(i, i + 2), 16) * 0.72).toString(16).padStart(2, '0')).join('')}`;

// Clip the segment to the expanded rectangle, accounting for both line widths
// and a small visual gap. Unlike bounding-box overlap this permits diagonal gaps.
function hitsSegment(box: Box, { a, b, clearance }: Segment): boolean {
  const left = box.x - clearance, right = box.x + box.width + clearance;
  const top = box.y - clearance, bottom = box.y + box.height + clearance;
  const dx = b.x - a.x, dy = b.y - a.y;
  let low = 0, high = 1;
  for (const [p, q] of [[-dx, a.x - left], [dx, right - a.x], [-dy, a.y - top], [dy, bottom - a.y]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) low = Math.max(low, t); else high = Math.min(high, t);
    if (low > high) return false;
  }
  return true;
}

function lineSegments(elements: Element[]): Segment[] {
  const result: Segment[] = [];
  for (const element of elements) {
    if (element.type !== 'arrow' && element.type !== 'line') continue;
    if (element.points.length < 2) continue;
    const points = element.points.map(([x, y]) => ({ x: element.x + x, y: element.y + y }));
    const xs = points.map(point => point.x), ys = points.map(point => point.y);
    const center = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const cos = Math.cos(element.angle), sin = Math.sin(element.angle);
    const rotated = points.map(point => ({
      x: center.x + (point.x - center.x) * cos - (point.y - center.y) * sin,
      y: center.y + (point.x - center.x) * sin + (point.y - center.y) * cos,
    }));
    for (let i = 1; i < rotated.length; i++) {
      result.push({ a: rotated[i - 1], b: rotated[i], clearance: element.strokeWidth / 2 + 4 });
    }
  }
  return result;
}

/** Build static, non-interactive marks without changing ELK geometry. */
export function parallelDecor(
  lesson: Lesson,
  elements: Element[],
  generatedId: (base: string) => string,
  infer: boolean,
  fontFamily: FontFamilyValues = CANVAS_FONT_FAMILY.hand,
) {
  const byId = new Map(elements.map(element => [element.id, element]));
  const nodesById = new Map(lesson.nodes.map(node => [node.id, node]));
  const nodeIds = new Set(lesson.nodes.map(node => node.id));
  const groups = lesson.groups || [];
  const groupInfo = new Map(groups.map(group => [group.id, parallelInfo(lesson, group, infer)]));
  const parents = new Map<string, LessonGroup[]>();
  for (const group of groups) for (const child of group.children) {
    const list = parents.get(child) ?? [];
    list.push(group); parents.set(child, list);
  }
  const titles = new Map(elements.filter(element => element.type === 'text' && typeof element.customData?.dlOwner === 'string')
    .map(element => [element.customData!.dlOwner as string, element]));
  const obstacles: Box[] = elements.filter(element => nodeIds.has(element.id) || element.type === 'text');
  const segments = lineSegments(elements);
  // Reserve the whole bounding box of every line segment, including room for
  // arrowheads, so a badge cannot hide part of a wire even on a diagonal.
  const wireBoxes = segments.map(({ a, b, clearance }) => {
    const pad = clearance + 8;
    return { x: Math.min(a.x, b.x) - pad, y: Math.min(a.y, b.y) - pad,
      width: Math.abs(a.x - b.x) + 2 * pad, height: Math.abs(a.y - b.y) + 2 * pad };
  });
  const groupBorders = elements.filter(element => element.customData?.dlGroup).flatMap(group => {
    const pad = group.strokeWidth / 2 + 1;
    return [
      { x: group.x - pad, y: group.y - pad, width: group.width + 2 * pad, height: 2 * pad },
      { x: group.x - pad, y: group.y + group.height - pad, width: group.width + 2 * pad, height: 2 * pad },
      { x: group.x - pad, y: group.y - pad, width: 2 * pad, height: group.height + 2 * pad },
      { x: group.x + group.width - pad, y: group.y - pad, width: 2 * pad, height: group.height + 2 * pad },
    ];
  });
  const back: ExcalidrawElementSkeleton[] = [], front: Element[] = [];
  const convert = (skeleton: ExcalidrawElementSkeleton[]) => convertToExcalidrawElements(skeleton, { regenerateIds: false });
  const available = (candidate: Box, boundary: Box) => inside(candidate, boundary)
    && !obstacles.some(other => overlaps(candidate, other))
    && !segments.some(segment => hitsSegment(candidate, segment));

  const place = (boundary: Box, target: Box | undefined, title: Box | undefined, width: number, height: number,
    canPlace = available) => {
    const pad = 2;
    const clampX = (x: number) => Math.max(boundary.x + pad, Math.min(x, boundary.x + boundary.width - width - pad));
    const candidates: Box[] = [];
    const add = (x: number, y: number) => candidates.push({ x: clampX(x), y, width, height });
    if (target) {
      add(target.x + target.width - width, target.y - height - 3);
      add(target.x + target.width + 4, target.y + 2);
      add(target.x - width - 4, target.y + 2);
    }
    if (title) {
      add(title.x + title.width + 8, title.y + (title.height - height) / 2);
      add(title.x - width - 4, title.y + (title.height - height) / 2);
    }
    add(boundary.x + boundary.width - width - pad, boundary.y + pad);
    if (target) {
      add(target.x + target.width - width, target.y + target.height + 3);
      add(target.x, target.y - height - 3);
    }
    add(boundary.x + boundary.width - width - pad, boundary.y + boundary.height - height - pad);
    return candidates.find(candidate => canPlace(candidate, boundary));
  };

  const addFor = (item: Item, info: ParallelInfo, boundary: Box, target?: Element, title?: Element) => {
    const color = colors[item.color || 'gray']?.[0] ?? colors.gray[0];
    const tint = colors[item.color || 'gray']?.[1] ?? colors.gray[1];
    const data = { step: item.step, dlOwner: item.id, dlParallelOf: item.id, dlDecor: true };
    const id = (suffix: string) => generatedId(`${item.id}_parallel_${suffix}`);

    if (info.kind === 'loop') {
      const [text] = convert([{ type: 'text', id: id('badge_text'), x: 0, y: 0,
        text: 'await', fontSize: 12, fontFamily, strokeColor: '#ffffff', customData: data }]);
      const height = Math.max(26, text.height + 6), width = text.width + 28;
      const blockers = [...obstacles, ...wireBoxes, ...groupBorders];
      const clear = (box: Box) => !blockers.some(other => overlaps(box, other));
      const canPlace = (box: Box, bounds: Box) => inside(box, bounds) && clear(box);
      // Group badges prefer the title row; node badges must stay near the node,
      // not jump to a distant corner of a large parent group.
      let box = title && (place(boundary, undefined, title, width, height, canPlace)
        || place(boundary, target, title, width, height, canPlace));
      if (!title && target) {
        const local = { x: target.x - width - 6, y: target.y - height - 6,
          width: target.width + 2 * (width + 6), height: target.height + 2 * (height + 6) };
        box = place(local, target, undefined, width, height, canPlace);
        if (!box) {
          // Sweep along each side, jumping over obstacles. Pick the closest
          // clear result instead of searching the entire parent group.
          const top = { x: target.x + target.width - width, y: target.y - height - 6, width, height };
          const bottom = { ...top, y: target.y + target.height + 6 };
          const left = { x: target.x - width - 6, y: target.y + (target.height - height) / 2, width, height };
          const right = { ...left, x: target.x + target.width + 6 };
          const seek = (start: Box, axis: 'x' | 'y', direction: -1 | 1) => {
            let result = start, conflicts = blockers.filter(other => overlaps(result, other));
            while (conflicts.length) {
              const next = direction === 1
                ? Math.max(...conflicts.map(other => other[axis] + (axis === 'x' ? other.width : other.height) + 6))
                : Math.min(...conflicts.map(other => other[axis] - (axis === 'x' ? width : height) - 6));
              result = { ...result, [axis]: next };
              conflicts = blockers.filter(other => overlaps(result, other));
            }
            return result;
          };
          const distance = (candidate: Box) => Math.hypot(
            Math.max(target.x - candidate.x - candidate.width, candidate.x - target.x - target.width, 0),
            Math.max(target.y - candidate.y - candidate.height, candidate.y - target.y - target.height, 0));
          box = [seek(top, 'x', -1), seek(top, 'x', 1), seek(bottom, 'x', -1), seek(bottom, 'x', 1),
            seek(left, 'y', -1), seek(left, 'y', 1), seek(right, 'y', -1), seek(right, 'y', 1)]
            .sort((a, b) => distance(a) - distance(b))[0];
        }
      }
      if (!box) {
        // If a dense group has no free space, move outside its border. Keep
        // searching to the right until every text and wire box is clear.
        const anchor = title ?? target ?? boundary;
        const y = anchor.y + (anchor.height - height) / 2;
        const candidates = [
          { x: boundary.x + boundary.width + 6, y, width, height },
          { x: boundary.x - width - 6, y, width, height },
          { x: anchor.x, y: boundary.y - height - 6, width, height },
          { x: anchor.x, y: boundary.y + boundary.height + 6, width, height },
        ];
        box = candidates.find(clear);
        if (!box) {
          box = candidates[0];
          let conflicts = blockers.filter(other => overlaps(box!, other));
          while (conflicts.length) {
            box = { ...box, x: Math.max(...conflicts.map(other => other.x + other.width + 6)) };
            conflicts = blockers.filter(other => overlaps(box!, other));
          }
        }
      }
      const badgeColor = darken(color);
      const [background, ...pause] = convert([
        { type: 'rectangle', id: id('badge'), ...box, roundness: { type: 3 }, strokeColor: badgeColor,
          backgroundColor: badgeColor, fillStyle: 'solid', strokeWidth: 1, roughness: 0, customData: data },
        ...[0, 1].map(index => ({ type: 'rectangle' as const, id: id(`pause_${index}`),
          x: box!.x + 7 + index * 5, y: box!.y + (height - 10) / 2, width: 3, height: 10,
          strokeColor: '#ffffff', backgroundColor: '#ffffff', fillStyle: 'solid' as const,
          strokeWidth: 1 as const, roughness: 0 as const, customData: data })),
      ]);
      front.push(background, ...pause, { ...text, x: box.x + 21, y: box.y + (height - text.height) / 2 });
      obstacles.push(box);
      return;
    }

    // Reserve the badge first; optional cards and the icon must not displace it.
    if (info.kind === 'pool') {
      const [text] = convert([{ type: 'text', id: id('badge_text'), x: 0, y: 0,
        text: `×${info.nLabel}`, fontSize: 12, fontFamily, strokeColor: '#ffffff', customData: data }]);
      const height = Math.max(26, text.height + 6), width = Math.max(height, text.width + 12);
      const box = place(boundary, target, title, width, height);
      if (box) {
        const badgeColor = darken(color);
        // A stretched ellipse clips the ends of long labels; use a pill for those.
        const shape = width > height * 2 ? { type: 'rectangle' as const, roundness: { type: 3 as const } } : { type: 'ellipse' as const };
        const [background] = convert([{ ...shape, id: id('badge'), ...box, strokeColor: badgeColor,
          backgroundColor: badgeColor, fillStyle: 'solid', strokeWidth: 1, roughness: 0, customData: data }]);
        front.push(background, { ...text, x: box.x + (box.width - text.width) / 2, y: box.y + (box.height - text.height) / 2 });
        obstacles.push(box);
      }
    }

    if (info.kind === 'pool' && info.n !== 1) {
      // Try all four directions; each card contributes its visible side and end.
      const strips = target && target.width > 14 ? [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => [14, 7].flatMap(offset => [
        { x: sx > 0 ? target.x + target.width + offset - 7 : target.x - offset, y: sy > 0 ? target.y + offset : target.y - offset, width: 7, height: target.height },
        { x: sx > 0 ? target.x + offset : target.x - offset + 7, y: sy > 0 ? target.y + target.height + offset - 7 : target.y - offset, width: target.width - 7, height: 7 },
      ])).find(candidate => candidate.every(strip => available(strip, boundary))) : undefined;
      if (!strips) return; // The badge is the complete fallback when cards cannot fit.
      strips.forEach((strip, index) => back.push({
        type: 'rectangle', id: id(`card_${index}`), ...strip, strokeColor: color,
        backgroundColor: index < 2 ? deepenGroupTint(tint, item.color, 0.12) : tint,
        fillStyle: 'solid', strokeWidth: 1, roughness: 0, customData: data,
      }));
      obstacles.push(...strips);
    }

    // Include the stroke of all three lines in the collision box.
    const preferred = title && { x: title.x - 13, y: title.y + Math.max(1, (title.height - 12) / 2), width: 11, height: 12 };
    const icon = preferred && available(preferred, boundary) ? preferred : place(boundary, target, title, 11, 12);
    if (icon) {
      front.push(...convert([0, 5, 10].map((dy, index) => ({
        type: 'line' as const, id: id(`thread_${index}`), x: icon.x + 1, y: icon.y + 1 + dy, width: 9, height: 0,
        points: [[0, 0], [9, 0]], strokeColor: color, strokeWidth: 2, roughness: 0, customData: data,
      }))));
      obstacles.push(icon);
    }
  };

  for (const group of groups) {
    const info = groupInfo.get(group.id), boundary = byId.get(group.id), title = titles.get(group.id);
    if (!info || !boundary || !title) continue;
    const child = (info.kind === 'pool' ? parallelCountNode(lesson, group, infer) : undefined)
      ?? group.children.map(id => nodesById.get(id)).find(node => node && node.kind !== 'note');
    addFor(group, info, boundary, child ? byId.get(child.id) : undefined, title);
  }
  // Inferred children inside a matching ancestor already describe that ancestor.
  for (const node of lesson.nodes) {
    const info = parallelInfo(lesson, node, infer), target = byId.get(node.id);
    if (!info || !target) continue;
    const ancestors = [...(parents.get(node.id) ?? [])], seen = new Set<string>();
    let inherited = false;
    while (ancestors.length) {
      const ancestor = ancestors.pop()!;
      if (seen.has(ancestor.id)) continue;
      seen.add(ancestor.id);
      const kind = groupInfo.get(ancestor.id)?.kind;
      if (kind === info.kind || (kind === 'pool' && info.kind === 'thread')) inherited = true;
      ancestors.push(...(parents.get(ancestor.id) ?? []));
    }
    if (!node.parallel && inherited) continue;
    const parent = (parents.get(node.id) ?? []).map(group => byId.get(group.id)).find(Boolean);
    const boundary = parent ?? { x: target.x - 36, y: target.y - 36, width: target.width + 72, height: target.height + 72 };
    addFor(node, info, boundary, target);
  }
  return { back: convert(back), front };
}
