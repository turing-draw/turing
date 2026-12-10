import type { LessonFrame } from './types';
// 高亮只改变元素本身的描边或底色，不增加场景元素。
// 焦点包含组后代和两端都在焦点内的连线；覆盖当前图至少 80% 时，不高亮。
// 切步先结束旧动画，再从基础场景计算样式；减少动态效果时直接到终态。
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { Lesson } from './types';
import { CaptureUpdateAction } from '@excalidraw/excalidraw';
import { beginCamera, finishCameraPlan } from './cameraControl.ts';
export { cancelCamera } from './cameraControl.ts';
import { diagramElements } from './toSkeleton';
import type { CanvasFontStyle } from './canvasFont.mjs';
import { diagramLesson, lessonDiagrams } from './lesson.mjs';
import { colors, deepenGroupTint } from './lineStyle';
import { elementBounds, pointFrames, type PointFrame } from './pointFraming';
import { overviewCamera, OVERVIEW_PAD, type OverviewPad } from './overviewFit.mjs';
export { overviewCamera, OVERVIEW_PAD, EMBED_OVERVIEW_PAD, type OverviewPad } from './overviewFit.mjs';

const TOP_PAD = 84; // 避开 Excalidraw 顶部工具栏+提示行
const BOTTOM_PAD = 28;
const SIDE_PAD = 28;
// 动画状态：镜头 idle/running；切步、切点、切图和链接启动取景或平移并闪烁描边。
// 渐入 idle/running；同一会话的实时新增元素只渐入，不移动镜头或闪烁描边。
// 镜头按需报告终点；到达或取消时只通知一次，避免把半程位置存为记忆。
// 用户手势可单独取消镜头和等待中的取景，不打断渐入或描边闪烁。
// 新 renderStep 先 cleanup 旧动画；取消渐入或闪烁时补写终值。reduced-motion 开启时直达且不闪。
// 浮层占位（画布局部像素）：右侧目录、底部卡片和顶部浮层共同限定安全区。
let insetRight = 0, insetBottom = 0, insetTop = 0, insetLeft = 0; // 横屏小屏卡片在左下：按左侧占位算
export function setViewInsets(i: { right?: number; bottom?: number; top?: number; left?: number }) {
  insetRight = Math.max(0, i.right ?? 0); insetBottom = Math.max(0, i.bottom ?? 0); insetTop = Math.max(0, i.top ?? 0); insetLeft = Math.max(0, i.left ?? 0);
}

/** 画布尺寸与主取景实际预留的四边距离，单位均为 CSS px。 */
export function cameraViewport({ width, height }: { width: number; height: number }) {
  return { width, height, left: SIDE_PAD + insetLeft, right: SIDE_PAD + insetRight,
    top: Math.max(TOP_PAD, insetTop), bottom: Math.max(BOTTOM_PAD, insetBottom) };
}

// 2026-11-10：「高亮时调暗其他部分」已删除；其余元素始终保持原透明度。
let baseOpacity = new Map<string, number>();
const sceneThemes = new WeakMap<ExcalidrawImperativeAPI, 'light' | 'dark'>();
const themeListeners = new WeakMap<ExcalidrawImperativeAPI, (theme: 'light' | 'dark') => void>();
const motionQuery = () => typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
export function reducedMotion() { return !!motionQuery()?.matches; }
export function selectionMode(): 'stroke' | 'fill' {
  const override = (globalThis as typeof globalThis & { __dlSel?: unknown }).__dlSel;
  if (override === 'stroke' || override === 'fill') return override;
  const search = typeof window === 'undefined' ? '' : window.location?.search ?? '';
  return new URLSearchParams(search).get('sel') === 'fill' ? 'fill' : 'stroke';
}

function mixColors(from: string, to: string, amount: number) {
  if (!/^#[\da-f]{6}$/i.test(from) || !/^#[\da-f]{6}$/i.test(to)) return from;
  return '#' + [1, 3, 5].map(i => {
    const a = parseInt(from.slice(i, i + 2), 16), b = parseInt(to.slice(i, i + 2), 16);
    return Math.round(a + (b - a) * amount).toString(16).padStart(2, '0');
  }).join('');
}
const withOpacity = (el: ExcalidrawElement, opacity: number): ExcalidrawElement =>
  el.opacity === opacity ? el : { ...el, opacity, version: el.version + 1, versionNonce: (el.versionNonce + 1) >>> 0 };
const opFor = (el: { id: string; opacity?: number; customData?: Record<string, unknown> }) => baseOpacity.get(el.id) ?? 100;
// 渐入负责这些元素的透明度，避免其他重绘提前把它们写回终值。
const appearingElements = new WeakMap<ExcalidrawImperativeAPI, ReadonlySet<string>>();
/** 记下画布主题，供高亮描边按主题取色。 */
export function setSceneTheme(api: ExcalidrawImperativeAPI, theme: 'light' | 'dark') {
  sceneThemes.set(api, theme);
  themeListeners.get(api)?.(theme);
}


// 焦点镜头的可读下限：节点文字 20px 时 0.6 = 12 CSS px；无显式下限时至少 0.3，不再退到 0.1。
const ENTRY_MIN_ZOOM = 0.6;
const FOCUS_MIN_ZOOM = 0.3;

type Camera = Pick<ReturnType<ExcalidrawImperativeAPI['getAppState']>, 'scrollX' | 'scrollY' | 'zoom'>;

/** Fit the full diagram, with its content near the top of the unobscured viewport. */
function publishOverviewPad(pad: OverviewPad) {
  if (typeof window === 'undefined') return;
  window.__dlOverviewPad = pad;
}

function overviewTop(api: ExcalidrawImperativeAPI, minimumZoom = 0.1, centerVertically = false, pad: OverviewPad = OVERVIEW_PAD): Camera | undefined {
  const scene = api.getSceneElements();
  const bounds = elementBounds(scene);
  if (!bounds) return;
  const state = api.getAppState();
  const camera = overviewCamera(bounds, {
    width: state.width, height: state.height,
    insetLeft, insetRight, insetTop, insetBottom,
  }, { minZoom: minimumZoom, centerVertically, pad });
  if (!camera) return;
  publishOverviewPad(pad);
  // Excalidraw: screen = (scene + scroll) * zoom
  return { scrollX: camera.scrollX, scrollY: camera.scrollY, zoom: { value: camera.zoom as typeof state.zoom.value } };
}

// Keep unchanged scene elements referentially stable across selections.
const paintedBase = new WeakMap<ExcalidrawImperativeAPI, readonly ExcalidrawElement[]>();
// 当前高亮的框（不含连线和文字），供呼吸灯叠加层读取（2026-11-13）。
export type HighlightStroke = { strokeColor: string; strokeWidth: number };
type HighlightListener = (ids: readonly string[], styles: Readonly<Record<string, HighlightStroke>>) => void;
const highlightListeners = new WeakMap<ExcalidrawImperativeAPI, HighlightListener>();
const highlightedIds = new WeakMap<ExcalidrawImperativeAPI, readonly string[]>();
const highlightedStyles = new WeakMap<ExcalidrawImperativeAPI, Readonly<Record<string, HighlightStroke>>>();
export function onHighlights(api: ExcalidrawImperativeAPI, listener: HighlightListener | null) {
  if (listener) { highlightListeners.set(api, listener); listener(highlightedIds.get(api) ?? [], highlightedStyles.get(api) ?? {}); }
  else highlightListeners.delete(api);
}
export function currentHighlights(api: ExcalidrawImperativeAPI): readonly string[] { return highlightedIds.get(api) ?? []; }
export function currentHighlightStyles(api: ExcalidrawImperativeAPI): Readonly<Record<string, HighlightStroke>> {
  return highlightedStyles.get(api) ?? {};
}
/** 叠加层用的可见描边：底描边是 transparent 的分组框改用分组色，再按主题做与画布高亮相同的混合。 */
export function resolveBreatheStyle(
  el: { strokeColor?: string; strokeWidth?: number; customData?: Record<string, unknown> },
  theme: 'light' | 'dark',
): HighlightStroke {
  const highlight = (color: string) => mixColors(color, theme === 'dark' ? '#000000' : '#ffffff', 0.2);
  let color = el.strokeColor;
  if (!color || color === 'transparent') {
    const name = typeof el.customData?.dlGroupColor === 'string' ? el.customData.dlGroupColor : 'gray';
    color = colors[name]?.[0] ?? colors.gray[0];
  }
  return { strokeColor: highlight(color), strokeWidth: Math.max(4, (el.strokeWidth ?? 2) + 2) };
}
const activeRender = new WeakMap<ExcalidrawImperativeAPI, () => void>();

/** 只读点击走平移，但长按菜单可能选中元素；清掉选择，避免出现 Excalidraw 选中框。 */
export function watchReadOnlySelection(api: ExcalidrawImperativeAPI) {
  let clearing = false;
  const clear = (state: ReturnType<ExcalidrawImperativeAPI['getAppState']>) => {
    if (clearing || !state.viewModeEnabled || (!Object.values(state.selectedElementIds).some(Boolean)
      && !Object.values(state.selectedGroupIds).some(Boolean) && !state.editingGroupId && !state.selectedLinearElement)) return;
    clearing = true;
    try {
      api.updateScene({ appState: { selectedElementIds: {}, selectedGroupIds: {}, editingGroupId: null, selectedLinearElement: null }, captureUpdate: CaptureUpdateAction.NEVER });
    } finally { clearing = false; }
  };
  const unsubscribe = api.onChange((_elements, state) => clear(state));
  clear(api.getAppState());
  return unsubscribe;
}

export function renderStep(
  api: ExcalidrawImperativeAPI,
  lesson: Lesson,
  step: number,
  options: { animate: boolean; navigation?: object | undefined; changedIds?: string[] | undefined; appearIds?: ReadonlySet<string> | undefined; fitOverview?: boolean | undefined; animateOverview?: boolean | undefined; overviewMinZoom?: number | undefined; overviewCenter?: boolean | undefined; overviewPad?: OverviewPad | undefined; cameraMinZoom?: number | undefined; fitToViewport?: boolean | undefined; pointFrame?: number | undefined; frameInsets?: { right: number; bottom: number; top: number; left: number } | undefined; routeEdgeIds?: string[] | undefined; semanticFrames?: LessonFrame[] | undefined; onPointFrames?: ((frames: PointFrame[]) => void) | undefined; restoreCamera?: Camera | undefined; onCameraTarget?: ((target: Camera) => void) | undefined; onCameraDone?: ((completed: boolean) => void) | undefined; onFlashDone?: ((completed: boolean) => void) | undefined; camera?: boolean | undefined; onFitted?: (() => void) | undefined; focusOverride?: string[] | undefined; focusTitleId?: string | undefined; readableTarget?: boolean | undefined; forceHighlight?: boolean | undefined; panTo?: string[] | undefined; diagramId?: string | undefined; fontStyle?: CanvasFontStyle | undefined },
): () => void {
  activeRender.get(api)?.();
  const trackCamera = options.appearIds === undefined && !!(options.restoreCamera || options.fitOverview || options.camera);
  const cameraSignal = beginCamera(api, options.navigation && { navigation: options.navigation, primary: trackCamera });
  const multi = lessonDiagrams(lesson).length > 1;
  const all = diagramElements(lesson, options.diagramId ?? lessonDiagrams(lesson)[0].id, options.fontStyle);
  if (multi) lesson = diagramLesson(lesson, options.diagramId);
  const fresh = new Set(
    (options.changedIds ??
      [...lesson.nodes, ...lesson.edges]
        .filter(element => element.step === step)
        .map(element => element.id)),
  );
  const byId = new Map(all.map(element => [element.id, element]));
  const elementStep = (element: typeof all[number]): number => {
    if (typeof element.customData?.step === 'number') return element.customData.step;
    if ('containerId' in element && element.containerId) {
      return Number(byId.get(element.containerId)?.customData?.step ?? Infinity);
    }
    return Infinity;
  };

  // 全图模式：单图/多图都始终画出（当前图的）全部元素；切步只改高亮，不裁切可见性。
  const elements = all;
  // 装饰跟随所属元素明暗，不独立成为焦点、改变覆盖率或参与镜头取景。
  const isAuxiliary = (element: typeof all[number]) => !!(element.customData?.dlModuleChip || element.customData?.dlDecor);
  const isFresh = (element: typeof all[number]) =>
    !isAuxiliary(element) && (fresh.has(element.id) ||
    ('containerId' in element && !!element.containerId && fresh.has(element.containerId)));

  const stepMeta = lesson.steps.find(s => s.id === step);
  // 子要点激活时只用它的 focus；否则用整步 focus
  const stateForFrames = api.getAppState();
  const frameInsets = options.frameInsets ?? { right: insetRight, bottom: insetBottom, top: insetTop, left: insetLeft };
  const frames = options.pointFrame !== undefined ? pointFrames(lesson, elements, options.focusOverride ?? stepMeta?.focus ?? [],
    stateForFrames.width - 2 * SIDE_PAD - frameInsets.right - frameInsets.left,
    stateForFrames.height - Math.max(TOP_PAD, frameInsets.top) - Math.max(BOTTOM_PAD, frameInsets.bottom), options.routeEdgeIds, options.semanticFrames) : [];
  options.onPointFrames?.(frames);
  const pointFrame = frames[Math.min(Math.max(0, options.pointFrame ?? 0), frames.length - 1)];
  const override = pointFrame?.focus ?? options.focusOverride;
  const focusIds = new Set(override ?? stepMeta?.focus ?? []);
  const matchesFocus = (element: typeof all[number]) => {
    if (focusIds.size === 0 || isAuxiliary(element)) return false;
    if (focusIds.has(element.id)) return true;
    if ('containerId' in element && element.containerId && focusIds.has(element.containerId)) {
      return true;
    }
    return false;
  };
  // 无 focus 时：本步元素（step===当前）视为焦点；再没有则全部正常不淡。
  const isStepElement = (element: typeof all[number]) => !isAuxiliary(element) && elementStep(element) === step;
  const hasExplicitFocus = focusIds.size > 0 || override !== undefined;
  const hasStepFocus = !hasExplicitFocus && elements.some(isStepElement);
  const isHighlighted = (element: typeof all[number]) => {
    if (hasExplicitFocus) return matchesFocus(element);
    if (hasStepFocus) return isStepElement(element) || isFresh(element);
    return true;
  };
  let shouldHighlight = multi ? elements.some(el => hasExplicitFocus ? matchesFocus(el) : hasStepFocus && isHighlighted(el)) : hasExplicitFocus || hasStepFocus;

  // 焦点核心集：高亮元素及其后代、两端都在集内的连线，用于 80% 覆盖率判断
  baseOpacity = new Map(all.map(el => [el.id, typeof el.opacity === 'number' ? el.opacity : 100]));
  let anchorOwners = new Set<string>();
  if (shouldHighlight) {
    const parentOf = new Map<string, string>();
    for (const g of lesson.groups ?? []) for (const c of g.children ?? []) parentOf.set(c, g.id);
    const childrenOf = new Map<string, string[]>((lesson.groups ?? []).map(g => [g.id, g.children ?? []]));
    const core = new Set<string>();
    for (const el of elements) if (el.type !== 'text' && !isAuxiliary(el) && isHighlighted(el)) core.add(el.id);
    const stack = [...core].filter(id => childrenOf.has(id));
    while (stack.length) { const g = stack.pop()!; for (const c of childrenOf.get(g) ?? []) if (!core.has(c)) { core.add(c); if (childrenOf.has(c)) stack.push(c); } }
    // 两端都在焦点内的连线也是焦点范围；统计图形，不把节点文字算入分母。
    for (const e of lesson.edges) if (core.has(e.from) && core.has(e.to)) core.add(e.id);
    const nonText = elements.filter(el => el.type !== 'text' && !el.isDeleted && !el.customData?.dlFlattened && !isAuxiliary(el));
    const covered = nonText.filter(el => core.has(el.id) || (typeof el.customData?.dlOwner === 'string' && core.has(el.customData.dlOwner))).length;
    if (!core.size || (!options.forceHighlight && nonText.length > 0 && covered * 5 >= nonText.length * 4)) {
      shouldHighlight = false;
    } else {
      // 被点名的边：两端节点也保持全亮，否则线会「通向一片暗处」
      for (const e of lesson.edges) if (core.has(e.id)) { core.add(e.from); core.add(e.to); }
      for (const e of lesson.edges) if (core.has(e.from) && core.has(e.to)) core.add(e.id);
      anchorOwners = new Set(core);
    }
  }

  let appearTimer: number | undefined;
  let overviewFrame: number | undefined;
  let flashTimer: number | undefined;
  let camTimer: number | undefined;
  let cancelled = false;
  let cameraCancelled = false;
  let appearing: Set<string> | undefined;
  let cameraDone = false;
  let flashDone = false;
  const finishFlash = (completed: boolean) => {
    if (flashDone) return;
    flashDone = true;
    options.onFlashDone?.(completed);
  };
  const finishCamera = (completed: boolean) => {
    if (!trackCamera || cameraDone) return;
    cameraDone = true;
    try { options.onCameraDone?.(completed); }
    finally { finishCameraPlan(api, cameraSignal, completed); }
  };
  const cancelCurrentCamera = () => {
    if (cameraCancelled) return;
    cameraCancelled = true;
    if (overviewFrame !== undefined) cancelAnimationFrame(overviewFrame);
    if (camTimer !== undefined) cancelAnimationFrame(camTimer);
    overviewFrame = undefined; camTimer = undefined;
    finishCamera(false);
  };
  cameraSignal.addEventListener('abort', cancelCurrentCamera, { once: true });
  if (cameraSignal.aborted) cancelCurrentCamera();

  type Accent = {
    base: ExcalidrawElement;
    strokeColor: string;
    strokeSource?: string;
    strokeWidth: number;
    backgroundColor: string;
    stroke: boolean;
    flashes: boolean;
  };
  const mode = selectionMode();
  let accentTheme = sceneThemes.get(api) ?? (api.getAppState().theme === 'dark' ? 'dark' : 'light');
  // 画布夜间整体反相；向黑混合后，屏幕上才是更亮的同色描边。
  const highlightStroke = (color: string) => mixColors(color, accentTheme === 'dark' ? '#000000' : '#ffffff', 0.2);
  const flattenedChildren = new Set<string>();
  if (shouldHighlight) {
    for (const group of lesson.groups ?? []) {
      const el = byId.get(group.id);
      if (el?.customData?.dlFlattened && isHighlighted(el)) flattenedChildren.add(group.children[0]);
    }
  }
  const accents = new Map<string, Accent>();
  if (shouldHighlight) {
    for (const el of elements) {
      if (el.type === 'text' || isAuxiliary(el) || (!isHighlighted(el) && !flattenedChildren.has(el.id))) continue;
      if (el.customData?.dlFlattened) continue;
      const group = !!el.customData?.dlGroup;
      const interior = group && !!el.customData?.dlInterior;
      const edge = el.type === 'arrow' || el.type === 'line';
      // 沿线高亮只在子要点显式点名连线时出现；保留连线原有的语义线型。
      if (edge && !(override !== undefined && focusIds.has(el.id))) continue;
      if (interior && options.forceHighlight && mode === 'stroke') {
        const color = typeof el.customData?.dlGroupColor === 'string' ? el.customData.dlGroupColor : 'gray';
        const strokeSource = colors[color]?.[0] ?? colors.gray[0];
        accents.set(el.id, { base: el, strokeSource, strokeColor: highlightStroke(strokeSource),
          strokeWidth: 4, backgroundColor: el.backgroundColor, stroke: true, flashes: true });
      } else if (interior) {
        const color = typeof el.customData?.dlGroupColor === 'string' ? el.customData.dlGroupColor : undefined;
        accents.set(el.id, { base: el, strokeColor: el.strokeColor, strokeWidth: el.strokeWidth,
          backgroundColor: deepenGroupTint(el.backgroundColor, color), stroke: false, flashes: false });
      } else if (!group && !edge && mode === 'fill') {
        accents.set(el.id, { base: el, strokeColor: el.strokeColor, strokeWidth: el.strokeWidth,
          backgroundColor: mixColors(el.backgroundColor, el.strokeColor, 0.34), stroke: false, flashes: false });
      } else {
        accents.set(el.id, { base: el, strokeColor: highlightStroke(el.strokeColor),
          strokeWidth: Math.max(4, el.strokeWidth + 2), backgroundColor: el.backgroundColor, stroke: true, flashes: mode === 'stroke' });
      }
    }
  }

  const visualAt = (accent: Accent, amount: number) => ({
    strokeColor: accent.flashes
      ? accent.base.strokeColor === 'transparent' ? (amount < 0.5 ? 'transparent' : accent.strokeColor)
        : mixColors(accent.base.strokeColor, accent.strokeColor, amount)
      : accent.strokeColor,
    strokeWidth: accent.flashes ? Math.round(accent.base.strokeWidth + (accent.strokeWidth - accent.base.strokeWidth) * amount) : accent.strokeWidth,
    backgroundColor: accent.backgroundColor,
  });
  // 会呼吸的框：画布保留原描边，高亮描边交给叠加层做亮暗循环。回归测试查 currentHighlightStyles，不查场景 strokeWidth。
  const sceneStroke = (accent: Accent, visual: ReturnType<typeof visualAt>) =>
    accent.base.type === 'arrow' || accent.base.type === 'line'
      ? visual
      : { ...visual, strokeColor: accent.base.strokeColor, strokeWidth: accent.base.strokeWidth };
  const canvasVisual = (accent: Accent, amount: number) => sceneStroke(accent, visualAt(accent, amount));

  const paint = () => {
    const previous = paintedBase.get(api) === elements
      ? new Map(api.getSceneElements().map(el => [el.id, el])) : null;
    const content = elements.map(base => {
      let current = previous?.get(base.id) ?? base;
      const accent = accents.get(base.id);
      const visual = accent ? canvasVisual(accent, 1) : base;
      // 卡片避让仍从 dlHighlight 查焦点；标记绑定文字，确保原图形仍可被命中。
      const anchor = base.type === 'text' && !!base.containerId && anchorOwners.has(base.containerId);
      const marked = !!current.customData?.dlHighlight;
      if (current.strokeColor !== visual.strokeColor || current.strokeWidth !== visual.strokeWidth
        || current.backgroundColor !== visual.backgroundColor || marked !== anchor) {
        const nextCustomData = marked === anchor ? current.customData : anchor ? { ...base.customData, dlHighlight: true } : base.customData;
        const { customData: _prevCustomData, ...rest } = current;
        current = { ...rest, strokeColor: visual.strokeColor, strokeWidth: visual.strokeWidth,
          backgroundColor: visual.backgroundColor,
          ...(nextCustomData !== undefined ? { customData: nextCustomData } : {}),
          version: current.version + 1, versionNonce: (current.versionNonce + 1) >>> 0 } as typeof current;
      }
      return withOpacity(current, opFor(base));
    });
    paintedBase.set(api, elements);
    api.updateScene({ elements: content, captureUpdate: CaptureUpdateAction.NEVER });
    return accents.size > 0;
  };

  // 闪烁帧只替换需要改变描边的元素，不动底色、透明度和其余元素。
  let highlightAmount = 1;
  const setHighlightAmount = (amount: number) => {
    highlightAmount = amount;
    const scene = api.getSceneElements();
    let next: ExcalidrawElement[] | undefined;
    for (let i = 0; i < scene.length; i++) {
      const el = scene[i], accent = accents.get(el.id);
      if (!accent?.stroke) continue;
      const visual = canvasVisual(accent, amount);
      if (el.strokeWidth === visual.strokeWidth && el.strokeColor === visual.strokeColor) continue;
      next ||= scene.slice();
      next[i] = { ...el, strokeColor: visual.strokeColor, strokeWidth: visual.strokeWidth,
        version: el.version + 1, versionNonce: (el.versionNonce + 1) >>> 0 };
    }
    if (next) api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
  };
  const publishBreathing = () => {
    const breathingAccents = [...accents.values()].filter(accent => accent.base.type !== 'arrow' && accent.base.type !== 'line');
    const breathing = breathingAccents.map(accent => accent.base.id);
    const styles = Object.fromEntries(breathingAccents.map(accent => [accent.base.id, accent.stroke
      ? { strokeColor: accent.strokeColor, strokeWidth: accent.strokeWidth }
      : resolveBreatheStyle(accent.base, accentTheme)]));
    highlightedIds.set(api, breathing);
    highlightedStyles.set(api, styles);
    highlightListeners.get(api)?.(breathing, styles);
  };
  const setAccentTheme = (theme: 'light' | 'dark') => {
    if (theme === accentTheme) return;
    accentTheme = theme;
    for (const accent of accents.values()) if (accent.stroke) accent.strokeColor = highlightStroke(accent.strokeSource ?? accent.base.strokeColor);
    setHighlightAmount(highlightAmount);
    publishBreathing();
  };

  const updateAppearance = (progress: number) => {
    if (!appearing) return;
    const scene = api.getSceneElements();
    let next: ExcalidrawElement[] | undefined;
    for (let i = 0; i < scene.length; i++) {
      const el = scene[i];
      if (!appearing.has(el.id)) continue;
      const opacity = Math.round(opFor(el) * progress);
      if (el.opacity === opacity) continue;
      next ||= scene.slice();
      next[i] = withOpacity(el, opacity);
    }
    if (next) api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
  };

  const finishAppearance = () => {
    if (!appearing) return;
    if (appearingElements.get(api) === appearing) {
      appearingElements.delete(api);
      updateAppearance(1);
    }
    appearing = undefined;
  };

  const startAppearance = () => {
    const ids = options.appearIds;
    const motion = motionQuery();
    if (!ids?.size || motion?.matches) return;
    const selected = elements.filter(el => ids.has(el.id)
      || ('containerId' in el && !!el.containerId && ids.has(el.containerId))
      || (typeof el.customData?.dlOwner === 'string' && ids.has(el.customData.dlOwner)));
    if (!selected.length) return;
    appearing = new Set(selected.map(el => el.id));
    appearingElements.set(api, appearing);
    updateAppearance(0);
    const start = performance.now();
    let lastPaint = start;
    const tick = (now: number) => {
      appearTimer = undefined;
      if (cancelled) return;
      if (motion?.matches) { finishAppearance(); return; }
      // 包括末帧在内，渐入写场景的间隔至少 32ms。
      if (now - lastPaint < 32) { appearTimer = requestAnimationFrame(tick); return; }
      lastPaint = now;
      const t = Math.max(0, Math.min(1, (now - start) / 400));
      if (t >= 1) { finishAppearance(); return; }
      updateAppearance(1 - Math.pow(1 - t, 3));
      appearTimer = requestAnimationFrame(tick);
    };
    appearTimer = requestAnimationFrame(tick);
  };

  // 选中直接常亮强调色，不闪烁（2026-11-04）；保留回调让模块跳转照常结束等待。
  const flashSelection = () => { setHighlightAmount(1); finishFlash(true); };

  // 镜头：自算包围盒 + 平滑插值，避免 scrollToContent 在只读禅模式/连续切换时打架
  const focused = elements.filter(matchesFocus);
  const stepEls = elements.filter(isStepElement);
  const groupTitle = options.focusTitleId ? elements.find(element => element.type === 'text'
    && element.customData?.dlOwner === options.focusTitleId && element.id.startsWith(`${options.focusTitleId}_title`)) : undefined;
  // 焦点不在这张图上时不再拿整张图取景（那会缩到 10%），改走可读的入口总览（批次 1）。
  const cameraTarget: readonly ExcalidrawElement[] = groupTitle ? [groupTitle] :
    focused.length > 0 ? focused : stepEls;

  const reportCameraTarget = (target: Camera) => {
    options.onCameraTarget?.({ scrollX: target.scrollX, scrollY: target.scrollY, zoom: { value: target.zoom.value } });
    return !cancelled && !cameraCancelled;
  };

  // 插值安全区中心对应的世界坐标和对数 zoom，再反算 scroll；无缩放变化时只插值 scroll。
  const animateToCamera = (target: Camera) => {
    if (cancelled || cameraCancelled) return;
    const state = api.getAppState();
    const W = state.width, H = state.height;
    const top = Math.max(TOP_PAD, insetTop), bottom = Math.max(BOTTOM_PAD, insetBottom);
    const usableW = W - 2 * SIDE_PAD - insetRight - insetLeft, usableH = H - top - bottom;
    const sx = SIDE_PAD + insetLeft + usableW / 2, sy = top + usableH / 2; // 安全区中心（画布局部坐标）
    const z0 = Number(state.zoom.value) || 1, z1 = Number(target.zoom.value) || 1;
    const scrollX0 = state.scrollX, scrollY0 = state.scrollY;
    const wx0 = sx / z0 - scrollX0, wy0 = sy / z0 - scrollY0;
    const wx1 = sx / z1 - target.scrollX, wy1 = sy / z1 - target.scrollY;
    const sameZoom = Math.abs(z1 / z0 - 1) < 0.005;
    // 普通取景的小缩放差只平移；显式恢复必须报告并最终写回完整保存镜头。
    if (!reportCameraTarget({ scrollX: target.scrollX, scrollY: target.scrollY, zoom: { value: sameZoom && !options.restoreCamera ? state.zoom.value : target.zoom.value } })) return;
    const alreadyAtTarget = sameZoom && Math.abs(target.scrollX - scrollX0) < 0.5 && Math.abs(target.scrollY - scrollY0) < 0.5;
    const motion = motionQuery();
    const DUR = motion?.matches ? 0 : 380;
    const start = performance.now();
    const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
    const step = (now: number) => {
      camTimer = undefined;
      if (cancelled || cameraCancelled) return;
      const t = DUR === 0 || motion?.matches ? 1 : Math.max(0, Math.min(1, (now - start) / DUR));
      const u = 1 - Math.pow(1 - t, 3);
      if (t === 1 && (!sameZoom || options.restoreCamera)) {
        api.updateScene({ appState: target, captureUpdate: CaptureUpdateAction.NEVER });
      } else if (sameZoom) {
        // 只平移的插值按起始 zoom 算 scroll；途中 zoom 被别处改了（用户缩放、外部取景）就让位，不把旧 scroll 写回去。
        // 若原本已在目标位（零位移重访），让位同时视为原取景已到位，避免误取消后续卡片避让。
        if (Math.abs((Number(api.getAppState().zoom.value) || 1) / z0 - 1) > 0.005) {
          if (alreadyAtTarget) finishCamera(true); else cancelCurrentCamera();
          return;
        }
        api.updateScene({ appState: { scrollX: t === 1 ? target.scrollX : lerp(scrollX0, target.scrollX, u), scrollY: t === 1 ? target.scrollY : lerp(scrollY0, target.scrollY, u) }, captureUpdate: CaptureUpdateAction.NEVER });
      } else {
        const zoom = Math.exp(lerp(Math.log(z0), Math.log(z1), u));
        const wx = lerp(wx0, wx1, u), wy = lerp(wy0, wy1, u);
        api.updateScene({
          appState: { scrollX: sx / zoom - wx, scrollY: sy / zoom - wy, zoom: { value: zoom as typeof state.zoom.value } },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
      if (t < 1 && !cancelled && !cameraCancelled) camTimer = requestAnimationFrame(step);
      else if (t >= 1) finishCamera(true);
    };
    if (DUR === 0) step(performance.now());
    else camTimer = requestAnimationFrame(step);
  };

  const animateFrame = ({ bounds, zoom }: PointFrame, minimum = 0) => {
    const state = api.getAppState();
    zoom = Math.max(minimum, zoom);
    const top = Math.max(TOP_PAD, insetTop), bottom = Math.max(BOTTOM_PAD, insetBottom);
    const sx = insetLeft + (state.width - insetRight - insetLeft) / 2;
    const sy = top + (state.height - top - bottom) / 2;
    animateToCamera({ scrollX: sx / zoom - (bounds.minX + bounds.maxX) / 2,
      scrollY: sy / zoom - (bounds.minY + bounds.maxY) / 2,
      zoom: { value: zoom as typeof state.zoom.value } });
  };

  // 整步装不下时从可读交接开始；大范围的几何中心可能没有任何本步节点。
  const animateCamera = (targets: readonly ExcalidrawElement[]) => {
    if (cancelled || cameraCancelled) return;
    const bounds = elementBounds(targets);
    if (!bounds) { finishCamera(false); return; }
    const state = api.getAppState();
    const W = state.width, H = state.height;
    if (!W || !H) { finishCamera(false); return; }
    const top = Math.max(TOP_PAD, insetTop), bottom = Math.max(BOTTOM_PAD, insetBottom);
    const usableW = W - 2 * SIDE_PAD - insetRight - insetLeft, usableH = H - top - bottom;
    if (usableW <= 0 || usableH <= 0) { finishCamera(false); return; }
    const M = 16;
    const bw = Math.max(1, bounds.maxX - bounds.minX + 2 * M);
    const bh = Math.max(1, bounds.maxY - bounds.minY + 2 * M);
    const fit = Math.min(usableW / bw, usableH / bh) * 0.8;
    if (options.cameraMinZoom && fit < options.cameraMinZoom) {
      // Overview entry prioritizes explicitly named subjects before expanded
      // ownership groups. Group child order is not a teaching sequence.
      const direct = [...focusIds].filter(id => lesson.nodes.some(node => node.id === id && node.kind !== 'note'));
      const entrance = [...new Set([...direct, ...focusIds])];
      const first = pointFrames(lesson, elements, entrance, usableW, usableH)[0];
      if (first) { animateFrame(first, options.cameraMinZoom); return; }
    }
    const label = options.readableTarget ? targets.find(target => target.type === 'text' && !target.customData?.dlCodeName) : undefined;
    // 对象入口优先保证字号；超宽标题仍以可用宽度为限，完整名称留在对象列表中。
    const readable = label?.type === 'text' ? Math.min(12 / label.fontSize,
      (W - insetLeft - insetRight - 16) / Math.max(1, bounds.maxX - bounds.minX)) : 0;
    const preferredZoom = Math.max(options.cameraMinZoom ?? (options.fitToViewport ? ENTRY_MIN_ZOOM : FOCUS_MIN_ZOOM), Math.min(Math.max(0.9, readable), Math.max(fit, readable)));
    // compact 先释放留白和可读下限，确保取景主体完整留在卡片外；其他设备沿用原缩放规则。
    // 对象入口（readable > 0）仍以标题 12px 为下限，不能为了装下整组把标题缩小。
    const z1 = options.fitToViewport ? Math.min(preferredZoom, Math.max(readable, 0.01, Math.min(usableW / bw, usableH / bh))) : preferredZoom;
    const z0 = Number(state.zoom.value) || 1;
    const finalZoom = Math.abs(z1 / z0 - 1) < 0.005 ? z0 : z1;
    const sx = SIDE_PAD + insetLeft + usableW / 2, sy = top + usableH / 2;
    const wx1 = (bounds.minX + bounds.maxX) / 2, wy1 = (bounds.minY + bounds.maxY) / 2;
    animateToCamera({ scrollX: sx / finalZoom - wx1, scrollY: sy / finalZoom - wy1, zoom: { value: z1 as typeof state.zoom.value } });
  };

  const panIntoView = (targets: readonly ExcalidrawElement[]) => {
    if (cancelled || cameraCancelled) return;
    const b = elementBounds(targets);
    if (!b) { finishCamera(false); return; }
    const st = api.getAppState();
    const z = Number(st.zoom.value) || 1;
    const W = st.width, H = st.height;
    const top = Math.max(TOP_PAD, insetTop), bottom = Math.max(BOTTOM_PAD, insetBottom);
    // 目标比安全区大时需缩放，单纯平移无法避开底部卡片。
    if ((insetBottom || insetLeft) && ((b.maxY - b.minY) * z > H - top - bottom || (b.maxX - b.minX) * z > W - 2 * SIDE_PAD - insetRight - insetLeft)) { animateCamera(targets); return; }
    // 屏幕坐标 = (scene + scroll) × zoom
    const l = (b.minX + st.scrollX) * z, r = (b.maxX + st.scrollX) * z;
    const t = (b.minY + st.scrollY) * z, btm = (b.maxY + st.scrollY) * z;
    let dx = 0, dy = 0;
    const L0 = SIDE_PAD + insetLeft;
    if (l < L0) dx = L0 - l; else if (r > W - SIDE_PAD - insetRight) dx = Math.max(L0 - l, W - SIDE_PAD - insetRight - r);
    if (t < top) dy = top - t; else if (btm > H - bottom) dy = H - bottom - btm;
    const x0 = st.scrollX, y0 = st.scrollY, x1 = x0 + dx / z, y1 = y0 + dy / z;
    if (!reportCameraTarget({ scrollX: x1, scrollY: y1, zoom: { value: st.zoom.value } })) return;
    if (!dx && !dy) { finishCamera(true); return; }
    const motion = motionQuery();
    if (motion?.matches) {
      api.updateScene({ appState: { scrollX: x1, scrollY: y1 }, captureUpdate: CaptureUpdateAction.NEVER });
      finishCamera(true);
      return;
    }
    const start = performance.now();
    const tick = (now: number) => {
      camTimer = undefined;
      if (cancelled || cameraCancelled) return;
      if (Math.abs((Number(api.getAppState().zoom.value) || 1) / z - 1) > 0.005) { cancelCurrentCamera(); return; }
      const u = motion?.matches ? 1 : Math.max(0, Math.min(1, (now - start) / 300)), e = 1 - Math.pow(1 - u, 3);
      api.updateScene({ appState: { scrollX: x0 + (x1 - x0) * e, scrollY: y0 + (y1 - y0) * e }, captureUpdate: CaptureUpdateAction.NEVER });
      if (u < 1 && !cancelled && !cameraCancelled) camTimer = requestAnimationFrame(tick);
      else if (u >= 1) finishCamera(true);
    };
    camTimer = requestAnimationFrame(tick);
  };

  const scheduleOverview = () => {
    // 两帧：确保场景已提交、视口尺寸已就绪再测量
    overviewFrame = requestAnimationFrame(() => {
      overviewFrame = undefined;
      if (cancelled || cameraCancelled) return;
      overviewFrame = requestAnimationFrame(() => {
        overviewFrame = undefined;
        if (cancelled || cameraCancelled) return;
        if (options.restoreCamera) {
          animateToCamera(options.restoreCamera);
          return;
        }
        if (options.fitOverview) {
          const target = overviewTop(api, options.overviewMinZoom, options.overviewCenter, options.overviewPad);
          if (!target) {
            // 视口还没有尺寸（例如 iframe 初始宽高为 0、懒加载或藏在未展开的容器里）：
            // 不算已取景，等尺寸到位后的重绘再取景，否则会一直停在 Excalidraw 默认镜头。
            finishCamera(false);
            return;
          }
          if (options.animateOverview) animateToCamera(target);
          else {
            if (!reportCameraTarget(target)) return;
            api.updateScene({ appState: target, captureUpdate: CaptureUpdateAction.NEVER });
            finishCamera(true);
          }
          if (!cancelled && !cameraCancelled) options.onFitted?.();
          return;
        }
        if (!options.camera) return;
        // 画布点击联动：不缩放、不飞走；只有被点元素出了安全区才平移把它拉回来
        if (options.panTo) { panIntoView(elements.filter(el => options.panTo!.includes(el.id))); return; }
        if (cameraTarget.length === 0) {
          // 本图没有当前讲解的焦点：从图的入口取景，保持可读，不缩到全图。
          const entry = overviewTop(api, ENTRY_MIN_ZOOM);
          if (entry) animateToCamera(entry); else finishCamera(false);
          return;
        }
        if (pointFrame) {
          animateFrame(pointFrame);
        } else animateCamera(cameraTarget);
      });
    });
  };

  themeListeners.set(api, setAccentTheme);
  const hasHighlights = paint();
  publishBreathing();
  startAppearance();
  // appearIds 标记原地更新，即使调用方误传取景或闪烁选项也不抢镜头。
  if (trackCamera) scheduleOverview();
  // 首屏总览不闪；手动切图的动画总览可闪。
  if (options.appearIds === undefined && options.animate && (!options.fitOverview || options.animateOverview) && hasHighlights) flashSelection();
  else finishFlash(true);

  const cleanup = () => {
    if (cancelled) return;
    cancelled = true;
    finishCameraPlan(api, cameraSignal, false);
    cameraSignal.removeEventListener('abort', cancelCurrentCamera);
    cancelCurrentCamera();
    if (appearTimer !== undefined) cancelAnimationFrame(appearTimer);
    if (flashTimer !== undefined) { cancelAnimationFrame(flashTimer); flashTimer = undefined; setHighlightAmount(1); }
    finishFlash(false);
    finishAppearance();
    if (themeListeners.get(api) === setAccentTheme) themeListeners.delete(api);
    if (activeRender.get(api) === cleanup) activeRender.delete(api);
  };
  activeRender.set(api, cleanup);
  return cleanup;
}
