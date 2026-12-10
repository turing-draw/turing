import { convertToExcalidrawElements } from '@excalidraw/excalidraw';
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { Lesson } from './types';
import { layout, textWidth } from './layout';
import { addBridges } from './routeFix.ts';
import { diagramLesson, lessonDiagrams } from './lesson.mjs';
import { cachedLayout, prepareLayout } from './groupLayout';
import { CODE_GAP, CODE_SIZE, sourceLabel } from './groupLayoutCore';
import { colors, CODE_TEXT_COLOR, edgeSourceStroke, edgeStroke, edgeStyle, groupLook, semanticEdgeStyle, groupNestingDepths, semanticLinesEnabled } from './lineStyle';
import { moduleChips, moduleChipColors } from './moduleChips';
import { parallelDecor } from './parallelDecor';
import { parallelInferenceEnabled } from './parallel';
import { canvasLesson } from './noteRole';
import { avoidOverlaps } from './overlapAvoid';
import { areSceneFontsLoaded, onSceneFontsLoaded, sceneFontsReady } from './sceneFonts';
import { canvasFontFamily, DEFAULT_CANVAS_FONT, normalizeCanvasFont, type CanvasFontStyle } from './canvasFont.mjs';

export { edgeStroke } from './lineStyle';

export { prepareLayout } from './groupLayout';

/** 跨图模块标签默认关闭（2026-11-10 作者：链路图与模块图之间不再互相标注）。
 * 只保留给渲染回归测试：设 globalThis.__dlModuleChips = true 才绘制。 */
export const moduleChipsEnabled = () => (globalThis as typeof globalThis & { __dlModuleChips?: boolean }).__dlModuleChips === true;

// 场景按图复用；首次加载只准备当前图，其余图可在空闲时准备。
const scenes = new Map<string, ReturnType<typeof toSkeleton>>();
const staleFontScenes = new Map<string, CanvasFontStyle>();
const pendingScenes = new Map<string, Promise<void>>();
onSceneFontsLoaded(style => {
  for (const [key, entryStyle] of [...staleFontScenes]) {
    if (entryStyle === style) {
      scenes.delete(key);
      staleFontScenes.delete(key);
    }
  }
});
const evictIfFontReady = (lesson: Lesson, key: string, style: CanvasFontStyle) => {
  if (staleFontScenes.has(key) && areSceneFontsLoaded(lesson, style)) {
    scenes.delete(key);
    staleFontScenes.delete(key);
  }
};
const sceneKey = (lesson: Lesson, id: string, fontStyle: CanvasFontStyle = DEFAULT_CANVAS_FONT) => {
  const l = diagramLesson(lesson, id);
  const style = normalizeCanvasFont(fontStyle);
  // 原样式与字体风格只影响绘制场景，不改变 ELK 布局缓存及其输入。
  const base = JSON.stringify([id, l.layout, l.direction, l.rootDirection, !!l.__showCodeNames, l.nodes, l.edges, l.groups, semanticLinesEnabled(), parallelInferenceEnabled(lesson), style]);
  // 模块名和颜色来自另一张图；变化时只重建场景，不触发当前图布局。
  const chips = moduleChipsEnabled() ? moduleChips(lesson, l) : [];
  const content = chips.length ? `${base}|modules:${JSON.stringify(chips)}` : base;
  if (l.layout === 'sequence') return `${content}|sequence`;
  // A prepared ELK scene remains valid even if its separate layout cache entry
  // was evicted; a previously built dagre scene must yield to a new ELK layout.
  const elk = `${content}|elk`;
  return cachedLayout(l) || scenes.has(elk) ? elk : `${content}|dagre`;
};
export function hasDiagramScene(lesson: Lesson, id: string, fontStyle: CanvasFontStyle = DEFAULT_CANVAS_FONT) {
  const style = normalizeCanvasFont(fontStyle);
  const key = sceneKey(lesson, id, style);
  evictIfFontReady(lesson, key, style);
  return scenes.has(key);
}
export async function prepareDiagramScene(lesson: Lesson, id: string, fontStyle: CanvasFontStyle = DEFAULT_CANVAS_FONT) {
  const style = normalizeCanvasFont(fontStyle);
  const ready = await sceneFontsReady(lesson, 8000, style);
  const key = sceneKey(lesson, id, style);
  evictIfFontReady(lesson, key, style);
  if (scenes.has(key)) {
    if (key.endsWith('|dagre') || cachedLayout(lesson, id)) await prepareLayout(lesson, id);
    diagramElements(lesson, id, style);
    return;
  }
  if (pendingScenes.has(key)) return pendingScenes.get(key);
  const work = (async () => {
    try {
      await prepareLayout(lesson, id);
      const t1 = performance.now();
      diagramElements(lesson, id, style);
      if (!ready && !areSceneFontsLoaded(lesson, style)) staleFontScenes.set(sceneKey(lesson, id, style), style);
      performance.measure?.(`dl:scene:${id}`, { start: t1, end: performance.now() });
    } finally { pendingScenes.delete(key); }
  })();
  pendingScenes.set(key, work);
  return work;
}
export async function prepareDiagramScenes(lesson: Lesson, diagramId?: string, fontStyle: CanvasFontStyle = DEFAULT_CANVAS_FONT) {
  const t0 = performance.now();
  if (diagramId !== undefined) await prepareDiagramScene(lesson, diagramId, fontStyle);
  else for (const d of lessonDiagrams(lesson)) await prepareDiagramScene(lesson, d.id, fontStyle);
  performance.measure?.('dl:prepare', { start: t0, end: performance.now() });
}
export function diagramElements(lesson: Lesson, diagramId: string, fontStyle: CanvasFontStyle = DEFAULT_CANVAS_FONT) {
  const style = normalizeCanvasFont(fontStyle);
  const key = sceneKey(lesson, diagramId, style);
  evictIfFontReady(lesson, key, style);
  let elements = scenes.get(key);
  if (!elements) {
    elements = toSkeleton(lesson, diagramId, style); scenes.set(key, elements);
    if (!areSceneFontsLoaded(lesson, style)) staleFontScenes.set(key, style);
    else staleFontScenes.delete(key);
    while (scenes.size > 24) {
      const oldest = scenes.keys().next().value!;
      scenes.delete(oldest);
      staleFontScenes.delete(oldest);
    }
  } else { scenes.delete(key); scenes.set(key, elements); }
  return elements;
}

export function toSkeleton(lesson: Lesson, diagramId?: string, fontStyle: CanvasFontStyle = DEFAULT_CANVAS_FONT) {
  const fontFamily = canvasFontFamily(fontStyle);
  const fullLesson = lesson;
  const sourceDiagram = diagramLesson(lesson, diagramId);
  lesson = canvasLesson(sourceDiagram);
  const positions = layout(lesson);
  const skeleton: ExcalidrawElementSkeleton[] = [];
  const groupTitleIds = new Map<string, string>();
  const nodeCodeIds = new Map<string, string>(), edgeCodeIds = new Map<string, string>(), edgeLabelIds = new Map<string, string>();
  // Reserve generated IDs against all DSL IDs, including adversarial collisions.
  const ids = new Set([...sourceDiagram.nodes, ...sourceDiagram.edges, ...(sourceDiagram.groups || [])].map(item => item.id));
  const generatedId = (base: string) => {
    let id = base;
    while (ids.has(id)) id += '_';
    ids.add(id);
    return id;
  };
  const metadata = (step: number) => ({ customData: { step } });
  // 嵌套分组：自底向上算外框，外层必须包住内层完整范围（含内层 padding/label）
  type GBox = { x: number; y: number; width: number; height: number; depth: number };
  const groupBoxes: Record<string, GBox> = {};
  const groups = lesson.groups || [];
  const groupById = new Map(groups.map(g => [g.id, g]));
  const nodeIds = new Set(lesson.nodes.map(node => node.id));
  const nestingDepths = groupNestingDepths(groups);
  const nestDepth = (id: string, seen = new Set<string>()): number => {
    if (seen.has(id)) return 1;
    seen.add(id);
    const g = groupById.get(id);
    if (!g) return 1;
    const childGroups = g.children.filter(c => groupById.has(c));
    return childGroups.length ? 1 + Math.max(...childGroups.map(c => nestDepth(c, new Set(seen)))) : 1;
  };
  // depth 样式：越深越浅，padding 随深度略减，外层更大以便包住内层标签
  const styleFor = (depthFromLeaf: number) => {
    // depthFromLeaf: 1=最内层 … N=最外
    if (depthFromLeaf >= 3) return {
      padX: 36, padTop: 58, padBottom: 30, labelSize: 18, labelPad: 16,
    };
    if (depthFromLeaf === 2) return {
      padX: 28, padTop: 50, padBottom: 24, labelSize: 16, labelPad: 14,
    };
    return {
      padX: 22, padTop: 42, padBottom: 18, labelSize: 15, labelPad: 12,
    };
  };
  const computeGroupBox = (id: string, stack: string[] = []): GBox | null => {
    if (groupBoxes[id]) return groupBoxes[id];
    const pre = positions.groups?.[id];
    if (pre) return (groupBoxes[id] = { x: pre.x, y: pre.y, width: pre.width, height: pre.height, depth: pre.depth });
    if (stack.includes(id)) return null;
    const g = groupById.get(id);
    if (!g) return null;
    const childBoxes: { x: number; y: number; width: number; height: number }[] = [];
    for (const cid of g.children) {
      if (positions.nodes[cid]) childBoxes.push(positions.nodes[cid]);
      else if (groupById.has(cid)) {
        const inner = computeGroupBox(cid, [...stack, id]);
        if (inner) childBoxes.push(inner);
      }
    }
    if (!childBoxes.length) return null;
    const depth = nestDepth(id);
    const st = styleFor(depth);
    const x = Math.min(...childBoxes.map(b => b.x)) - st.padX;
    const y = Math.min(...childBoxes.map(b => b.y)) - st.padTop - (g.takeaway ? 24 : 0);
    const right = Math.max(Math.max(...childBoxes.map(b => b.x + b.width)) + st.padX,
      x + st.labelPad + Math.max(textWidth(g.label || g.id, st.labelSize), textWidth(g.takeaway || '', 14)) + st.padX);
    const bottom = Math.max(...childBoxes.map(b => b.y + b.height)) + st.padBottom;
    const box: GBox = { x, y, width: right - x, height: bottom - y, depth };
    groupBoxes[id] = box;
    return box;
  };
  groups.forEach(g => computeGroupBox(g.id));
  // 浅层（外层）先画，深层盖在上面，保证层次可读
  const ordered = [...groups].sort((a, b) => (groupBoxes[b.id]?.depth ?? 0) - (groupBoxes[a.id]?.depth ?? 0));
  for (const group of ordered) {
    const box = groupBoxes[group.id];
    if (!box) continue;
    const st = styleFor(box.depth);
    const pre = positions.groups?.[group.id];
    // ELK 布局：标题在 pad+titleH 的顶带内垂直居中；字号与布局保持一致
    const labelSize = pre ? pre.tsize : st.labelSize;
    const titleX = pre ? box.x + pre.pad : box.x + st.labelPad;
    const titleBand = group.takeaway ? labelSize + 16 : pre?.titleH;
    const titleY = pre ? box.y + Math.max(4, Math.round((pre.pad + (titleBand ?? pre.titleH) - labelSize * 1.25) / 2)) : box.y + Math.max(8, Math.floor((st.padTop - st.labelSize) / 2));
    const pal = group.color ? colors[group.color] : undefined;
    const look = groupLook(group, box.depth, nestingDepths.get(group.id) ?? 1);
    const flattened = group.children.length === 1 && nodeIds.has(group.children[0]);
    const interior = !!group.style && group.style !== 'solid';
    skeleton.push({
      type: 'rectangle', id: group.id, x: box.x, y: box.y, width: box.width, height: box.height,
      ...look,
      ...(flattened ? { strokeColor: 'transparent', backgroundColor: 'transparent' } : {}),
      fillStyle: 'solid', roughness: 0,
      customData: { step: group.step, dlGroup: true, dlStyle: look.strokeStyle,
        dlInterior: interior, dlFlattened: flattened, dlGroupColor: group.color },
    });
    skeleton.push({
      type: 'text', id: groupTitleIds.set(group.id, generatedId(`${group.id}_title`)).get(group.id)!,
      x: titleX, y: titleY,
      text: group.label || group.id, fontSize: flattened ? labelSize - 2 : labelSize, fontFamily, strokeColor: pal ? pal[0] : '#495057',
      customData: { step: group.step, dlOwner: group.id },
    });
  }
  for (const node of lesson.nodes) {
    const line = positions.lifelines[node.id];
    if (line) skeleton.push({ type: 'line', id: generatedId(`${node.id}_lifeline`),
      x: line.x, y: line.y, points: [[0, 0], [0, line.height]],
      strokeStyle: 'dashed', strokeColor: '#adb5bd', roughness: 0, customData: { step: node.step, dlOwner: node.id } });
  }
  // z 序：组 → 连线 → 节点（实心底）→ 连线标签。兜底：任何残留压在方块上的线段都被方块盖住（日/夜间同理，夜间整体反相）
  // 跳线：剩余交叉点在水平段上画小半圆桥（仅显示用，布局缓存不变）
  const bridged = lesson.layout === 'sequence' ? {} : addBridges(lesson.edges.map(e => e.id), positions.edges);
  for (const edge of lesson.edges) {
    const route = positions.edges[edge.id];
    const pts = bridged[edge.id] || route.points;
    const first = pts[0];
    const style = edgeStyle(edge);
    skeleton.push({ type: 'arrow', id: edge.id, x: first.x, y: first.y,
      points: pts.map(point => [point.x - first.x, point.y - first.y]),
      ...(lesson.layout === 'sequence' ? {} : { start: { id: edge.from }, end: { id: edge.to } }),
      strokeColor: edgeSourceStroke(lesson, edge), strokeWidth: 2,
      // dlSemanticStroke / dlSemanticStyle 保留连线原本的语义色和线型（跨进程/线程），演示动画按它们选样式；画布描边一律实线。
      strokeStyle: style, roughness: 0, customData: { step: edge.step, dlStyle: style, dlSemanticStroke: edgeStroke(edge.color), dlSemanticStyle: semanticEdgeStyle(edge) } });
  }
  for (const node of lesson.nodes) {
    const [strokeColor, backgroundColor] = colors[node.color || 'blue'] || colors.blue;
    skeleton.push({ type: node.shape, id: node.id, ...positions.nodes[node.id],
      strokeColor, backgroundColor, fillStyle: 'solid', strokeWidth: 2, roughness: 0,
      label: { text: positions.wrapped?.[node.id] ?? node.label, fontSize: 20, fontFamily, strokeColor: '#1e293b' }, ...metadata(node.step) });
    const code = lesson.__showCodeNames ? sourceLabel(node.refs) : '';
    if (code) {
      const id = generatedId(`${node.id}_code`); nodeCodeIds.set(node.id, id);
      skeleton.push({ type: 'text', id, x: positions.nodes[node.id].x, y: positions.nodes[node.id].y,
        text: code, fontSize: CODE_SIZE, fontFamily: 2, strokeColor: CODE_TEXT_COLOR, customData: { step: node.step, dlOwner: node.id, dlCodeName: true } });
    }
  }
  for (const edge of lesson.edges) {
    const route = positions.edges[edge.id];
    if (edge.label) {
      const id = generatedId(`${edge.id}_label`); edgeLabelIds.set(edge.id, id);
      skeleton.push({ type: 'text', id,
      x: route.x - textWidth(edge.label) / 2, y: route.y - 10,
      text: edge.label, fontSize: 16, fontFamily, strokeColor: edgeSourceStroke(lesson, edge),
      customData: { step: edge.step, dlOwner: edge.id } });
    }
    const code = lesson.__showCodeNames ? sourceLabel(edge.refs) : '';
    if (code) {
      const id = generatedId(`${edge.id}_code`); edgeCodeIds.set(edge.id, id);
      skeleton.push({ type: 'text', id, x: route.x, y: route.y, text: code, fontSize: CODE_SIZE, fontFamily: 2,
        strokeColor: CODE_TEXT_COLOR, customData: { step: edge.step, dlOwner: edge.id, dlCodeName: true } });
    }
  }
  let baseElements = convertToExcalidrawElements(skeleton, { regenerateIds: false });
  const byElementId = new Map(baseElements.map(element => [element.id, element]));
  const replaced = new Map<string, (typeof baseElements)[number]>();
  // 宽字符（如连续 W）在普通体下可能比估算字宽更宽：仅在组标题实测超出分组右边框时微缩字号，不改变 ELK 框尺寸。
  for (const [groupId, titleId] of groupTitleIds) {
    const title = byElementId.get(titleId), box = groupBoxes[groupId], frame = byElementId.get(groupId);
    if (!title || title.type !== 'text' || !box || frame?.customData?.dlFlattened) continue;
    const pre = positions.groups?.[groupId];
    const rightPad = pre ? pre.pad : styleFor(box.depth).labelPad;
    const avail = box.x + box.width - title.x - rightPad;
    if (avail > 24 && title.width > avail + 1) {
      const nextSize = Math.max(11, Math.floor(title.fontSize * (avail / title.width)));
      if (nextSize < title.fontSize) {
        const [fitted] = convertToExcalidrawElements([{
          type: 'text', id: title.id, x: title.x, y: title.y, text: title.text,
          fontSize: nextSize, fontFamily, strokeColor: title.strokeColor,
          ...(title.customData ? { customData: title.customData } : {}),
        }], { regenerateIds: false });
        if (fitted) {
          const dy = Math.round((title.height - fitted.height) / 2);
          replaced.set(title.id, dy ? { ...fitted, y: title.y + dy } : fitted);
        }
      }
    }
  }
  const shifted = new Map<string, { x: number; y: number }>();
  for (const [owner, id] of nodeCodeIds) {
    const code = byElementId.get(id), box = positions.nodes[owner];
    const label = baseElements.find(element => element.type === 'text' && element.containerId === owner);
    if (!code || !label) continue;
    const top = box.y + (box.height - label.height - CODE_GAP - code.height) / 2;
    shifted.set(label.id, { x: label.x, y: top });
    shifted.set(id, { x: box.x + (box.width - code.width) / 2, y: top + label.height + CODE_GAP });
  }
  if (lesson.layout === 'sequence') {
    for (const [owner, id] of edgeLabelIds) {
      if (edgeCodeIds.has(owner)) continue;
      const label = byElementId.get(id), route = positions.edges[owner];
      if (!label || !route) continue;
      // 时序图多行消息标签按实测高度向上让位，保证底边始终位于箭头线上方。
      const arrowY = route.points[0]?.y ?? (route.y + 28);
      const y = Math.min(label.y, arrowY - label.height - 8);
      const x = route.x - label.width / 2;
      if (x !== label.x || y !== label.y) shifted.set(id, { x, y });
    }
  }
  for (const [owner, id] of edgeCodeIds) {
    const code = byElementId.get(id), label = byElementId.get(edgeLabelIds.get(owner) || ''), route = positions.edges[owner];
    if (!code) continue;
    const block = (label?.height ?? 0) + (label ? CODE_GAP : 0) + code.height;
    // 时序图的消息标签在箭头上方：整块底边对齐原标签底边，不压到箭头。
    const top = lesson.layout === 'sequence' ? route.y + (label?.height ?? 0) / 2 - block : route.y - block / 2;
    if (label) shifted.set(label.id, { x: route.x - label.width / 2, y: top });
    shifted.set(id, { x: route.x - code.width / 2, y: top + (label?.height ?? 0) + (label ? CODE_GAP : 0) });
  }
  if (replaced.size || shifted.size) {
    baseElements = baseElements.map(element => {
      const next = replaced.get(element.id) ?? element;
      return shifted.has(next.id) ? { ...next, ...shifted.get(next.id)! } : next;
    });
  }
  baseElements.forEach(element => ids.add(element.id));
  const decor = parallelDecor(lesson, baseElements, generatedId, parallelInferenceEnabled(fullLesson), fontFamily);
  const firstNode = baseElements.findIndex(element => nodeIds.has(element.id));
  const insertAt = firstNode < 0 ? baseElements.length : firstNode;
  const elements = decor.back.length || decor.front.length
    ? [...baseElements.slice(0, insertAt), ...decor.back, ...baseElements.slice(insertAt), ...decor.front]
    : baseElements;
  // 链路图和模块图之间不再互相标注（2026-11-10 作者）：默认不画「▸ 所属模块」标签。
  const chips = moduleChipsEnabled() ? moduleChips(fullLesson, lesson) : [];
  // 渲染期避让：用实测字框把压线/压字的标签挪开（见 overlapAvoid.ts）。
  const finish = (all: typeof elements) => lesson.layout === 'sequence' ? all : avoidOverlaps(all, nodeIds, groupTitleIds, new Set(lesson.edges.filter(e => e.seq && typeof e.seq === 'object').map(e => e.id)));
  if (!chips.length) return finish(elements);

  // Text metrics come from Excalidraw itself; the badges never enter ELK.
  elements.forEach(element => ids.add(element.id));
  const chipSkeleton: ExcalidrawElementSkeleton[] = [];
  for (const chip of chips) {
    const [textColor, backgroundColor] = moduleChipColors(chip.color);
    const customData = { step: chip.step, dlOwner: chip.owner, dlModuleChip: true, dlModuleTarget: chip.target, dlModuleName: chip.name };
    chipSkeleton.push({ type: 'rectangle', id: generatedId(`${chip.owner}_module_chip`), x: 0, y: 0, width: 1, height: 1,
      backgroundColor, strokeColor: 'transparent', fillStyle: 'solid', roughness: 0, roundness: { type: 3 }, customData });
    chipSkeleton.push({ type: 'text', id: generatedId(`${chip.owner}_module_label`), x: 0, y: 0,
      text: `▸ ${chip.name}`, fontSize: 13, fontFamily, strokeColor: textColor, customData });
  }
  const chipElements = convertToExcalidrawElements(chipSkeleton, { regenerateIds: false });
  type Bounds = { x: number; y: number; width: number; height: number };
  const byId = new Map(elements.map(element => [element.id, element]));
  const titles = new Map(elements.filter(element => element.type === 'text' && !element.customData?.dlDecor && typeof element.customData?.dlOwner === 'string')
    .map(element => [element.customData!.dlOwner as string, element]));
  // Group rectangles contain their descendants, so only their titles, actual
  // nodes, and other text are obstacles. Previously placed chips also count.
  const obstacles: Bounds[] = elements.filter(element => element.type === 'text' || nodeIds.has(element.id) || element.customData?.dlDecor)
    .map(({ x, y, width, height }) => ({ x, y, width: Math.abs(width), height: Math.abs(height) }));
  const gap = 6;
  const conflicts = (box: Bounds) => obstacles.filter(other =>
    box.x < other.x + other.width + gap && box.x + box.width + gap > other.x &&
    box.y < other.y + other.height + gap && box.y + box.height + gap > other.y);
  const rendered = [] as typeof elements;
  chips.forEach((chip, index) => {
    const background = chipElements[index * 2], text = chipElements[index * 2 + 1];
    const owner = byId.get(chip.owner), title = titles.get(chip.owner);
    if (!owner || (chip.ownerType === 'group' && !title)) return;
    const width = text.width + 16, height = Math.max(20, text.height + 6);
    let box: Bounds;
    if (chip.ownerType === 'group') {
      const lineHeight = title!.type === 'text' ? title!.fontSize * title!.lineHeight : title!.height;
      box = { x: title!.x + title!.width + gap + 2, y: title!.y + (lineHeight - height) / 2, width, height };
      // Keep the badge on the title row, advancing past any other title/node.
      for (let blocked = conflicts(box); blocked.length; blocked = conflicts(box)) {
        box.x = Math.max(box.x, Math.min(...blocked.map(item => item.x + item.width + gap)));
      }
    } else {
      box = { x: owner.x + owner.width + gap, y: owner.y - height / 2, width, height };
      if (conflicts(box).length) {
        // A crowded right side uses a left-aligned position above the node.
        box.x = owner.x; box.y = owner.y - height - gap;
        for (let blocked = conflicts(box); blocked.length; blocked = conflicts(box)) {
          box.y = Math.min(box.y, Math.max(...blocked.map(item => item.y - height - gap)));
        }
      }
    }
    obstacles.push(box);
    rendered.push({ ...background, ...box }, { ...text, x: box.x + 8, y: box.y + (height - text.height) / 2 });
  });
  return finish([...elements, ...rendered]);
}
