// 统一画布和边信息的线型：连线一律画实线（11-11：默认全部实线静止，选中/当前步才由流动层画虚线）；
// 数据里红色非实线仍表示跨进程，只用于演示动画选样式（semanticEdgeStyle），不再画成静态虚线；
// 非实线组只保留分层淡底，原本的实线组框保持原样。
// 时序图生命线不经过这里。将 globalThis.__dlRawLines 设为 true 可临时恢复连线的原始样式。
import type { Lesson, LessonGroup, LineStyle } from './types';

export const SEMANTIC_LINES = true;
export const semanticLinesEnabled = () => SEMANTIC_LINES && (globalThis as typeof globalThis & { __dlRawLines?: boolean }).__dlRawLines !== true;

// 调试开关改变时通知画布重绘，取消监听后保留最后设置的值。
export function watchRawLines(onChange: () => void) {
  const root = globalThis as typeof globalThis & { __dlRawLines?: boolean };
  const previous = Object.getOwnPropertyDescriptor(root, '__dlRawLines');
  if (previous && (!previous.configurable || previous.get || previous.set)) return () => {};
  let value = root.__dlRawLines;
  const get = () => value;
  Object.defineProperty(root, '__dlRawLines', {
    configurable: true, enumerable: previous?.enumerable ?? true, get,
    set(next: boolean | undefined) {
      const changed = (value === true) !== (next === true);
      value = next;
      if (changed) onChange();
    },
  });
  onChange();
  return () => {
    if (Object.getOwnPropertyDescriptor(root, '__dlRawLines')?.get !== get) return;
    if (previous) Object.defineProperty(root, '__dlRawLines', { ...previous, value });
    else if (value === undefined) delete root.__dlRawLines;
    else Object.defineProperty(root, '__dlRawLines', { configurable: true, enumerable: true, writable: true, value });
  };
}

export const colors: Record<string, [string, string]> = {
  blue: ['#1971c2', '#d0ebff'], violet: ['#7048e8', '#e5dbff'],
  green: ['#2f9e44', '#d3f9d8'], yellow: ['#e67700', '#fff3bf'],
  red: ['#e03131', '#ffe3e3'], gray: ['#495057', '#f1f3f5'],
};
export const CODE_TEXT_COLOR = '#526177';
// 深色画布会整体反相；描边和底色在两种主题中都保持同样的明暗层次。
export const groupTint: Record<string, string> = {
  blue: '#e7f5ff', violet: '#f3f0ff', green: '#ebfbee', yellow: '#fff9db', red: '#fff5f5', gray: '#f1f3f5',
};
const EDGE_DEFAULT = '#64748b';
export const edgeStroke = (color?: string) => (color && colors[color] ? colors[color][0] : EDGE_DEFAULT);

/**
 * 箭头颜色跟随来源模块（2026-11-10 作者）：从哪个节点/分组出来就用它的描边色。
 * 只在绘制时计算，不改存储的课程；来源不是本图节点或有色分组时保留连线原色。
 * 深色主题整体反相画布，节点和箭头一起变化，层次保持一致。
 */
export function edgeSourceStroke(lesson: Pick<Lesson, 'nodes' | 'groups'>, edge: { from: string; color?: string }) {
  const node = lesson.nodes.find(item => item.id === edge.from);
  if (node) return (colors[node.color || 'blue'] || colors.blue)[0];
  const group = (lesson.groups ?? []).find(item => item.id === edge.from);
  if (group?.color && colors[group.color]) return colors[group.color][0];
  return edgeStroke(edge.color);
}

type Styled = { style?: LineStyle; color?: string };
const rawStyle = (item: Styled): LineStyle => item.style || 'solid';

/** 画布与边信息里的线型：默认全部实线；__dlRawLines=true 时恢复数据原样（调试用）。 */
export function edgeStyle(edge: Styled): LineStyle {
  const style = rawStyle(edge);
  if (!semanticLinesEnabled()) return style;
  return 'solid';
}

/** 连线的语义线型：红色非实线 = 跨进程（dashed），其余 solid。只给演示动画选样式用，不决定画布描边。 */
export function semanticEdgeStyle(edge: Styled): LineStyle {
  const style = rawStyle(edge);
  if (!semanticLinesEnabled()) return style;
  return edge.color === 'red' && style !== 'solid' ? 'dashed' : 'solid';
}

// 和组的色板混合，每次加深一档；同一算法用于嵌套层级和点名时的高亮。
export function deepenGroupTint(backgroundColor: string, color?: string, amount = 0.12) {
  const target = colors[color || 'gray']?.[0] ?? colors.gray[0];
  const from = backgroundColor.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  const to = target.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i)!;
  if (!from) return backgroundColor;
  return `#${[1, 2, 3].map(i => {
    const a = parseInt(from[i], 16), b = parseInt(to[i], 16);
    return Math.round(a + (b - a) * amount).toString(16).padStart(2, '0');
  }).join('')}`;
}

/** 组的实际嵌套层级，顶层为 1；布局自己的 depth 则是从叶子向外数。 */
export function groupNestingDepths(groups: readonly LessonGroup[]) {
  const parents = new Map(groups.map(group => [group.id, [] as string[]]));
  for (const group of groups) for (const child of group.children) parents.get(child)?.push(group.id);
  const depths = new Map<string, number>();
  const depthOf = (id: string, visiting = new Set<string>()): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const parentIds = parents.get(id) ?? [];
    const depth = parentIds.length ? 1 + Math.max(...parentIds.map(parent => depthOf(parent, visiting))) : 1;
    visiting.delete(id);
    depths.set(id, depth);
    return depth;
  };
  for (const group of groups) depthOf(group.id);
  return depths;
}

export const NEST_STEP = 0.08;

export type GroupLook = {
  strokeStyle: LineStyle;
  strokeColor: string;
  strokeWidth: 1 | 2;
  backgroundColor: string;
};

export function groupLook(group: Styled, boxDepth: number, nestingDepth = boxDepth): GroupLook {
  const fallback = boxDepth >= 3
    ? { backgroundColor: '#e9ecef', strokeColor: '#adb5bd', strokeWidth: 2 as const }
    : boxDepth === 2
      ? { backgroundColor: '#f1f3f5', strokeColor: '#ced4da', strokeWidth: 2 as const }
      : { backgroundColor: '#f8f9fa', strokeColor: '#dee2e6', strokeWidth: 1 as const };
  const palette = group.color ? colors[group.color] : undefined;
  const style = rawStyle(group);
  const interior = style !== 'solid';
  let backgroundColor = palette ? groupTint[group.color!] : interior ? groupTint.gray : fallback.backgroundColor;
  // 所有组按嵌套层级逐级加深（每层 8%），内层实线模块也不会比外层线程块更浅。
  for (let i = 1; i < nestingDepth; i++) backgroundColor = deepenGroupTint(backgroundColor, group.color, NEST_STEP);
  return {
    strokeStyle: interior ? 'solid' : style,
    // 0 会在 Excalidraw 生成元素时被默认线宽替换；transparent 保留且不会画出描边。
    strokeColor: interior ? 'transparent' : palette?.[0] ?? fallback.strokeColor,
    strokeWidth: interior ? 1 : palette ? 2 : fallback.strokeWidth,
    backgroundColor,
  };
}

