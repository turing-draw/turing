// 按组聚类的紧凑布局（elkjs layered，自底向上递归）
// - 每个组内部单独做 layered，子组作为定尺寸块参与上层布局 → 兄弟组天然不重叠、外框必包内框
// - 跨组边：在每级祖先组内部连到边界哑节点，再在 LCA 层由 ELK 正交布线 → 不穿无关组
// - 每图和每组可指定方向；未指定时自上而下
// - 结果确定：固定 randomSeed + considerModelOrder；同输入同输出
// elk 是异步的，toSkeleton 是同步的：先 await prepareLayout(lesson) 写缓存，toSkeleton 读缓存；未命中回退 dagre
import type { Lesson, LessonNode, LessonEdge, SourceRef } from './types';
import { fixRoutes, type FixStats } from './routeFix.ts';
import { diagramLesson, lessonDiagrams } from './lesson.mjs';
import { canvasLesson } from './noteRole.ts';
import { WRAP_W, textW, wrapLabel } from '../../shared/text-metrics.ts';
export { WRAP_W, textW, wrapLabel };

type Pt = { x: number; y: number };
type Box = { x: number; y: number; width: number; height: number };
export type GroupBox = Box & { depth: number; pad: number; titleH: number; tsize: number };
export type GroupLayout = {
  nodes: Record<string, Box>;
  groups: Record<string, GroupBox>;
  edges: Record<string, { points: Pt[]; x: number; y: number }>;
  wrapped: Record<string, string>;
  route?: FixStats;
};

// 与 Excalidraw 容器文字自动撑高的实际尺寸对齐（菱形/椭圆内切区更小）
export const CODE_SIZE = 18;
export const CODE_GAP = 5;
const CODE_LINE_HEIGHT = Math.ceil(CODE_SIZE * 1.25);
// 字符宽度按字号上限估算，避免连续宽字母超出容器。
const CODE_METRIC_SIZE = CODE_SIZE / 0.6;
export function sourceLabel(refs?: SourceRef[]) {
  return wrapLabel((refs || []).filter(ref => ref.code.trim()).map(ref => ref.side ? `${ref.side} · ${ref.code}` : ref.code).join('\n'), WRAP_W, CODE_METRIC_SIZE);
}
export function edgeLabelSize(edge: Pick<LessonEdge, 'label' | 'refs'>, showCode = false) {
  const code = showCode ? sourceLabel(edge.refs) : '';
  const label = edge.label || '';
  if (!label && !code) return null;
  if (!code) return { width: Math.ceil(textW(label, 16)) + 8, height: 22 };
  const labelHeight = label ? label.split('\n').length * 20 : 0;
  const codeHeight = code ? code.split('\n').length * CODE_LINE_HEIGHT : 0;
  return { width: Math.ceil(Math.max(textW(label, 16), textW(code, CODE_METRIC_SIZE))) + 8,
    height: Math.ceil(labelHeight + codeHeight + (label && code ? CODE_GAP : 0) + 2) };
}
export function nodeSize(node: Pick<LessonNode, 'shape' | 'refs'>, wrapped: string, showCode = false) {
  const lines = wrapped.split('\n').length;
  const code = showCode ? sourceLabel(node.refs) : '';
  const tw = Math.max(textW(wrapped, 20), textW(code, CODE_METRIC_SIZE));
  const th = lines * 25 + (code ? CODE_GAP + code.split('\n').length * CODE_LINE_HEIGHT : 0);
  if (node.shape === 'diamond') return { width: Math.max(200, Math.ceil(tw * 1.75 + 40)), height: Math.max(110, Math.ceil(th * 1.75 + 40)) };
  if (node.shape === 'ellipse') return { width: Math.max(180, Math.ceil(tw * 1.42 + 30)), height: Math.max(76, Math.ceil(th * 1.42 + 30)) };
  return { width: Math.max(160, Math.ceil(tw + 44)), height: Math.max(64, th + 32) };
}

const DIRS: Record<string, string> = { TB: 'DOWN', BT: 'UP', LR: 'RIGHT', RL: 'LEFT' };
const OPT = {
  nn: 24, nl: 16, en: 14, ee: 12, place: 'NETWORK_SIMPLEX' as const,
};
export const groupStyle = (h: number) => ({
  pad: h >= 3 ? 24 : h === 2 ? 20 : 16,
  tsize: h >= 3 ? 18 : h === 2 ? 16 : 15,
});

interface ElkPort {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layoutOptions?: Record<string, string>;
}
interface ElkOrderEdge {
  id: string;
  sources: string[];
  targets: string[];
}
interface ElkEdgeSection {
  startPoint: Pt;
  endPoint: Pt;
  bendPoints?: Pt[];
}
interface ElkLayoutEdge {
  id: string;
  sources?: string[];
  targets?: string[];
  sections?: ElkEdgeSection[];
  labels?: Box[];
}
interface ElkLayoutNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
interface ElkGraphResult {
  id: string;
  width: number;
  height: number;
  children?: ElkLayoutNode[];
  edges?: ElkLayoutEdge[];
}
interface ElkRunner {
  layout(graph: unknown): Promise<ElkGraphResult>;
}
type ElkConstructor = new (options?: { workerFactory?: () => Worker }) => ElkRunner;

let elk: ElkRunner | null = null;
/**
 * 回程边（edge.back === true，例如结果交回、缓存失效通知）不决定上下顺序：
 * 交给 ELK 前把它两端对调，算完再把折线反过来，箭头仍从 from 指向 to。
 */
export async function computeGroupLayout(lesson: Lesson): Promise<GroupLayout> {
  lesson = canvasLesson(lesson);
  if (!lesson.edges.some(e => e.back)) return computeForwardLayout(lesson);
  const swapped = { ...lesson, edges: lesson.edges.map(e => e.back ? { ...e, from: e.to, to: e.from } : e) };
  const out = await computeForwardLayout(swapped);
  for (const e of lesson.edges) {
    const r = e.back ? out.edges[e.id] : undefined;
    if (r) out.edges[e.id] = { ...r, points: [...r.points].reverse() };
  }
  return out;
}

let elkReady: Promise<void> | null = null;
// 首屏提速（11-11）：页面一加载就并行拉 ELK Worker，不等课程数据到了才开始下载 1.4 MB 的排版引擎。
export function preloadLayoutEngine(): Promise<void> {
  if (!elkReady) elkReady = initElk().catch(error => { elkReady = null; throw error; });
  return elkReady;
}

async function initElk() {
  if (elk) return;
  {
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      // 浏览器：Vite 将 elkjs 自带的脚本包装成 Worker 构造器，dev 和生产都加载同一资源。
      // ELK 计算全在该 Worker 里，主线程只做轻量的图拼装；不再自己包一层模块 Worker
      // （那样 dev 下预打包的 elk.bundled 会误判环境，报「_Worker is not a constructor」）。
      const [{ default: ElkApi }, { default: ElkWorker }] = await Promise.all([
        import('elkjs/lib/elk-api.js'), import('elkjs/lib/elk-worker.min.js?worker'),
      ]);
      elk = new (ElkApi as unknown as ElkConstructor)({ workerFactory: () => new ElkWorker() });
    } else {
      // Node（后端预计算 / 测试）：同进程实现。
      const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
      elk = new (ELK as unknown as ElkConstructor)();
    }
  }
}

async function computeForwardLayout(lesson: Lesson): Promise<GroupLayout> {
  // Only the worker (or the Node fallback) loads the large ELK implementation.
  if (!elk) await preloadLayoutEngine();
  const groups = lesson.groups || [];
  // Small diagrams do not need fixed group ports: retaining their previous
  // placement avoids enlarging sparse module diagrams to straighten a few edges.
  const usePorts = lesson.edges.length >= 40 && groups.length >= 2;
  const gById = new Map(groups.map(g => [g.id, g]));
  const nById = new Map(lesson.nodes.map(n => [n.id, n]));
  const realIds = [...groups.map(g => g.id), ...lesson.nodes.map(n => n.id), ...lesson.edges.map(e => e.id)];
  let internal = '__layout:';
  while (realIds.some(id => id.startsWith(internal))) internal += '_';
  const ROOT = internal + 'root';
  const inId = (id: string) => internal + 'in:' + id;
  const outId = (id: string) => internal + 'out:' + id;
  const segmentId = (id: string, container: string) => internal + 'edge:' + JSON.stringify([id, container]);
  const parent: Record<string, string> = Object.create(null);
  groups.forEach(g => g.children.forEach(c => { if (!(c in parent) && (gById.has(c) || nById.has(c))) parent[c] = g.id; }));
  const kids: Record<string, string[]> = Object.create(null);
  kids[ROOT] = [];
  groups.forEach(g => { kids[g.id] = []; });
  // 根层按原数组顺序；组内混排时以 children 顺序决定节点和子组的交错次序。
  for (const g of groups) kids[parent[g.id] ?? ROOT].push(g.id);
  for (const n of lesson.nodes) kids[parent[n.id] ?? ROOT].push(n.id);
  const diagramDirection = lesson.diagrams?.[0]?.direction;
  const main = DIRS[diagramDirection ?? lesson.direction ?? 'TB'] || 'DOWN';
  const rootDown = lesson.rootDirection !== 'right';
  const rootGroups = kids[ROOT].filter(id => gById.has(id));
  const rootNodes = kids[ROOT].filter(id => nById.has(id));
  let rootDir = rootGroups.length > 1 || (!rootDown && !diagramDirection)
    ? (rootDown ? 'DOWN' : 'RIGHT') : main;
  const rootOf = (id: string) => { while (parent[id]) id = parent[id]; return id; };
  const rootNodeIds = new Set(rootNodes);
  const rootGroupIds = new Set(rootGroups);
  const mixedEdges = lesson.edges.some(e => {
    const a = rootOf(e.from), b = rootOf(e.to);
    return a !== b && rootNodeIds.has(a) !== rootNodeIds.has(b);
  });
  const crossGroupEdges = lesson.edges.some(e => {
    const a = rootOf(e.from), b = rootOf(e.to);
    return a !== b && rootGroupIds.has(a) && rootGroupIds.has(b);
  });
  // 有跨组边时以图方向处理真实边；band 与该方向冲突时让真实边优先。
  if ((mixedEdges || crossGroupEdges) && rootDown) rootDir = main;
  // 根节点与顶层组混排且两个方向不同时，给根节点建一个不显示的容器。
  // 这样组分区遵守 rootDirection，根节点之间的边仍遵守图方向。
  let looseGroup: string | undefined;
  if (rootGroups.length && rootNodes.length && rootDir !== main && !mixedEdges) {
    looseGroup = internal + 'nodes';
    gById.set(looseGroup, { id: looseGroup, children: rootNodes, step: Infinity });
    kids[looseGroup] = rootNodes;
    kids[ROOT] = [...rootGroups, looseGroup];
    for (const id of rootNodes) parent[id] = looseGroup;
  }
  const stepOf: Record<string, number> = Object.create(null);
  lesson.nodes.forEach(n => { stepOf[n.id] = n.step; });
  const earliest = (id: string): number => {
    if (stepOf[id] != null) return stepOf[id];
    const ks = kids[id] || [];
    return (stepOf[id] = Math.min(gById.get(id)?.step ?? Infinity, ...ks.map(earliest)));
  };
  for (const k of Object.keys(kids)) {
    // 同类兄弟按 nodes/groups 的推送顺序；两类交错时保留 children 的类别顺序。
    const order = new Map<string, number>();
    if (k !== ROOT) {
      const gs = kids[k].filter(id => gById.has(id)), ns = kids[k].filter(id => nById.has(id));
      let gi = 0, ni = 0;
      for (const child of gById.get(k)?.children || []) {
        const id = gById.has(child) ? gs[gi++] : nById.has(child) ? ns[ni++] : undefined;
        if (id !== undefined) order.set(id, order.size);
      }
      for (const id of kids[k]) if (!order.has(id)) order.set(id, order.size);
    }
    kids[k].sort((a, b) => {
      const sa = earliest(a), sb = earliest(b);
      if (sa !== sb) return sa < sb ? -1 : 1;
      return k !== ROOT ? (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) : 0;
    });
  }
  const chainCache: Record<string, string[]> = Object.create(null);
  const chain = (id: string) => chainCache[id] ||= (() => { const a = [id]; let p = parent[id]; const seen = new Set([id]); while (p && !seen.has(p)) { seen.add(p); a.push(p); p = parent[p]; } a.push(ROOT); return a; })();
  const proj = (id: string, c: string) => { const ch = chain(id); const i = ch.indexOf(c); return i > 0 ? ch[i - 1] : id; };
  const lca = (u: string, v: string) => { const B = new Set(chain(v)); return chain(u).find(x => B.has(x) && x !== u && x !== v) ?? ROOT; };
  const hCache: Record<string, number> = Object.create(null);
  const height = (id: string): number => hCache[id] ??= (kids[id].filter(c => gById.has(c)).map(height).reduce((a, b) => Math.max(a, b), 0) + 1);
  const wrapped: Record<string, string> = Object.create(null);
  const size: Record<string, { width: number; height: number }> = Object.create(null);
  lesson.nodes.forEach(n => { wrapped[n.id] = wrapLabel(n.label); size[n.id] = nodeSize(n, wrapped[n.id], lesson.__showCodeNames); });
  type PE = { id: string; e: Lesson['edges'][number]; s: string; t: string; kind: 'lca' | 'out' | 'in' };
  const edgesAt: Record<string, PE[]> = Object.create(null);
  const lcaOf: Record<string, string> = Object.create(null);
  for (const e of lesson.edges) {
    if (e.from === e.to || !nById.has(e.from) || !nById.has(e.to)) continue;
    const c = lca(e.from, e.to); lcaOf[e.id] = c;
    (edgesAt[c] ||= []).push({ id: segmentId(e.id, c), e, s: proj(e.from, c), t: proj(e.to, c), kind: 'lca' });
    for (const a of chain(e.from).slice(1)) { if (a === c) break; (edgesAt[a] ||= []).push({ id: segmentId(e.id, a), e, s: proj(e.from, a), t: outId(e.id), kind: 'out' }); }
    for (const a of chain(e.to).slice(1)) { if (a === c) break; (edgesAt[a] ||= []).push({ id: segmentId(e.id, a), e, s: inId(e.id), t: proj(e.to, a), kind: 'in' }); }
  }
  interface LocalLayout { out: ElkGraphResult; pad: number; titleH: number; tsize: number; h: number }
  const local: Record<string, LocalLayout> = Object.create(null);
  const style: Record<string, { depth: number; pad: number; titleH: number; tsize: number }> = Object.create(null);
  // 根层纵向（rootDirection: 'down'）：顶层组按 band 分行，band 小的在上；同 band 同一行。
  // 默认 band = 顶层组按最早步骤排序后的序号（即每个顶层组一行，越晚推的越靠下）。
  const bandOf: Record<string, number> = Object.create(null);
  if (rootDown) {
    let i = 0;
    for (const id of kids[ROOT]) if (id !== looseGroup && gById.has(id)) { const b = gById.get(id)!.band; bandOf[id] = Number.isInteger(b) ? (b as number) : i; i++; }
  }
  const orderGraph = (layers: string[][]) => {
    const adjacency = new Map<string, string[]>();
    const add = (a: string, b: string) => adjacency.set(a, [...(adjacency.get(a) || []), b]);
    for (const { s, t } of edgesAt[ROOT] || []) add(s, t);
    const reachable = (from: string, to: string) => {
      const seen = new Set<string>(), stack = [from];
      while (stack.length) {
        const id = stack.pop()!;
        if (id === to) return true;
        if (!seen.has(id)) { seen.add(id); stack.push(...(adjacency.get(id) || [])); }
      }
      return false;
    };
    const edges: ElkOrderEdge[] = [];
    for (let i = 1; i < layers.length; i++) for (const a of layers[i - 1]) for (const b of layers[i]) {
      // 不为排列顺序反转已有的真实依赖，也不引入环。
      if (reachable(a, b) || reachable(b, a)) continue;
      add(a, b);
      edges.push({ id: `${internal}order:${edges.length}`, sources: [a], targets: [b] });
    }
    return { nodes: [] as never[], edges };
  };
  const bandGraph = (reverse = false) => {
    const bands = [...new Set(Object.values(bandOf))].sort((a, b) => a - b);
    const layers = bands.map(band => Object.keys(bandOf).filter(id => bandOf[id] === band));
    // 图方向向上时，反转虚拟边让无依赖的 band 仍从上往下；冲突时真实边优先。
    return orderGraph(reverse ? layers.reverse() : layers);
  };
  const rightOrderGraph = () => orderGraph(kids[ROOT].filter(id => id !== looseGroup && gById.has(id)).map(id => [id]));
  const portOwners: Record<string, string> = Object.create(null);
  const shiftEdgeEnds = (out: ElkGraphResult, offsets: Map<string, number>) => {
    for (const edge of out.edges || []) {
      const source = edge.sources?.[0], target = edge.targets?.[0];
      const start = (source ? offsets.get(portOwners[source] ?? source) : 0) || 0;
      const end = (target ? offsets.get(portOwners[target] ?? target) : 0) || 0;
      if (!start && !end) continue;
      for (const section of edge.sections || []) {
        const bends = section.bendPoints || [];
        if (start) { bends.unshift({ ...section.startPoint }); section.startPoint.y += start; }
        if (end) { bends.push({ ...section.endPoint }); section.endPoint.y += end; }
        section.bendPoints = bends;
      }
    }
  };
  // 混排且图方向横向时，先保留 ELK 的横向依赖，再把顶层组分到不同的纵向 band。
  const separateRootBands = (out: ElkGraphResult) => {
    const byId = new Map<string, ElkLayoutNode>((out.children || []).map(ch => [ch.id, ch]));
    const fixed = rootNodes.map(id => byId.get(id)).filter((ch): ch is ElkLayoutNode => !!ch);
    const offsets = new Map<string, number>();
    const bands = [...new Set(Object.values(bandOf))].sort((a, b) => a - b);
    let bottom = -Infinity;
    for (const band of bands) {
      const row = Object.keys(bandOf).filter(id => bandOf[id] === band).map(id => byId.get(id)).filter((ch): ch is ElkLayoutNode => !!ch);
      if (!row.length) continue;
      let dy = Math.max(0, bottom - Math.min(...row.map(ch => ch.y)));
      // 移动组时不能盖住没有父组的节点。
      for (;;) {
        let next = dy;
        for (const group of row) for (const node of fixed) {
          if (group.x < node.x + node.width && group.x + group.width > node.x &&
              group.y + dy < node.y + node.height && group.y + dy + group.height > node.y)
            next = Math.max(next, node.y + node.height + OPT.nl - group.y);
        }
        if (next === dy) break;
        dy = next;
      }
      for (const group of row) { group.y += dy; offsets.set(group.id, dy); }
      bottom = Math.max(bottom, ...row.map(ch => ch.y + ch.height + OPT.nl));
    }
    shiftEdgeEnds(out, offsets);
    out.height = Math.max(out.height, ...[...byId.values()].map(ch => ch.y + ch.height));
  };
  async function run(c: string, dir: string): Promise<LocalLayout> {
    const bg = c === ROOT && rootDown && (dir === 'DOWN' || dir === 'UP') ? bandGraph(dir === 'UP')
      : c === ROOT && !rootDown ? rightOrderGraph() : { nodes: [] as never[], edges: [] as ElkOrderEdge[] };
    // 子组已排好：跨组边在子组里连到边界哑节点。给子组块在对应边框上开固定端口，
    // 上层布线直接从端口出发，不再沿组边框绕到哑节点所在的一侧（进出组反复拐弯的来源）。
    const ports: Record<string, ElkPort[]> = Object.create(null);
    const portAt: Record<string, string> = Object.create(null);
    if (usePorts) for (const { id, e, s, t } of edgesAt[c] || []) {
      for (const [end, blk] of [['s', s], ['t', t]] as const) {
        if (!gById.has(blk) || !local[blk] || blk === looseGroup) continue;
        const inner = local[blk].out.edges?.find(x => x.id === segmentId(e.id, blk))?.sections?.[0];
        if (!inner) continue;
        const q = end === 's' ? inner.endPoint : inner.startPoint;
        const W = size[blk].width, H = size[blk].height;
        const d = [q.x, W - q.x, q.y, H - q.y], k = d.indexOf(Math.min(...d));
        const pos = k === 0 ? { x: 0, y: q.y } : k === 1 ? { x: W, y: q.y } : k === 2 ? { x: q.x, y: 0 } : { x: q.x, y: H };
        const pid = `${internal}port:${end}:${id}`;
        portOwners[pid] = blk;
        (ports[blk] ||= []).push({ id: pid, x: pos.x, y: pos.y, width: 0, height: 0,
          layoutOptions: { 'elk.port.side': ['WEST', 'EAST', 'NORTH', 'SOUTH'][k] } });
        portAt[`${id}|${end}`] = pid;
      }
    }
    const hidden = c === ROOT || c === looseGroup;
    const h = c === ROOT ? 0 : height(c);
    const { pad: p0, tsize } = groupStyle(h);
    const pad = hidden ? 0 : p0;
    // Give a group conclusion its own line below the title, before any child.
    const takeaway = hidden ? '' : gById.get(c)!.takeaway || '';
    const titleH = hidden ? 0 : tsize + 16 + (takeaway ? 24 : 0);
    const title = hidden ? '' : (gById.get(c)!.label || c);
    const graph = {
      id: c,
      layoutOptions: {
        'elk.algorithm': 'layered', 'elk.direction': dir,
        'elk.spacing.nodeNode': String(OPT.nn), 'elk.layered.spacing.nodeNodeBetweenLayers': String(OPT.nl),
        'elk.spacing.edgeNode': String(OPT.en), 'elk.spacing.edgeEdge': String(OPT.ee),
        'elk.layered.spacing.edgeNodeBetweenLayers': String(OPT.en), 'elk.layered.spacing.edgeEdgeBetweenLayers': String(OPT.ee),
        'elk.spacing.edgeLabel': '18', 'elk.spacing.labelNode': '6', 'elk.edgeLabels.placement': 'CENTER',
        'elk.edgeRouting': 'ORTHOGONAL', 'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
        'elk.layered.crossingMinimization.forceNodeModelOrder': usePorts ? 'false' : 'true',
        'elk.layered.nodePlacement.strategy': usePorts ? OPT.place : 'BRANDES_KOEPF', 'elk.randomSeed': '1',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        // 无依赖的兄弟留在同一层并排，避免独立组件打包把较晚节点放到入口上方。
        'elk.separateConnectedComponents': 'false',
        'elk.padding': `[top=${pad + titleH},left=${pad},bottom=${pad},right=${pad}]`,
        'elk.nodeSize.constraints': 'MINIMUM_SIZE',
        'elk.nodeSize.minimum': `(${Math.ceil(Math.max(textW(title, tsize), textW(takeaway, 14)) + 2 * pad + 8)},40)`,
      },
      children: [
        ...kids[c].map(id => {
          const ps = ports[id];
          return ps?.length
            ? { id, width: size[id].width, height: size[id].height, ports: ps, layoutOptions: { 'elk.portConstraints': 'FIXED_POS' } }
            : { id, width: size[id].width, height: size[id].height };
        }),
        ...(edgesAt[c] || []).filter(x => x.kind !== 'lca').map(x => ({
          id: x.kind === 'out' ? x.t : x.s, width: 2, height: 2,
          layoutOptions: { 'elk.layered.layering.layerConstraint': x.kind === 'out' ? 'LAST' : 'FIRST' },
        })),
        ...bg.nodes,
      ],
      edges: [
        ...(edgesAt[c] || []).map(({ id, e, s, t, kind }) => ({
          id, sources: [portAt[`${id}|s`] ?? s], targets: [portAt[`${id}|t`] ?? t],
          labels: kind === 'lca' && edgeLabelSize(e, lesson.__showCodeNames) ? [{ text: e.label || sourceLabel(e.refs), ...edgeLabelSize(e, lesson.__showCodeNames)! }] : [],
        })),
        ...bg.edges,
      ],
    };
    // 把排在末尾、没有任何依赖的孩子放到连通部分右侧。
    // 它们不会拉高连通部分的首层，也不会改变有依赖节点的层次或同层顺序。
    const trailing: string[] = [];
    if (dir === 'DOWN' && graph.edges.length) {
      const attached = new Set([...(edgesAt[c] || []).flatMap(x => [x.s, x.t]), ...bg.edges.flatMap(e => [...e.sources, ...e.targets])]);
      for (const id of [...kids[c]].reverse()) {
        if (attached.has(id)) break;
        trailing.unshift(id);
      }
      if (trailing.length === kids[c].length) trailing.length = 0;
      if (trailing.length) {
        const skipped = new Set(trailing);
        graph.children = graph.children.filter(child => !skipped.has(child.id));
      }
    }
    let out = await elk!.layout(graph);
    if (dir === 'DOWN') {
      const incoming = new Set([...(edgesAt[c] || []).map(x => x.t), ...bg.edges.flatMap(e => e.targets)]);
      const entry = kids[c].find(id => !incoming.has(id));
      const first = out.children?.find(ch => ch.id === entry);
      const childIds = new Set(kids[c]);
      const top = Math.min(...(out.children || []).filter(ch => childIds.has(ch.id)).map(ch => ch.y),
        ...(trailing.length ? [pad + titleH] : []));
      // ELK 对同层节点按底部对齐，高节点可能把最早入口挤到下面。
      // 先尝试上移入口，不可安全移动时才增加首层。
      if (first && first.y > top + 0.5) {
        const blocked = (out.children || []).some(ch => ch.id !== entry &&
          first.x < ch.x + ch.width && first.x + first.width > ch.x && top < ch.y + ch.height && top + first.height > ch.y);
        if (!blocked) {
          const dy = top - first.y;
          first.y = top;
          shiftEdgeEnds(out, new Map([[entry!, dy]]));
        } else {
          const node = graph.children.find(ch => ch.id === entry) as ({ layoutOptions?: Record<string, string> } | undefined);
          if (node) {
            node.layoutOptions = { ...node.layoutOptions, 'elk.layered.layering.layerConstraint': 'FIRST_SEPARATE' };
            out = await elk!.layout(graph);
          }
        }
      }
    }
    if (trailing.length) {
      const loops = new Set(lesson.edges.filter(e => e.from === e.to).map(e => e.from));
      const outChildren = (out.children ||= []);
      let right = Math.max(out.width - pad, ...outChildren
        .filter(child => loops.has(child.id)).map(child => child.x + child.width + 40));
      for (const id of trailing) {
        const { width, height } = size[id];
        const x = right + OPT.nn, y = pad + titleH;
        outChildren.push({ id, x, y, width, height });
        right = x + width + (loops.has(id) ? 40 : 0);
        out.width = right + pad;
        out.height = Math.max(out.height, y + height + pad);
      }
    }
    if (c === ROOT && rootDown && rootGroups.length > 1 && (dir === 'RIGHT' || dir === 'LEFT')) separateRootBands(out);
    return { out, pad, titleH, tsize, h };
  }
  async function layoutContainer(c: string) {
    for (const k of kids[c]) if (gById.has(k)) await layoutContainer(k);
    const dir = c === ROOT ? rootDir : DIRS[gById.get(c)?.direction ?? ''] || main;
    const best = await run(c, dir);
    local[c] = best;
    if (c !== ROOT) {
      size[c] = { width: best.out.width, height: best.out.height };
      style[c] = { depth: best.h, pad: best.pad, titleH: best.titleH, tsize: best.tsize };
    }
  }
  await layoutContainer(ROOT);

  const nodes: Record<string, Box> = Object.create(null);
  const gpos: Record<string, GroupBox> = Object.create(null);
  const allGpos: Record<string, GroupBox> = Object.create(null);
  const abs: Record<string, Pt> = Object.create(null);
  abs[ROOT] = { x: 0, y: 0 };
  const place = (c: string) => {
    for (const ch of local[c].out.children || []) {
      const x = abs[c].x + ch.x, y = abs[c].y + ch.y;
      abs[ch.id] = { x, y };
      if (gById.has(ch.id)) {
        allGpos[ch.id] = { x, y, width: ch.width, height: ch.height, ...style[ch.id] };
        if (ch.id !== looseGroup) gpos[ch.id] = allGpos[ch.id];
        place(ch.id);
      } else if (nById.has(ch.id)) nodes[ch.id] = { x, y, width: ch.width, height: ch.height };
    }
  };
  place(ROOT);
  const seg: Record<string, { pts: Pt[]; label: Box | null }> = Object.create(null);
  for (const c of Object.keys(local)) for (const e of local[c].out.edges || []) {
    const sct = e.sections?.[0]; if (!sct) continue;
    const o = abs[c]; const L = e.labels?.[0];
    seg[e.id] = {
      pts: [sct.startPoint, ...(sct.bendPoints || []), sct.endPoint].map((p: Pt) => ({ x: p.x + o.x, y: p.y + o.y })),
      label: L ? { x: L.x + o.x, y: L.y + o.y, width: L.width, height: L.height } : null,
    };
  }
  // 哑节点端 d（组内靠边）→ 组边框上的 p：沿边框走正交折线
  const join = (d: Pt, gid: string, p: Pt): Pt[] => {
    const b = allGpos[gid];
    const sides = (q: Pt) => [Math.abs(q.x - b.x), Math.abs(q.x - b.x - b.width), Math.abs(q.y - b.y), Math.abs(q.y - b.y - b.height)];
    const sd = sides(d), i = sd.indexOf(Math.min(...sd));
    const sp = sides(p), j = sp.indexOf(Math.min(...sp));
    const q = i === 0 ? { x: b.x, y: d.y } : i === 1 ? { x: b.x + b.width, y: d.y } : i === 2 ? { x: d.x, y: b.y } : { x: d.x, y: b.y + b.height };
    if (i === j) return [d, q, p];
    if ((i < 2) !== (j < 2)) return [d, q, i < 2 ? { x: q.x, y: p.y } : { x: p.x, y: q.y }, p];
    const yb = b.y + b.height;
    return [d, q, { x: q.x, y: yb }, { x: p.x, y: yb }, p];
  };
  const center = (id: string) => { const b = nodes[id]; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const edges: GroupLayout['edges'] = Object.create(null);
  for (const e of lesson.edges) {
    const c = lcaOf[e.id];
    const mid = c !== undefined ? seg[segmentId(e.id, c)] : undefined;
    if (!mid) {
      const b = nodes[e.from];
      // 自环：在节点右侧绕一圈
      const pts = e.from === e.to && b
        ? [{ x: b.x + b.width, y: b.y + b.height * 0.35 }, { x: b.x + b.width + 40, y: b.y + b.height * 0.35 }, { x: b.x + b.width + 40, y: b.y + b.height * 0.65 }, { x: b.x + b.width, y: b.y + b.height * 0.65 }]
        : [center(e.from), center(e.to)];
      edges[e.id] = { points: pts, x: pts[1].x + 4, y: pts[1].y - 14 };
      continue;
    }
    const up = chain(e.from).slice(1, chain(e.from).indexOf(c));
    const outSegs = up.map(a => [a, seg[segmentId(e.id, a)]] as const).filter(x => x[1]);
    const pts: Pt[] = [];
    const nextStart = (k: number) => (k + 1 < outSegs.length ? outSegs[k + 1][1]!.pts[0] : mid.pts[0]);
    outSegs.forEach(([a, sg], k) => { pts.push(...sg!.pts.slice(0, -1), ...join(sg!.pts[sg!.pts.length - 1], a, nextStart(k)).slice(0, -1)); });
    pts.push(...mid.pts);
    const down = chain(e.to).slice(1, chain(e.to).indexOf(c)).reverse();
    for (const a of down) {
      const sg = seg[segmentId(e.id, a)]; if (!sg) continue;
      const prev = pts.pop()!;
      pts.push(...join(sg.pts[0], a, prev).reverse().slice(0, -1), ...sg.pts);
    }
    const clean: Pt[] = [];
    for (const q of pts) {
      const l = clean[clean.length - 1];
      if (l && Math.abs(l.x - q.x) < 0.5 && Math.abs(l.y - q.y) < 0.5) continue;
      const l2 = clean[clean.length - 2];
      if (l && l2 && ((Math.abs(l2.x - l.x) < 0.5 && Math.abs(l.x - q.x) < 0.5) || (Math.abs(l2.y - l.y) < 0.5 && Math.abs(l.y - q.y) < 0.5))) clean.pop();
      clean.push(q);
    }
    const L = mid.label;
    const m = clean[Math.floor(clean.length / 2)];
    edges[e.id] = { points: clean, x: L ? L.x + L.width / 2 : m.x, y: L ? L.y + L.height / 2 : m.y };
  }
  // 布线修正：压非端点方块 / 穿无关组的边重布（局部或整条 A*），标签避开方块
  const anc = (id: string) => { const o: string[] = []; for (let c = parent[id]; c; c = parent[c]) o.push(c); return o; };
  const defs = lesson.edges.filter(e => edges[e.id]).map(e => {
    const box = lesson.__showCodeNames && sourceLabel(e.refs) ? edgeLabelSize(e, true) : null;
    return box ? { ...e, label: e.label || sourceLabel(e.refs), labelBox: box } : e;
  });
  // fixRoutes 的内部普通对象不能直接以 __proto__ 为键；给该合法 ID 临时换名。
  const special = defs.some(e => e.id === '__proto__');
  const safeId = internal + 'fixed-edge';
  const routeDefs = special ? defs.map(e => e.id === '__proto__' ? { ...e, id: safeId } : e) : defs;
  const routeEdges = special ? Object.fromEntries(Object.entries(edges).map(([id, edge]) => [id === '__proto__' ? safeId : id, edge])) : edges;
  const fixed = fixRoutes({ nodes, groups: gpos, edges: routeEdges }, routeDefs, anc);
  const fixedEdges = special ? Object.fromEntries(Object.entries(fixed.edges).map(([id, edge]) => [id === safeId ? '__proto__' : id, edge])) : fixed.edges;
  const restore = (ids: string[]) => special ? ids.map(id => id === safeId ? '__proto__' : id) : ids;
  // Wall-clock timing is diagnostic, not geometry. A deterministic value keeps
  // the full cached layout identical across browser and backend runtimes.
  return { nodes: { ...nodes }, groups: { ...gpos }, edges: fixedEdges, wrapped: { ...wrapped }, route: {
    ...fixed.stats, rerouted: restore(fixed.stats.rerouted), failed: restore(fixed.stats.failed),
    ...(fixed.stats.detoured ? { detoured: restore(fixed.stats.detoured) } : {}), ms: 0,
  } };
}

// 结构指纹：含所有影响几何的字段（step 参与组内排序，所以也算；narration/color/style 不触发重排）
export const LAYOUT_VERSION = 'rec-elk-v16-readable-code-names-note';
export const layoutKey = (input: Lesson, diagramId = lessonDiagrams(input)[0].id) => {
  const lesson = canvasLesson(diagramLesson(input, diagramId));
  const content = JSON.stringify([
    lesson.direction ?? 'TB',
    lesson.diagrams?.find(d => d.id === diagramId)?.direction ?? null,
    lesson.rootDirection || 'down',
    !!lesson.__showCodeNames,
    lesson.nodes.map(n => [n.id, n.label, n.shape, n.step, ...(lesson.__showCodeNames ? [sourceLabel(n.refs)] : [])]),
    lesson.edges.map(e => [e.id, e.from, e.to, e.label || '', ...(e.back ? [1] : []), ...(lesson.__showCodeNames ? [sourceLabel(e.refs)] : [])]),
    (lesson.groups || []).map(g => [g.id, g.label || '', g.children, g.step, g.band ?? null, g.direction ?? null, g.takeaway || '']),
  ]);
  // 双 32 位内容 hash；键同时保留内容，避免散列碰撞复用错误几何。
  let a = 2166136261, b = 5381;
  for (let i = 0; i < content.length; i++) { const c = content.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b, 33) ^ c; }
  return `${LAYOUT_VERSION}:${diagramId}:${a >>> 0}:${b >>> 0}:${content}`;
};
