/**
 * 高亮框呼吸灯（2026-11-13 21:20）：点中的框、或讲解卡片当前步/子点高亮的框，边框亮暗循环。
 * 只读 SVG 叠加层：按场景里高亮框的几何，在原边框上画一圈同色描边（虚线框沿用原线型），
 * 整层 opacity 由 CSS 动画驱动（合成层动画，没有逐帧 JS，不改 Excalidraw 场景）；
 * 镜头变化时只改一个 transform。夜间描边在 JS 里做与画布相同的 invert/hue-rotate，不给整层套 filter，避免和 opacity 动画叠在一起每帧重绘。不加外扩光晕，也不叠第二圈框。
 * prefers-reduced-motion 时动画关闭、整层常亮，等于静态加粗高亮。连线不在这里处理（见 edgeFlow.ts）。
 */
const SVG = 'http://www.w3.org/2000/svg';

export type BreatheElement = { id: string; type: string; x: number; y: number; width?: number; height?: number; angle?: number;
  strokeColor?: string; strokeWidth?: number; strokeStyle?: string; opacity?: number; isDeleted?: boolean;
  roundness?: { type: number; value?: number } | null };
type BreatheState = { scrollX: number; scrollY: number; zoom: { value: number }; offsetLeft: number; offsetTop: number };
export type BreatheStyle = { strokeColor: string; strokeWidth: number };
export type BreatheLayer = { set: (ids: readonly string[], styles?: Readonly<Record<string, BreatheStyle>>) => void; sync: (elements: readonly BreatheElement[], state: BreatheState) => void; destroy: () => void; ids: () => readonly string[] };

const SHAPES = new Set(['rectangle', 'ellipse', 'diamond']);

/** 与画布夜间滤镜 invert(93%) hue-rotate(180deg) 相同的逐通道变换。
 * 描边直接用变换后的颜色，整层就不必再套 filter，opacity 动画才能留在合成层。 */
export function darkCanvasInk(color: string): string {
  if (!/^#[\da-f]{6}$/i.test(color)) return color;
  const [r, g, b] = [1, 3, 5].map(i => 0.93 - 0.86 * parseInt(color.slice(i, i + 2), 16) / 255);
  return '#' + [
    -0.574 * r + 1.430 * g + 0.144 * b,
    0.426 * r + 0.430 * g + 0.144 * b,
    0.426 * r + 1.430 * g - 0.856 * b,
  ].map(v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
}


/** 虚线/点线框沿用原线型，避免用实线盖住分组框的线型。数值与 Excalidraw 常见 dash 相近。 */
export function dashArray(style: string | undefined, strokeWidth: number): string | undefined {
  if (style === 'dashed') return `8 ${8 + strokeWidth}`;
  if (style === 'dotted') return `1.5 ${6 + strokeWidth}`;
  return undefined;
}

/** Excalidraw 圆角半径（与 getCornerRadius 一致）：比例圆角 25%；自适应圆角 ≤ 32。 */
export function cornerRadius(size: number, roundness: BreatheElement['roundness']): number {
  if (!roundness) return 0;
  if (roundness.type === 3) {
    const fixed = roundness.value ?? 32;
    return size <= fixed / 0.25 ? size * 0.25 : fixed;
  }
  return size * 0.25;
}

/** 要呼吸的框：图形（矩形/椭圆/菱形），有效描边可见且有尺寸；不含连线和文字。
 * 分组框的底描边可能是 transparent，但 styles 会给出高亮色，要用有效颜色判断，不能先把它们滤掉。 */
/** 点中拍平组（单子节点、标题可点）时，呼吸的是那个可见子节点，不给透明外框再画一圈。 */
export function resolveBreathePick(
  pick: string | null | undefined,
  elements: readonly { id: string; customData?: Record<string, unknown> }[],
  groups?: readonly { id: string; children: readonly string[] }[],
): string | null {
  if (!pick) return null;
  const el = elements.find(item => item.id === pick);
  if (!el?.customData?.dlFlattened) return pick;
  const child = groups?.find(group => group.id === pick)?.children[0];
  return child ?? null;
}

export function breatheShapes(elements: readonly BreatheElement[], ids: readonly string[],
    styles?: Readonly<Record<string, BreatheStyle>>): BreatheElement[] {
  const wanted = new Set(ids);
  return elements.filter(el => {
    if (!wanted.has(el.id) || el.isDeleted || !SHAPES.has(el.type) || (el.width ?? 0) <= 0 || (el.height ?? 0) <= 0) return false;
    const color = styles?.[el.id]?.strokeColor ?? el.strokeColor;
    return !!color && color !== 'transparent';
  });
}

/** 一个框的轮廓（场景坐标）：返回 SVG 标签名和属性。 */
export function outline(el: BreatheElement): { tag: 'rect' | 'ellipse' | 'polygon'; attrs: Record<string, string> } {
  const w = el.width ?? 0, h = el.height ?? 0;
  const f = (n: number) => String(Math.round(n * 10) / 10);
  if (el.type === 'ellipse') return { tag: 'ellipse', attrs: { cx: f(el.x + w / 2), cy: f(el.y + h / 2), rx: f(w / 2), ry: f(h / 2) } };
  if (el.type === 'diamond') return { tag: 'polygon', attrs: { points: [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]].map(([px, py]) => `${f(el.x + px)},${f(el.y + py)}`).join(' ') } };
  const r = cornerRadius(Math.min(w, h), el.roundness);
  return { tag: 'rect', attrs: { x: f(el.x), y: f(el.y), width: f(w), height: f(h), rx: f(r), ry: f(r) } };
}

export function createBreatheLayer(container: HTMLElement): BreatheLayer {
  const doc = container.ownerDocument;
  const svg = doc.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'dl-breathe');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.display = 'none';
  const root = doc.createElementNS(SVG, 'g');
  svg.appendChild(root);
  container.appendChild(svg);
  let ids: readonly string[] = [];
  let styles: Readonly<Record<string, BreatheStyle>> = {};
  let key = '';
  let camera = '';
  const hide = () => { root.replaceChildren(); key = ''; svg.style.display = 'none'; container.removeAttribute('data-breathe'); };
  const set = (next: readonly string[], nextStyles?: Readonly<Record<string, BreatheStyle>>) => {
    ids = [...next]; styles = nextStyles ?? {};
    if (!ids.length) hide();
  };
  const sync = (elements: readonly BreatheElement[], state: BreatheState) => {
    if (!ids.length) return;
    const shapes = breatheShapes(elements, ids, styles);
    if (!shapes.length) { hide(); return; }
    const dark = container.ownerDocument.documentElement.getAttribute('data-theme') === 'dark';
    const ink = (color: string) => dark ? darkCanvasInk(color) : color;
    const nextKey = `${dark ? 'dark' : 'light'}|` + shapes.map(el => {
      const look = styles[el.id];
      const color = look?.strokeColor ?? el.strokeColor;
      const width = look?.strokeWidth ?? Math.max(4, (el.strokeWidth ?? 2) + 2);
      return `${el.id}:${el.type}:${el.x},${el.y},${el.width},${el.height},${el.angle ?? 0}:${color}:${width}:${el.strokeStyle}:${el.opacity}:${el.roundness?.type ?? ''}`;
    }).join('|');
    if (nextKey !== key) {
      key = nextKey;
      root.replaceChildren();
      for (const el of shapes) {
        const { tag, attrs } = outline(el);
        const look = styles[el.id];
        const color = ink(look?.strokeColor ?? el.strokeColor!);
        const width = look?.strokeWidth ?? Math.max(4, (el.strokeWidth ?? 2) + 2);
        const item = doc.createElementNS(SVG, 'g');
        item.setAttribute('data-id', el.id);
        if (el.angle) item.setAttribute('transform', `rotate(${(el.angle * 180 / Math.PI).toFixed(2)} ${(el.x + (el.width ?? 0) / 2).toFixed(1)} ${(el.y + (el.height ?? 0) / 2).toFixed(1)})`);
        if (typeof el.opacity === 'number' && el.opacity < 100) item.setAttribute('opacity', String(Math.max(0, el.opacity) / 100));
        const shape = doc.createElementNS(SVG, tag);
        for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
        shape.setAttribute('class', 'dl-breathe-core');
        shape.setAttribute('stroke', color);
        shape.setAttribute('stroke-width', String(width));
        const dash = dashArray(el.strokeStyle, el.strokeWidth ?? 2);
        if (dash) shape.setAttribute('stroke-dasharray', dash);
        item.appendChild(shape);
        root.appendChild(item);
      }
    }
    const rect = container.getBoundingClientRect();
    const nextCamera = `translate(${state.offsetLeft - rect.left} ${state.offsetTop - rect.top}) scale(${state.zoom.value}) translate(${state.scrollX} ${state.scrollY})`;
    if (nextCamera !== camera) { camera = nextCamera; root.setAttribute('transform', nextCamera); }
    if (svg.style.display === 'none') svg.style.display = '';
    container.setAttribute('data-breathe', shapes.map(el => el.id).join(' '));
  };
  return { set, sync, destroy: () => { svg.remove(); container.removeAttribute('data-breathe'); }, ids: () => ids };
}
