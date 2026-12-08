import { darkCanvasInk } from './breathe.ts';
import { elementDiagrams } from './lesson.mjs';
import type { Lesson, LessonPoint, LessonStep } from './types';
import { canvasLesson } from './noteRole.ts';
import { relatedStepEdges } from './stepMotion.ts';

/**
 * 连线流动（11-11 09:27）：默认全部实线静止；讲解打开时，点中的框连着的线（入和出）、
 * 或按步骤打开时这一步的线（见 stepFlowEdgeIds）变虚线并沿箭头方向流动。
 * popId=undefined 表示讲解关着，不流动。
 */
/**
 * 按步骤/子点打开时流动的线（11-11 09:28：这一步高亮的几个框之间的线要流动）。
 * = 当前卡片 focus 里显式列出的边 ∪ 两端都在 focus 框集合里的边（只看当前图、不含说明块）。
 * 线上内容的 demo 普遍是 []（禁播只约束讲解动作），这里不依赖 demo；demo 非空时按 demo 顺序排在前面。
 */
export function stepFlowEdgeIds(lesson: Lesson, step: LessonStep | undefined, point: LessonPoint | null | undefined, diagram: string, frameFocus?: readonly string[]): string[] {
  if (!step) return [];
  const focus = new Set(frameFocus ?? (point == null ? step.focus : point.focus) ?? []);
  const diagrams = elementDiagrams(lesson);
  const canvas = canvasLesson(lesson);
  const edges = canvas.edges.filter(edge => diagrams.get(edge.id) === diagram);
  const nodes = new Set(canvas.nodes.filter(node => focus.has(node.id) && diagrams.get(node.id) === diagram).map(node => node.id));
  const demo = frameFocus === undefined ? relatedStepEdges(lesson, step, point, diagram).map(edge => edge.id) : [];
  const explicit = [...focus].filter(id => edges.some(edge => edge.id === id));
  const between = edges.filter(edge => nodes.has(edge.from) && nodes.has(edge.to)).map(edge => edge.id);
  return [...new Set([...demo, ...explicit, ...between])];
}
export function flowEdgeIds(lesson: Lesson | null | undefined, popId: string | null | undefined, step: LessonStep | undefined,
  point: LessonPoint | null | undefined, diagram: string, frameFocus?: readonly string[]): string[] {
  if (!lesson || popId === undefined) return [];
  if (popId === null) return stepFlowEdgeIds(lesson, step, point, diagram, frameFocus);
  const diagrams = elementDiagrams(lesson);
  const canvas = canvasLesson(lesson);
  const edges = canvas.edges.filter(edge => diagrams.get(edge.id) === diagram);
  if (edges.some(edge => edge.id === popId)) return [popId];
  if (canvas.nodes.some(node => node.id === popId)) return edges.filter(edge => edge.from === popId || edge.to === popId).map(edge => edge.id);
  return [];
}

type FlowElement = { id: string; type: string; x: number; y: number; width?: number; height?: number; points?: readonly (readonly [number, number])[];
  strokeColor?: string; strokeWidth?: number; backgroundColor?: string; opacity?: number; isDeleted?: boolean; containerId?: string | null;
  startArrowhead?: string | null; endArrowhead?: string | null };
type FlowState = { scrollX: number; scrollY: number; zoom: { value: number }; offsetLeft: number; offsetTop: number; viewBackgroundColor?: string };
export type EdgeFlowLayer = { set: (ids: readonly string[]) => void; sync: (elements: readonly FlowElement[], state: FlowState) => void; destroy: () => void; ids: () => readonly string[] };

const SVG = 'http://www.w3.org/2000/svg';
/** 箭头端留出的实线长度（场景单位），不盖住箭头。 */
export const FLOW_HEAD_GAP = 12;

/** 沿弧长去掉两端 start/end 长度后的折线；太短时返回空。 */
export function trimPath(path: readonly (readonly [number, number])[], start: number, end: number): [number, number][] {
  const segs: number[] = []; let total = 0;
  for (let i = 1; i < path.length; i++) { const l = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); segs.push(l); total += l; }
  if (total <= start + end + 1) return [];
  const at = (d: number): [number, number] => {
    for (let i = 0; i < segs.length; i++) {
      if (d <= segs[i] || i === segs.length - 1) { const t = segs[i] ? Math.min(1, d / segs[i]) : 0; const a = path[i], b = path[i + 1]; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
      d -= segs[i];
    }
    return [path[0][0], path[0][1]];
  };
  const out: [number, number][] = [at(start)]; let acc = 0;
  for (let i = 0; i < segs.length; i++) { acc += segs[i]; if (acc > start && acc < total - end) out.push([path[i + 1][0], path[i + 1][1]]); }
  out.push(at(total - end));
  return out;
}

/** 沿折线每隔 step 取样，把底色相同的连续段合成一段；段与段在交界点相接。 */
export function coverRuns(path: readonly (readonly [number, number])[], fillAt: (x: number, y: number) => string, step = 6) {
  const samples: [number, number][] = [];
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1], [bx, by] = path[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) samples.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]);
  }
  const runs: { fill: string; points: [number, number][] }[] = [];
  for (let i = 0; i < samples.length; i++) {
    const [x, y] = samples[i];
    const next = samples[i + 1];
    const fill = next ? fillAt((x + next[0]) / 2, (y + next[1]) / 2) : runs.at(-1)?.fill ?? fillAt(x, y);
    const last = runs.at(-1);
    if (last && last.fill === fill) last.points.push([x, y]);
    else { if (last) last.points.push([x, y]); runs.push({ fill, points: [[x, y]] }); }
  }
  return runs.filter(run => run.points.length > 1);
}

const isRegion = (el: FlowElement) => !el.isDeleted && el.type !== 'arrow' && el.type !== 'line' && el.type !== 'text' && !!el.backgroundColor && el.backgroundColor !== 'transparent';

/** 线下面是什么底色：覆盖中点的最上层实心框/分组，否则画布底色。 */
function fillUnder(elements: readonly FlowElement[], x: number, y: number, fallback: string) {
  let fill = fallback;
  for (const el of elements) {
    if (!isRegion(el)) continue;
    if (x >= el.x && x <= el.x + (el.width ?? 0) && y >= el.y && y <= el.y + (el.height ?? 0)) fill = el.backgroundColor!;
  }
  return fill;
}

/**
 * 只读叠加层：在受影响的边上叠一条底色描边盖住原实线，再叠同色虚线；虚线流动全靠 CSS
 * stroke-dashoffset 动画，没有逐帧 JS，不改 Excalidraw 场景。镜头变化时只改一个 transform。
 * 夜间描边/盖线底色在 JS 里做与画布相同的 invert/hue-rotate，不给整层套 filter。
 */
export function createEdgeFlowLayer(container: HTMLElement): EdgeFlowLayer {
  const doc = container.ownerDocument;
  const svg = doc.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'dl-edge-flow');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.display = 'none';
  const root = doc.createElementNS(SVG, 'g');
  svg.appendChild(root);
  container.appendChild(svg);
  let ids: readonly string[] = [];
  let key = '';
  const set = (next: readonly string[]) => { ids = [...next]; if (!ids.length) { root.replaceChildren(); key = ''; svg.style.display = 'none'; container.removeAttribute('data-edge-flow'); } };
  const sync = (elements: readonly FlowElement[], state: FlowState) => {
    if (!ids.length) return;
    const wanted = new Set(ids);
    const edges = elements.filter(el => wanted.has(el.id) && !el.isDeleted && el.points && el.points.length > 1);
    const labels = elements.filter(el => el.type === 'text' && !el.isDeleted && el.containerId && wanted.has(el.containerId));
    const dark = container.ownerDocument.documentElement.getAttribute('data-theme') === 'dark';
    const ink = (color: string) => dark ? darkCanvasInk(color) : color;
    const bg = state.viewBackgroundColor || '#ffffff';
    const nextKey = `${dark ? 'dark' : 'light'}|` + edges.map(el => `${el.id}:${el.x},${el.y}:${el.strokeColor}:${el.strokeWidth}:${el.opacity}:${JSON.stringify(el.points)}`).join('|') + labels.map(l => `${l.id}:${l.x},${l.y},${l.width},${l.height}`).join('|') + bg
      // 盖线底色取自下面的实心区域：区域位置、尺寸或底色变了也要重画。
      + elements.filter(isRegion).map(r => `${r.id}:${r.x},${r.y},${r.width},${r.height},${r.backgroundColor}`).join('|');
    if (nextKey !== key) {
      key = nextKey;
      root.replaceChildren();
      const defs = doc.createElementNS(SVG, 'defs');
      const mask = doc.createElementNS(SVG, 'mask');
      mask.setAttribute('id', 'dl-edge-flow-mask'); mask.setAttribute('maskUnits', 'userSpaceOnUse');
      mask.setAttribute('x', '-100000'); mask.setAttribute('y', '-100000'); mask.setAttribute('width', '200000'); mask.setAttribute('height', '200000');
      const all = doc.createElementNS(SVG, 'rect');
      for (const [k, v] of [['x', '-100000'], ['y', '-100000'], ['width', '200000'], ['height', '200000'], ['fill', 'white']]) all.setAttribute(k, v);
      mask.appendChild(all);
      // 线上的文字标签保持原样：标签范围内不盖底色也不画虚线。
      for (const l of labels) {
        const r = doc.createElementNS(SVG, 'rect');
        for (const [k, v] of [['x', l.x - 3], ['y', l.y - 2], ['width', (l.width ?? 0) + 6], ['height', (l.height ?? 0) + 4]] as const) r.setAttribute(k, String(v));
        r.setAttribute('fill', 'black'); mask.appendChild(r);
      }
      defs.appendChild(mask); root.appendChild(defs);
      const group = doc.createElementNS(SVG, 'g');
      group.setAttribute('mask', 'url(#dl-edge-flow-mask)');
      for (const el of edges) {
        const abs = el.points!.map(([px, py]) => [el.x + px, el.y + py] as [number, number]);
        const pts = trimPath(abs, el.startArrowhead ? FLOW_HEAD_GAP : 0, el.endArrowhead ? FLOW_HEAD_GAP : 0);
        if (pts.length < 2) continue;
        const d = 'M' + pts.map(([px, py]) => `${px.toFixed(1)} ${py.toFixed(1)}`).join('L');
        const width = el.strokeWidth ?? 2;
        // 底色按线经过的区域分段取（跨分组边界时分组内外各用各的底色）。
        const item = doc.createElementNS(SVG, 'g');
        if (typeof el.opacity === 'number' && el.opacity < 100) item.setAttribute('opacity', String(Math.max(0, el.opacity) / 100));
        for (const run of coverRuns(pts, (x, y) => fillUnder(elements, x, y, bg))) {
          const cover = doc.createElementNS(SVG, 'path');
          cover.setAttribute('d', 'M' + run.points.map(([px, py]) => `${px.toFixed(1)} ${py.toFixed(1)}`).join('L'));
          cover.setAttribute('class', 'dl-edge-flow-cover');
          cover.setAttribute('data-ink-src', run.fill); cover.setAttribute('stroke', ink(run.fill)); cover.setAttribute('stroke-width', String(width + 2.5));
          item.appendChild(cover);
        }
        const dash = doc.createElementNS(SVG, 'path');
        dash.setAttribute('d', d); dash.setAttribute('class', 'dl-edge-flow-dash'); dash.setAttribute('data-edge', el.id);
        dash.setAttribute('data-ink-src', el.strokeColor || '#495057'); dash.setAttribute('stroke', ink(el.strokeColor || '#495057')); dash.setAttribute('stroke-width', String(width));
        item.appendChild(dash);
        // 点流动虚线（11-11）：透明粗描边当点击区，只命中线本身，盖在框上面。
        const hit = doc.createElementNS(SVG, 'path');
        hit.setAttribute('d', d); hit.setAttribute('class', 'dl-edge-flow-hit'); hit.setAttribute('data-edge', el.id);
        item.appendChild(hit);
        group.appendChild(item);
      }
      root.appendChild(group);
    }
    const rect = container.getBoundingClientRect();
    const z = state.zoom.value;
    // 点击区宽度按屏幕像素固定（鼠标 14px、触摸 24px），换算成场景单位。
    const hitWidth = String((matchMedia?.('(pointer: coarse)').matches ? 24 : 14) / z);
    for (const hit of root.querySelectorAll('.dl-edge-flow-hit')) hit.setAttribute('stroke-width', hitWidth);
    root.setAttribute('transform', `translate(${state.offsetLeft - rect.left} ${state.offsetTop - rect.top}) scale(${z}) translate(${state.scrollX} ${state.scrollY})`);
    if (svg.style.display === 'none') { svg.style.display = ''; container.setAttribute('data-edge-flow', ids.join(' ')); }
    else container.setAttribute('data-edge-flow', ids.join(' '));
  };
  return { set, sync, destroy: () => { svg.remove(); container.removeAttribute('data-edge-flow'); }, ids: () => ids };
}
