import dagre from '@dagrejs/dagre';
import type { Lesson } from './types';
import { cachedLayout, type GroupBox } from './groupLayout.ts';
import { edgeLabelSize, nodeSize, wrapLabel } from './groupLayoutCore.ts';
import { canvasLesson } from './noteRole.ts';

type Box = { x: number; y: number; width: number; height: number };
type Route = { points: { x: number; y: number }[]; x: number; y: number };
export const textWidth = (text: string, size = 16) =>
  Math.max(...text.split('\n').map(line => Array.from(line).reduce(
    (width, char) => width + (char.charCodeAt(0) > 255 ? size : size * 0.6), 0)));

export function layout(lesson: Lesson): {
  nodes: Record<string, Box>; edges: Record<string, Route>; lifelines: Record<string, Box>;
  groups?: Record<string, GroupBox>; wrapped?: Record<string, string>;
} {
  lesson = canvasLesson(lesson);
  // 已由 prepareLayout 预算好 ELK 分组布局 → 直接用；未命中才回退 dagre
  const cached = cachedLayout(lesson);
  if (cached) return { nodes: cached.nodes, edges: cached.edges, lifelines: {}, groups: cached.groups, wrapped: cached.wrapped };
  const nodes: Record<string, Box> = {};
  const edges: Record<string, Route> = {};
  const lifelines: Record<string, Box> = {};
  if (lesson.layout === 'sequence') {
    const participants = lesson.nodes.filter(node => node.kind !== 'note');
    const showing = !!lesson.__showCodeNames;
    const sizes = new Map(lesson.nodes.map(node => [node.id, showing && node.refs?.some(ref => ref.code.trim()) ? nodeSize(node, wrapLabel(node.label), true) : null]));
    const spacing = Math.max(440, ...lesson.edges.map(edge => showing ? (edgeLabelSize(edge, true)?.width ?? 0) + 100 : textWidth(edge.label || '') + 100),
      ...[...sizes.values()].map(size => size ? size.width + 80 : 0));
    const maxHeader = Math.max(76, ...participants.map(node => sizes.get(node.id)?.height ?? 76));
    const maxEdgeBlock = Math.max(0, ...lesson.edges.map(edge => showing ? edgeLabelSize(edge, true)?.height ?? 0 : 0));
    // 源码名块在第一条消息上方，不能伸进参与者表头。
    const rowStart = Math.max(240, 80 + maxHeader + 84, 80 + maxHeader + maxEdgeBlock + 40);
    const rowSpacing = Math.max(120, ...lesson.edges.map(edge => (showing ? edgeLabelSize(edge, true)?.height ?? 0 : 0) + 44),
      ...lesson.nodes.filter(node => node.kind === 'note').map(node => (sizes.get(node.id)?.height ?? 0) + 30));
    participants.forEach((node, index) => {
      const size = sizes.get(node.id);
      nodes[node.id] = { x: 80 + index * spacing, y: 80, width: Math.max(190, size?.width ?? 0), height: Math.max(76, size?.height ?? 0) };
    });
    const ordered = lesson.edges.map((edge, index) => ({ edge, index }))
      .sort((a, b) => a.edge.step - b.edge.step || a.index - b.index);
    const laneX = (id: string): number => {
      const node = lesson.nodes.find(node => node.id === id)!;
      if (node.kind !== 'note') return nodes[id].x + nodes[id].width / 2;
      // 拆图后可能只有独立注释：无 lane/参与者时放在默认列，避免访问另一张图。
      return node.lane ? laneX(node.lane) : participants.length ? laneX(participants[0].id) : 80 + 190 / 2;
    };
    lesson.nodes.filter(node => node.kind === 'note').forEach(node => {
      const row = ordered.findIndex(({ edge }) => edge.to === node.id || edge.from === node.id);
      nodes[node.id] = {
        x: laneX(node.id) + 70,
        y: rowStart + (node.at ?? Math.max(0, row)) * rowSpacing - 30,
        width: Math.max(170, textWidth(node.label, 20) + 40, sizes.get(node.id)?.width ?? 0), height: Math.max(60, sizes.get(node.id)?.height ?? 0),
      };
    });
    ordered.forEach(({ edge }, row) => {
      const y = rowStart + row * rowSpacing;
      const endpoint = (id: string, other: string) => {
        const node = lesson.nodes.find(node => node.id === id)!;
        const box = nodes[id];
        return node.kind === 'note'
          ? box.x + (laneX(other) > box.x ? box.width : 0)
          : laneX(id);
      };
      const from = endpoint(edge.from, edge.to);
      const to = endpoint(edge.to, edge.from);
      // A loop needs a visible detour rather than a zero-length arrow.
      const points = from === to
        ? [{ x: from, y }, { x: from + 50, y }, { x: from + 50, y: y + 40 }, { x: to, y: y + 40 }]
        : [{ x: from, y }, { x: to, y }];
      edges[edge.id] = { points, x: (from + to) / 2, y: y - 28 };
    });
    participants.forEach(node => {
      lifelines[node.id] = { x: laneX(node.id), y: 80 + nodes[node.id].height, width: 0, height: Math.max(160, rowStart - (80 + nodes[node.id].height) + ordered.length * rowSpacing + 16) };
    });
    return { nodes, edges, lifelines };
  }
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: lesson.direction, nodesep: 100, ranksep: 120, marginx: 100, marginy: 100 });
  graph.setDefaultEdgeLabel(() => ({}));
  lesson.nodes.forEach(node => {
    const size = lesson.__showCodeNames && node.refs?.some(ref => ref.code.trim()) ? nodeSize(node, wrapLabel(node.label), true) : null;
    graph.setNode(node.id, { width: Math.max(180, textWidth(node.label, 20) + 60, size?.width ?? 0),
      height: Math.max(node.shape === 'diamond' ? 110 : 76, size?.height ?? 0) });
  });
  lesson.edges.forEach(edge => graph.setEdge(edge.from, edge.to, {
    width: Math.max(textWidth(edge.label || '') + 24, lesson.__showCodeNames ? (edgeLabelSize(edge, true)?.width ?? 0) : 0),
    height: Math.max(36, lesson.__showCodeNames ? (edgeLabelSize(edge, true)?.height ?? 0) : 0), labelpos: 'c',
  }, edge.id));
  dagre.layout(graph);
  lesson.nodes.forEach(node => {
    const box = graph.node(node.id);
    nodes[node.id] = { x: box.x - box.width / 2, y: box.y - box.height / 2, width: box.width, height: box.height };
  });
  lesson.edges.forEach(edge => {
    const route = graph.edge({ v: edge.from, w: edge.to, name: edge.id });
    edges[edge.id] = { points: route.points, x: route.x!, y: route.y! };
  });
  return { nodes, edges, lifelines };
}
