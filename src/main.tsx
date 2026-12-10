import { GlossaryPopover } from "./components/GlossaryPopover";
import { HtmlExplanation } from "./components/HtmlExplanation";
import { SearchPalette } from "./components/SearchPalette";
import { localizedHtml } from "./lib/htmlExplanation.mjs";
import { I18nProvider, useT } from "./lib/i18n.tsx";
import { t as translate, type Locale, type MessageKey } from "./lib/i18n.mjs";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkLinkedStrong } from "./lib/remarkLinkedStrong.mjs";
import { isExternalHref, parseViewHref, remarkViewLinks, viewPlan, type ViewPlan } from "./lib/viewLinks";
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import "./style.css";
import { startCourseStreamViewer } from "./lib/course-stream-viewer.mjs";
import { pageContentForHost } from "./lib/hostContent.mjs";
import { viewParams, resolveStart } from "./lib/embedParams.mjs";
import { buildPositionUrl, syncDeepLinkUrl } from "./lib/urlSync.mjs";
import type { SearchItem } from "./lib/lessonSearch.mjs";
import turingSelfSession from "./static/turing-self.json";
import type { CourseConnectionStatus } from "./lib/course-stream-connection.mjs";
import type { CourseScope, CourseSession } from "./lib/course-cache-schema.mjs";
import { startCloudPolling } from "./lib/cloud-poll.mjs";
import { startLocalEvents, type LocalRefreshResult } from "./lib/local-events.mjs";
import { TeachingActions, type TeachingActionsHandle, type TeachingFrame } from "./lib/TeachingActions";
import { cameraForHistory, liveAppearIds, livePosition } from "./lib/live-session.mjs";
import { readDiagramPositions, writeDiagramPositions, recordDiagramPosition, diagramEntryPosition, type DiagramPosition } from "./lib/diagram-positions.mjs";
import { createModuleJump, waitForModuleJumps, type ModuleJump } from "./lib/moduleJump";
import { validateLesson } from "./lib/validate";
import { isOverviewPoint, displayTitle, plainTitle, lessonDiagrams, elementDiagrams, stepDiagram, diagramLesson, pointContent, readerPointContent } from "./lib/lesson.mjs";
import { renderStep, cancelCamera, setViewInsets, cameraViewport, setSceneTheme, watchReadOnlySelection, onHighlights, resolveBreatheStyle } from "./lib/player";
import { EMBED_OVERVIEW_PAD } from "./lib/overviewFit.mjs";
import { createBreatheLayer, resolveBreathePick, type BreatheLayer } from "./lib/breathe";
import { POINT_LABEL_PX, type PointFrame } from "./lib/pointFraming";
import { POPUP_VIEW_PAD, projectPopupFocus, projectPopupObstacles, placePopup, popupIntersects, fitPopupSize, aimPopupTail, type PopupSide } from "./lib/popupPosition";
import { DiagramTabs } from "./lib/DiagramTabs";
import { deckPanOut, deckPanCamera, deckPanAllowed, deckFitBoxes, deckMoveCamera } from "./lib/deckPan";
import { createDeckWheelState, decideDeckWheel } from "./lib/deckWheel";
import { stepEntry, stepItemNeighbors, stepItems } from "./lib/learningNav.mjs";
import { nodeStops, initialStop, stopNeighbors, stepHasEdge, hopKeepsStep } from "./lib/nodeFilter.mjs";
import { readerEmphasis, remarkReaderMetadata } from "./lib/readerEmphasis";
import { NoteLayer } from "./lib/NoteLayer";
import { SequenceLayer } from "./lib/SequenceLayer";
import { noteSequence } from "./lib/noteSequence";
import { readerText } from "./lib/readerText";
import { createEdgeFlowLayer, flowEdgeIds, type EdgeFlowLayer } from "./lib/edgeFlow";
import { createMotionLayer, edgePath, motionStyleForEdge, pathLength, type MotionTrack } from "./lib/flowMotion";
import { edgeStroke, hasDiagramScene, prepareDiagramScene, prepareDiagramScenes } from "./lib/toSkeleton";
import { cancelOtherSceneFontWaits, onSceneFontsLoaded } from "./lib/sceneFonts";
import { readCanvasFont, writeCanvasFont, type CanvasFontStyle } from "./lib/canvasFont.mjs";
import { edgeSourceStroke, edgeStyle, semanticLinesEnabled, watchRawLines } from "./lib/lineStyle";
import { hasStoredLayout, hydrateLayouts, preloadLayoutEngine } from "./lib/groupLayout";
// 首屏提速：无本地布局缓存时与课程数据并行预热排版引擎；回访缓存命中时跳过预热，冷命中再按需加载。
if (typeof window !== "undefined" && !hasStoredLayout()) void preloadLayoutEngine().catch(() => {});
import { canvasLesson } from "./lib/noteRole";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { Lesson, LessonStep } from "./lib/types";
import { buildRefIndex, findRefs, hitTest, hitModuleChip, isCanvasTap, dispatchCanvasClick, toScenePoint, parsePathPoints, nearestFlowHit, distToPolyline, type ModuleChipHit, type NarrationRef } from "./lib/canvasPick";

const STREAM_MODE = import.meta.env.VITE_TURING_MODE === "stream";
const CLOUD_MODE = import.meta.env.VITE_TURING_MODE === "cloud";
// 缩放清晰：Excalidraw 默认把每个元素缓存成离屏位图，双指/滚轮缩放时先拉伸旧位图（糊），停手后再整批重建（4x 降速下
// 每次 0.3–0.9s）。我们的图只有一两百个矢量元素，直接按当前 zoom 画矢量反而更快（缩放一帧约 0.1s，平移也不慢），
// 所以全部走 Excalidraw 导出用的直绘分支（见 scripts/patch-excalidraw-idle.mjs），缩放全程清晰。
// window.__dlDirectDraw = () => false 可临时切回原行为做对比。
const DIRECT_TYPES = new Set(["rectangle", "diamond", "ellipse", "arrow", "line", "text"]);
globalThis.__dlDirectDraw = el => DIRECT_TYPES.has(el.type);

// 讲解：id=画布点中的元素（null=由目录或方向键打开）
type Camera = Pick<ReturnType<ExcalidrawImperativeAPI["getAppState"]>, "scrollX" | "scrollY" | "zoom">;
type LinkFocus = { ids: string[]; at: string; n: number; forceHighlight?: boolean; jumpId?: number; titleId?: string; objectFocus?: boolean };
type Nav = { diagram: string; step: number; point: string | null; camera: Camera | null; link: LinkFocus | null; frame: number; scrollTop?: number; overview?: boolean; view?: string };
type Pop = { id: string | null; refs: NarrationRef[]; sel: number };
/** 点框后底部横条的筛选态（方案 B，11-11 09:35）：只在这个框出现过的几步之间切换。 */
type NodeFilter = { id: string; label: string; stops: NarrationRef[] };
type OpenTerm = { id: string; anchor: HTMLElement };
type PendingModuleJump = { id: number; at: string; gate: ModuleJump };
// 与 style.css 共用边界；触屏只调整点按尺寸。
const COMPACT_QUERY = "(width < 700px), (height < 520px)";
const hasViewportSize = () => window.innerWidth > 0 && window.innerHeight > 0;
const hideChrome = viewParams.embed && !viewParams.chrome;
const NARROW_QUERY = "(width < 700px)";
// 「调暗其他部分」已删除（2026-11-10）：顺手清掉旧的偏好键。
try { window.localStorage.removeItem("draw-learn-dim-others"); } catch { /* storage may be unavailable */ }
const shortLabel = (s?: string) => (s || "").replace(/\s+/g, " ").trim().slice(0, 28);
/** 箭头按来源模块上色后，演示样式仍按连线原本的语义色判断。 */
const semanticStroke = (el: { strokeColor: string; customData?: Record<string, unknown> | null }) =>
  typeof el.customData?.dlSemanticStroke === "string" ? el.customData.dlSemanticStroke : el.strokeColor;
// 画布描边一律实线，演示动画按数据的语义线型（跨进程 = 红色非实线）选样式。
const semanticStrokeStyle = (el: { strokeStyle: string; customData?: Record<string, unknown> | null }) =>
  typeof el.customData?.dlSemanticStyle === "string" ? el.customData.dlSemanticStyle : el.strokeStyle;
function LineSwatch({ style, color, strokeColor }: { style?: string | undefined; color?: string | undefined; strokeColor?: string | undefined }) {
  const dash = style === "dashed" ? "6 4" : style === "dotted" ? "1.5 3.5" : undefined;
  const stroke = strokeColor ?? edgeStroke(color);
  return (
    <svg className="dl-swatch" width="30" height="10" viewBox="0 0 30 10" aria-hidden>
      <line x1="1" y1="5" x2="23" y2="5" stroke={stroke} strokeWidth="2" strokeDasharray={dash} strokeLinecap="round" />
      <path d="M22 1.5 L28 5 L22 8.5" fill="none" stroke={stroke} strokeWidth="1.6" />
    </svg>
  );
}

/** 界面文字统一叫「模块图」：旧数据里 overview 子点标题「总图位置」只在中文界面展示时替换；英文界面原样显示作者标题。 */
const ovTitle = (title: string | undefined, locale: Locale) => locale === "zh" ? (title || "").replace(/总图/g, "模块图") : (title || ""); // content-zh
const normalPoints = <P extends { role?: string; title?: string }>(pts: P[] | undefined) => (pts ?? []).filter((p) => !isOverviewPoint(p));
// 保留课程内链接，其余走 react-markdown 默认的安全协议过滤。
const urlTransform = (url: string) => (/^(?:node|term|view):/i.test(url) ? url : defaultUrlTransform(url));
/** 站外链接后的标准外链图标（方框加右上箭头），颜色跟随链接。 */
const ExternalIcon = () => <svg className="dl-ext-icon" width="0.85em" height="0.85em" viewBox="0 0 16 16" aria-hidden focusable="false">
  <path d="M7 3H3.5A1.5 1.5 0 0 0 2 4.5v8A1.5 1.5 0 0 0 3.5 14h8a1.5 1.5 0 0 0 1.5-1.5V9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  <path d="M9.5 2H14v4.5M14 2 7.5 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
</svg>;
const parseNodeHref = (href?: string) => (href && /^node:/i.test(href) ? href.slice(5).split(",").map((x) => { try { return decodeURIComponent(x.trim()); } catch { return x.trim(); } }).filter(Boolean) : null);
const parseTermHref = (href?: string) => {
  if (!href || !/^term:/i.test(href)) return null;
  const raw = href.slice(5);
  try { return decodeURIComponent(raw); } catch { return raw; }
};

const markdownPlugins = [remarkGfm, remarkLinkedStrong, remarkReaderMetadata];
const markdownCache = new WeakMap<Components, Map<string, React.ReactElement>>();
const MarkdownBody = React.memo(function MarkdownBody({ text, components, views }: { text: string; components: Components; views?: ViewPlan | undefined }) {
  let cache = markdownCache.get(components);
  if (!cache) { cache = new Map(); markdownCache.set(components, cache); }
  const key = views?.frameIds.length ? `${text}\u0000${JSON.stringify(views)}` : text;
  let result = cache.get(key);
  if (!result) {
    // ReactMarkdown's synchronous renderer returns the parsed React tree; retain
    // it by content so revisiting a step does not parse all its links again.
    const remarkPlugins = views?.frameIds.length ? [...markdownPlugins, remarkViewLinks(views)] : markdownPlugins;
    result = ReactMarkdown({ children: text, remarkPlugins, urlTransform, components });
    cache.set(key, result);
    if (cache.size > 128) cache.delete(cache.keys().next().value!);
  }
  return result;
});

/** 正文和分析在界面上是同一段读物：分析（可能没有）作为普通段落接在正文后面，不加标签、不单独成块（11-11 09:28）。 */

// 讲解弹框图标：统一 1.6px 描边，跟右上角设置图标同一套线条粗细。
// 讲解卡片为避开当前元素可压矮到的最低高度（标题 + 约 4 行正文 + 底栏）。
const POPUP_MIN_FIT = 220;
const POPUP_SIZE_KEY = "turing-pr-card-size";
const POPUP_SIZE_MIN = { width: 280, height: 180 };
// 卡片最宽占视口 60%：横屏右侧避让 = 卡宽 + 40，再宽镜头就没有可用区域、切步不动。
// 手机断点与缩放控件相同（宽 < 700 或高 < 520）时改为接近满宽，两侧各留约 12px；镜头避让仍按 60% 计。
const POPUP_MAX_VIEW_FRACTION = 0.6;
const POPUP_MAX_WIDTH = 760;
const POPUP_MAX_HEIGHT = 540;
const POPUP_MAX_HEIGHT_FRACTION = 0.65;
const POPUP_NARROW_GUTTER = 24;
const popupSizeLimits = (viewWidth: number, viewHeight = Infinity, userResized = false) => {
  const narrow = viewWidth < 700 || viewHeight < 520;
  const rawWidth = narrow
    ? Math.max(0, viewWidth - POPUP_NARROW_GUTTER)
    : Math.round(viewWidth * POPUP_MAX_VIEW_FRACTION);
  const maxWidth = userResized || !narrow ? Math.min(POPUP_MAX_WIDTH, rawWidth) : rawWidth;
  const maxHeight = Number.isFinite(viewHeight)
    ? Math.max(POPUP_SIZE_MIN.height, Math.min(POPUP_MAX_HEIGHT, Math.round(viewHeight * POPUP_MAX_HEIGHT_FRACTION)))
    : POPUP_MAX_HEIGHT;
  return { minWidth: POPUP_SIZE_MIN.width, minHeight: POPUP_SIZE_MIN.height, maxWidth, maxHeight };
};
function readPopupSize(): { width: number; height: number } | null {
  try {
    const raw = window.localStorage.getItem(POPUP_SIZE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!Number.isFinite(value?.width) || !Number.isFinite(value?.height)) return null;
    return { width: value.width, height: value.height };
  } catch { return null; }
}
function writePopupSize(size: { width: number; height: number }) {
  try { window.localStorage.setItem(POPUP_SIZE_KEY, JSON.stringify({ width: Math.round(size.width), height: Math.round(size.height) })); } catch { /* storage may be unavailable */ }
}
function clearPopupSize() {
  try { window.localStorage.removeItem(POPUP_SIZE_KEY); } catch { /* storage may be unavailable */ }
}
// 卡内滚动区底部渐隐只在下面还有内容时出现（讲解弹框与术语浮层共用）。
// 当前子点要框进画面的框：取景主体在前，其后是 focus 里的节点（连线和分组框不算，长连线/大分组本来就放不进空白区）。
// 与主取景共用标签的可读下限。当前镜头已经更小时，避让只允许平移。
function deckFocusBoxes(lesson: Lesson, elements: readonly ExcalidrawElement[], anchorIds: readonly string[], focus: readonly string[],
  state: Parameters<typeof projectPopupFocus>[2], wr: { left: number; top: number }) {
  const anchor = projectPopupFocus(elements, anchorIds, state, wr);
  if (!anchor) return null;
  const groups = new Set((lesson.groups ?? []).map(g => g.id)), nodes = new Set(lesson.nodes.map(n => n.id));
  const ids = focus.filter(id => nodes.has(id) && !groups.has(id) && !anchorIds.includes(id));
  const boxes = [anchor, ...ids.map(id => projectPopupFocus(elements, [id], state, wr)).filter((r): r is NonNullable<typeof r> => !!r)];
  const own = new Set([...anchorIds, ...ids]), zoom = Number(state.zoom.value);
  const sizes = elements.filter(el => el.type === "text" && !el.isDeleted && !!el.containerId && own.has(el.containerId)).map(el => (el as { fontSize: number }).fontSize).filter(f => f > 0);
  const minZoom = Math.min(zoom, Math.max(0.3, ...sizes.map(f => POINT_LABEL_PX / f)));
  return { boxes, minZoom };
}
// 连续滑动正文末尾补空白：最后一个子点的段落比正文区矮时也能滚到段首对齐，不再露出上一子点的结尾（11-12 19:15）。
// 只在正文本来就超出（卡片已到最高）时补，补的空白不会把卡片撑高。reset 时先清零再量（调用方之后会恢复 scrollTop）。
function fitDeckTail(body: HTMLElement | null, reset = false) {
  const pad = body?.querySelector<HTMLElement>(":scope > .dl-pr-tailpad");
  if (!body || !pad) return;
  if (reset) { pad.style.height = "0px"; return; }
  const secs = body.querySelectorAll<HTMLElement>(":scope > .dl-pr-sec"), last = secs[secs.length - 1];
  if (!last) return;
  const cur = pad.offsetHeight, content = body.scrollHeight - cur;
  const scale = body.offsetHeight ? body.getBoundingClientRect().height / body.offsetHeight || 1 : 1;
  const lastTop = (last.getBoundingClientRect().top - body.getBoundingClientRect().top) / scale + body.scrollTop;
  const want = content > body.clientHeight + 1 ? Math.max(0, Math.ceil(body.clientHeight - (content - lastTop))) : 0;
  if (Math.abs(want - cur) > 1) pad.style.height = `${want}px`;
}
function markScrollMore(el: HTMLElement | null) {
  if (!el) return;
  // 连续滑动末尾补的空白不算「下面还有内容」；滚离顶部时启用顶部渐隐，避免顶边文字硬切。
  const pad = el.querySelector<HTMLElement>(":scope > .dl-pr-tailpad")?.offsetHeight ?? 0;
  const more = el.scrollHeight - pad - el.clientHeight - el.scrollTop > 2;
  const moreTop = el.scrollTop > 2;
  if (el.dataset.more !== String(more)) el.dataset.more = String(more);
  if (el.dataset.moreTop !== String(moreTop)) el.dataset.moreTop = String(moreTop);
}

// 目录只列步骤和子点（2026-11-10 作者）：不再显示导语、范围说明、模块图标记和图上的位置点。
const TocStep = React.memo(function TocStep({ s, active, point, activeRef, onPick, compact }: {
  s: LessonStep; active: boolean; point: string | null; compact: boolean; activeRef: React.RefObject<HTMLButtonElement>;
  onPick: (step: number, point: string | null) => void;
}) {
  const pts = normalPoints(s.points);
  const stepOn = active && (!point || !compact && !!s.points?.some(p => p.id === point && isOverviewPoint(p)));
  return <>
    <button type="button" ref={stepOn ? activeRef : undefined}
      className={`dl-toc-row${stepOn ? " on" : ""}`} data-step={s.id}
      aria-label={displayTitle(s.title)} aria-current={stepOn || undefined} title={displayTitle(s.title)} onClick={() => onPick(s.id, null)}>
      {compact && <span className="dl-toc-idx">{s.id}</span>}
      <span className="dl-toc-text"><span className="dl-toc-name">{displayTitle(s.title)}</span></span>
    </button>
    {pts.map((p) => {
      const on = active && point === p.id;
      const subTitle = plainTitle(p.title);
      return <button type="button" key={p.id} ref={on ? activeRef : undefined}
        className={`dl-toc-row dl-toc-sub${on ? " on" : ""}`} data-step={s.id} data-point={p.id} aria-label={subTitle} aria-current={on || undefined} title={subTitle} onClick={() => onPick(s.id, p.id)}>
        <span className="dl-toc-text"><span className="dl-toc-name">{subTitle}</span></span>
      </button>;
    })}
  </>;
});

type ThemeMode = "light" | "dark";
const THEME_KEY = "draw-learn-theme";
function readStoredTheme(): ThemeMode | null {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    /* ignore */
  }
  return null;
}

function systemTheme(): ThemeMode {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** 首屏主题：?theme= 只作用于当次打开（不写 localStorage）→ 已保存设置 → 系统主题。 */
function initialTheme(): ThemeMode {
  return viewParams.theme ?? readStoredTheme() ?? systemTheme();
}

function applyThemeAttr(theme: ThemeMode) {
  document.documentElement.setAttribute("data-theme", theme);
}

function streamStatusText(t: ReturnType<typeof useT>["t"], phase: CourseConnectionStatus["phase"], hasLesson: boolean) {
  return {
    connecting: t("streamConnecting", { saved: hasLesson ? t("streamSaved") : "" }),
    "awaiting-snapshot": t("streamWaiting", { saved: t(hasLesson ? "streamSaved" : "streamNone") }),
    live: t("streamLive"),
    disconnected: t(hasLesson ? "streamCached" : "streamDisconnected"),
    "auth-required": t("streamAuth"),
    "storage-error": t("streamStorage"),
  }[phase];
}

function StreamStatusBadge({ status, hasLesson, onRetry }: {
  status: CourseConnectionStatus; hasLesson: boolean; onRetry: () => void;
}) {
  const { t } = useT();
  const label = t("streamRetryHint", { status: streamStatusText(t, status.phase, hasLesson) });
  const state = status.phase === "live" ? "synced" : ["connecting", "awaiting-snapshot"].includes(status.phase) ? "connecting"
    : status.phase === "disconnected" && hasLesson ? "cached" : "error";
  return (
    <div className="dl-stream-status" role="status" data-state={state} data-phase={status.phase} data-reason={status.reason ?? ""} title={label} aria-label={label}>
      <span className="dl-stream-status-mark" aria-hidden="true" />
      <button type="button" aria-label={t("reconnect")} title={label} onClick={onRetry} />
    </div>
  );
}

function ThemeToggle({ theme, onToggle }: { theme: ThemeMode; onToggle: () => void }) {
  const { t } = useT();
  return <button type="button" className="theme-toggle" aria-label={theme === "dark" ? t("switchLight") : t("switchDark")}
    title={t(theme === "dark" ? "lightMode" : "darkMode")} onClick={onToggle}>{theme === "dark" ? "☀" : "☾"}</button>;
}

// 设置里的「快捷键」：只列代码里真实存在的操作（2026-11-13 逐项核对）。Mac 显示 ⌘。
// 嵌入全屏（11-16 17:08）：宿主页面（官网）负责页面内放大，图灵只发请求、按回执切图标。
// 宿主先回过 fullscreen-state 才显示按钮，别的网站嵌入时不出现没反应的按钮。
const HOST_SOURCE = "turing-host";
function useEmbedFullscreen() {
  const [state, setState] = useState<boolean | null>(null);
  useEffect(() => {
    if (!viewParams.embed || window.parent === window) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const data = event.data as { source?: unknown; type?: unknown; on?: unknown } | null;
      if (!data || data.source !== HOST_SOURCE || data.type !== "fullscreen-state" || typeof data.on !== "boolean") return;
      setState(data.on);
    };
    window.addEventListener("message", onMessage);
    // 宿主 onLoad 时发的状态可能早于这里挂监听，主动握手一次：宿主回当前状态。
    window.parent.postMessage({ source: "turing", type: "fullscreen", on: false, hello: true }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, []);
  const toggle = useCallback(() => {
    if (state === null) return;
    window.parent.postMessage({ source: "turing", type: "fullscreen", on: !state }, "*");
  }, [state]);
  return { supported: state !== null, on: state === true, toggle };
}
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
const SEARCH_SHORTCUT = IS_MAC ? "⌘K" : "Ctrl+K";
function ShortcutList({ id }: { id: string }) {
  const { t } = useT();
  const wheel = t("kbWheel");
  const rows: Array<[string[][], MessageKey]> = [
    [[["←"], ["→"]], "kbStep"],
    [[["↑"], ["↓"]], "kbPoint"],
    [[["1–9"]], "kbDiagram"],
    [[[IS_MAC ? "⌥" : "Alt", "←"], [IS_MAC ? "⌥" : "Alt", "→"]], "kbHistory"],
    [[[IS_MAC ? "⌘" : "Ctrl", "K"]], "kbSearch"],
    [[["Esc"]], "kbClose"],
    [[[IS_MAC ? "⌘" : "Ctrl", wheel]], "kbZoom"],
    [[[wheel]], "kbScrollY"],
    [[["Shift", wheel]], "kbScrollX"],
    [[[t("kbDrag")]], "kbPan"],
    [[[t("kbClickNode")]], "kbNode"],
    [[[t("kbClickEdge")]], "kbEdge"],
  ];
  return <dl id={id} className="dl-shortcuts">
    {rows.map(([groups, desc]) => <div key={desc} className="dl-shortcut" data-key={desc}>
      <dt>{groups.map((combo, i) => <span key={i} className="dl-kbd-combo">
        {combo.map((key, j) => <React.Fragment key={j}>{j > 0 && <span className="dl-kbd-plus">+</span>}<kbd>{key}</kbd></React.Fragment>)}
      </span>)}</dt>
      <dd>{t(desc)}</dd>
    </div>)}
  </dl>;
}

function handleFontRadioKey(
  event: React.KeyboardEvent<HTMLDivElement>,
  fontStyle: CanvasFontStyle,
  onChange: (next: CanvasFontStyle) => void,
  includeVertical = false,
) {
  const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
  const vertical = includeVertical && (event.key === "ArrowUp" || event.key === "ArrowDown");
  if (!horizontal && !vertical) return;
  event.preventDefault();
  event.stopPropagation();
  const next: CanvasFontStyle = fontStyle === "hand" ? "normal" : "hand";
  onChange(next);
  const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  radios[next === "hand" ? 0 : 1]?.focus({ preventScroll: true });
}

function SettingsMenu({ theme, onToggleTheme, fontStyle, onChangeFontStyle, onOpenSearch, onCopyLink }: {
  theme: ThemeMode;
  onToggleTheme: () => void;
  fontStyle: CanvasFontStyle;
  onChangeFontStyle: (next: CanvasFontStyle) => void;
  onOpenSearch?: ((returnFocusTo?: HTMLElement | null) => void) | undefined;
  onCopyLink?: (() => Promise<boolean> | boolean) | undefined;
}) {
  const { locale, setLocale, t } = useT();
  const [open, setOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copiedTimerRef = useRef<number>(0);
  useEffect(() => {
    if (!open) {
      setKeysOpen(false);
      setCopyStatus("idle");
      if (copiedTimerRef.current) { window.clearTimeout(copiedTimerRef.current); copiedTimerRef.current = 0; }
    }
  }, [open]);
  useEffect(() => () => { if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current); }, []);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const down = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopImmediatePropagation(); setOpen(false); buttonRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", down, true); window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", key, true); };
  }, [open]);
  const dark = theme === "dark";
  return <div className="dl-settings" ref={rootRef}>
    <button type="button" ref={buttonRef} className="dl-corner-btn dl-settings-btn" aria-label={t("settings")} title={t("settings")} aria-haspopup="menu"
      aria-expanded={open} aria-controls="dl-settings-menu" onClick={() => setOpen(v => !v)}>
      <svg className="dl-gear" viewBox="0 0 24 24" width="18" height="18" aria-hidden focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
    </button>
    {open && <div id="dl-settings-menu" className="dl-settings-menu" role="menu" aria-label={t("settings")} onKeyDown={event => {
      // 菜单内 ↑↓/Home/End 在菜单项间移动焦点（全局方向键导航会跳过菜单）。
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".dl-settings-item:not(:disabled)")];
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "ArrowDown" ? (at + 1) % items.length : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
        : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
      if (next < 0 || !items.length) return;
      event.preventDefault(); items[next].focus({ preventScroll: true });
      // 菜单限高可滚（快捷键展开时）：只滚菜单本身让焦点项露出来，不用 scrollIntoView（会连带卷动 overflow:hidden 的画布容器）。
      const menu = event.currentTarget, m = menu.getBoundingClientRect(), r = items[next].getBoundingClientRect();
      if (r.top < m.top) menu.scrollTop -= m.top - r.top + 6; else if (r.bottom > m.bottom) menu.scrollTop += r.bottom - m.bottom + 6;
    }}>
      {/* 外观：亮色 / 暗色两个图标的分段切换（11-11 09:38）。 */}
      <div className="dl-settings-row" role="group" aria-labelledby="dl-appearance-label">
        <span id="dl-appearance-label">{t("appearance")}</span>
        <div className="dl-seg" role="radiogroup" aria-labelledby="dl-appearance-label">
          <button type="button" role="radio" aria-checked={!dark} aria-label={t("light")} title={t("light")} className="dl-settings-item dl-seg-btn theme-toggle" autoFocus={!dark}
            onClick={() => { if (dark) onToggleTheme(); }}>
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" /></svg>
          </button>
          <button type="button" role="radio" aria-checked={dark} aria-label={t("dark")} title={t("dark")} className="dl-settings-item dl-seg-btn" autoFocus={dark}
            onClick={() => { if (!dark) onToggleTheme(); }}>
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M13.2 10.1A5.6 5.6 0 0 1 5.9 2.8a5.6 5.6 0 1 0 7.3 7.3Z" /></svg>
          </button>
        </div>
      </div>
      <div className="dl-settings-row" role="group" aria-labelledby="dl-font-label">
        <span id="dl-font-label">{t("fontStyle")}</span>
        <div className="dl-seg dl-text-seg" role="radiogroup" aria-labelledby="dl-font-label"
          onKeyDown={event => handleFontRadioKey(event, fontStyle, onChangeFontStyle)}>
          <button type="button" role="radio" aria-checked={fontStyle === "hand"} className="dl-settings-item dl-seg-btn"
            onClick={() => onChangeFontStyle("hand")}>{t("fontHandDrawn")}</button>
          <button type="button" role="radio" aria-checked={fontStyle === "normal"} className="dl-settings-item dl-seg-btn"
            onClick={() => onChangeFontStyle("normal")}>{t("fontNormal")}</button>
        </div>
      </div>
      <div className="dl-settings-row" role="group" aria-labelledby="dl-language-label">
        <span id="dl-language-label">{translate("zh", "language")}</span>
        <div className="dl-seg dl-locale-seg" role="radiogroup" aria-labelledby="dl-language-label">
          <button type="button" role="radio" aria-checked={locale === "zh"} className="dl-settings-item dl-seg-btn"
            aria-label={translate("zh", "languageChinese")} onClick={() => setLocale("zh")}>{translate("zh", "languageChinese")}</button>
          <button type="button" role="radio" aria-checked={locale === "en"} className="dl-settings-item dl-seg-btn"
            aria-label={translate("en", "languageEnglish")} onClick={() => setLocale("en")}>{translate("en", "languageEnglish")}</button>
        </div>
      </div>
      {onOpenSearch && (
        <button type="button" className="dl-settings-item" onClick={() => { setOpen(false); onOpenSearch(buttonRef.current); }}>
          <span>{t("searchExplanation")}</span>
          <kbd className="dl-settings-kbd">{SEARCH_SHORTCUT}</kbd>
        </button>
      )}
      {onCopyLink && (
        <button type="button" className="dl-settings-item" onClick={() => {
          void Promise.resolve(onCopyLink()).then(ok => {
            setCopyStatus(ok ? "copied" : "failed");
            if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
            copiedTimerRef.current = window.setTimeout(() => { setCopyStatus("idle"); copiedTimerRef.current = 0; }, 1600);
          });
        }}>
          <span>{copyStatus === "copied" ? t("linkCopied") : copyStatus === "failed" ? t("copyFailed") : t("copyPositionLink")}</span>
        </button>
      )}
      <button type="button" className="dl-settings-item dl-shortcuts-toggle" aria-expanded={keysOpen} aria-controls="dl-shortcuts"
        onClick={() => setKeysOpen(v => !v)}>
        <span>{t("shortcuts")}</span>
        <svg className="dl-chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6l4 4 4-4" /></svg>
      </button>
      {keysOpen && <ShortcutList id="dl-shortcuts" />}
    </div>}
  </div>;
}

/** 变可见后至少等这么多渲染帧再定格讲解卡：取景两次 rAF + 动画首帧，再留余量。 */
const SHOWN_FRAMES = 5;

function App() {
  const { locale, setLocale, t } = useT();
  const localeRef = useRef(locale); localeRef.current = locale;
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const lessonRef = useRef<Lesson | null>(null);
  const sessionId = useRef<string | null>(null);
  const sessionRevision = useRef<string | null>(null);
  const readerScope = useRef<CourseScope | null>(null);
  const renderedCourse = useRef<Lesson | null>(null);
  const streamViewer = useRef<ReturnType<typeof startCourseStreamViewer> | null>(null);
  const applyStaticLocaleRef = useRef<((lang: Locale) => void) | null>(null);
  const [streamStatus, setStreamStatus] = useState<CourseConnectionStatus>({ phase: "connecting", reason: null });
  // 2026-11-10 17:35：删掉「源码」功能（源码名开关、源码卡片和源码索引），画布只画课程本身。
  const sceneLesson = lesson;
  const sceneLessonRef = useRef(sceneLesson);
  sceneLessonRef.current = sceneLesson;
  const [openTerm, setOpenTerm] = useState<OpenTerm | null>(null);
  const openTermRef = useRef<OpenTerm | null>(null);
  const termPopoverRef = useRef<HTMLDivElement | null>(null);
  openTermRef.current = openTerm;
  const closeTerm = useCallback((restoreFocus = false) => {
    const anchor = openTermRef.current?.anchor;
    openTermRef.current = null;
    setOpenTerm(null);
    if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
  }, []);
  const showTerm = useCallback((id: string, trigger: HTMLElement) => {
    if (!Object.hasOwn(lessonRef.current?.glossary ?? {}, id)) return;
    const anchor = termPopoverRef.current?.contains(trigger) ? openTermRef.current?.anchor ?? trigger : trigger;
    const next = { id, anchor };
    openTermRef.current = next;
    setOpenTerm(next);
  }, []);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchOpenRef = useRef(false);
  searchOpenRef.current = searchOpen;
  const searchTriggerRef = useRef<HTMLElement | null>(null);
  const openSearch = useCallback((returnFocusTo?: HTMLElement | null) => {
    if (hideChrome || !lessonRef.current) return;
    if (!searchOpenRef.current) {
      const active = document.activeElement;
      searchTriggerRef.current = returnFocusTo ?? (active instanceof HTMLElement ? active : null);
    }
    closeTerm(false);
    setDrawerOpen(false);
    setPopTocOpen(false);
    searchOpenRef.current = true;
    setSearchOpen(true);
  }, [closeTerm]);
  const closeSearch = useCallback((restoreFocus = false) => {
    const trigger = searchTriggerRef.current;
    searchTriggerRef.current = null;
    searchOpenRef.current = false;
    setSearchOpen(false);
    if (!restoreFocus) return;
    const target = trigger?.isConnected ? trigger : wrapRef.current;
    target?.focus({ preventScroll: true });
  }, []);
  // 最先注册全局 ⌘K / Ctrl+K 与搜索浮层 Esc 仲裁（早于术语、设置、目录与画布）：
  // 搜索打开时 Esc 只服务搜索或输入法合成，绝不穿透到底层卡片/目录；输入法合成期间不拦截 ⌘K。
  React.useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (searchOpenRef.current && event.key === "Escape") {
        event.stopImmediatePropagation();
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        closeSearch(true);
        return;
      }
      if (event.isComposing || event.keyCode === 229) return;
      if (hideChrome || !lessonRef.current) return;
      const mod = IS_MAC ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey && !event.metaKey);
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (searchOpenRef.current) closeSearch(true);
        else openSearch();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openSearch, closeSearch]);
  // 先于讲解和目录的全局 Esc 监听注册，确保一次 Esc 只关术语浮层。
  React.useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !openTermRef.current) return;
      event.preventDefault(); event.stopImmediatePropagation(); closeTerm(true);
    };
    const down = (event: PointerEvent) => {
      const current = openTermRef.current, target = event.target as Node | null;
      if (!current || !target || termPopoverRef.current?.contains(target) || current.anchor.contains(target)) return;
      closeTerm();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", down, true);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("pointerdown", down, true); };
  }, [closeTerm]);
  const [step, setStep] = useState(1);
  const stepRef = useRef(1);
  // 当前激活的子要点 id（null=整步）
  const [activePoint, setActivePoint] = useState<string | null>(null);
  const activePointRef = useRef<string | null>(null);
  activePointRef.current = activePoint;
  const [compact, setCompact] = useState(() => !viewParams.embed && window.matchMedia(COMPACT_QUERY).matches);
  // ?step=0：保持整图总览，直到读者点目录或方向键进入某一步。
  const [overviewStart, setOverviewStart] = useState(() => viewParams.start?.step === 0);
  const overviewStartRef = useRef(overviewStart);
  overviewStartRef.current = overviewStart;
  const leaveOverview = () => {
    if (overviewStartRef.current) { overviewStartRef.current = false; setOverviewStart(false); }
  };
  // 嵌入：用户缩放过、平移过或换过步之后，iframe 改尺寸不再重新取景。
  const embedViewTouched = useRef(false);
  // 默认 ?embed=1 走 pickFromToc 的初始化定位不算用户操作。
  const applyingEmbedStart = useRef(false);
  const markEmbedTouched = () => { if (viewParams.embed && !applyingEmbedStart.current) embedViewTouched.current = true; };
  const [narrow, setNarrow] = useState(() => !viewParams.embed && window.matchMedia(NARROW_QUERY).matches);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [viewTick, setViewTick] = useState(0);
  const [sceneTick, setSceneTick] = useState(0);
  const [, refreshLines] = useState(0);
  const semanticLines = semanticLinesEnabled();
  useEffect(() => watchRawLines(() => refreshLines(n => n + 1)), []);
  useEffect(() => {
    const mq = window.matchMedia(COMPACT_QUERY);
    const narrowMq = window.matchMedia(NARROW_QUERY);
    const change = () => { setCompact(!viewParams.embed && mq.matches); setDrawerOpen(false); };
    const changeNarrow = () => setNarrow(!viewParams.embed && narrowMq.matches);
    mq.addEventListener("change", change);
    narrowMq.addEventListener("change", changeNarrow);
    return () => { mq.removeEventListener("change", change); narrowMq.removeEventListener("change", changeNarrow); };
  }, []);
  const tocRef = useRef<HTMLDivElement | null>(null);
  const popCardRef = useRef<HTMLDivElement | null>(null);
  const popInsetSide = useRef<PopupSide>("right");
  // 上次选中的浮层候选位置，用于迟滞。
  const popPlacementKey = useRef<string | null>(null);
  // 竖屏（iPad 竖放）右侧放不下卡片，默认把卡片放在高亮下方，镜头在底部留出卡片高度。
  const portraitView = () => { const w = wrapRef.current; return !!w && w.clientHeight > w.clientWidth; };
  const defaultPopSide = (): PopupSide => portraitView() ? "bottom" : "right";
  const popupFrameInsets = useRef({ right: 380, bottom: 72, top: 0, left: 0 });
  const [popTocOpen, setPopTocOpen] = useState(false);
  const [popupSize, setPopupSize] = useState<{ width: number; height: number } | null>(() => readPopupSize());
  const popupSizeRef = useRef(popupSize);
  popupSizeRef.current = popupSize;
  // 子点切换的滑动方向：1 向下（下一个），-1 向上；同一步内才滑。
  const restoredTopRef = useRef<{ key: string; top: number; point: string | null } | null>(null);
  // 连续滑动（11-11 第三轮）：当前步所有子点在卡片里竖排成一长条。阅读位置按「子点 + 段内偏移」记，
  // deckRef 为真时 scrollTop = 该子点段落的顶 + 偏移；spyPointRef 标记「这次换子点是滚动跟随引起的」，不要再把正文滚回去。
  const deckRef = useRef(false);
  const deckGlideRef = useRef<{ deck: typeof readerDeck; body: HTMLElement } | null>(null);
  const spyPointRef = useRef<string | null>(null);
  const deckScrollingUntil = useRef(0);
  // 程序自己设的 scrollTop（恢复阅读位置、量尺寸后回填）：随后那次 scroll 事件不是用户在滑，不能触发滚动跟随
  // ——否则恢复到「读到底」时，「滚到底最后一段胜出」会把当前子点换掉。
  const deckProgTop = useRef(Number.NaN);
  // 连续滑动的阅读锚点：「哪个子点段 + 段内偏移」。卡片换宽、字体晚到等让段落重排时，按锚点把正文放回原处（滑行中就改滑行终点），
  // 否则 scrollTop 像素不变、段落变高变矮，回来的子点会差几十像素（#150 iPad 高负载下 ↑↓ 后偏移差 84px）。
  const deckAnchor = useRef<{ step: number; point: string; rel: number; secTop: number; pendingAlign?: boolean } | null>(null);
  // 平滑滚到目标子点段首时的目标 scrollTop：没滚到之前的中间 scroll 事件都不是用户在滑（负载高时平滑滚动可能超过时间窗）。
  const deckGlideTo = useRef(Number.NaN);
  // 滚动跟随的去抖计时器：换子点/换步时必须清掉，否则上一步卡片里排队的切换会把新步的当前子点改掉（steps-keys 4.1 竞态）。
  const spyTimer = useRef(0);
  const deckGlideTimer = useRef(0);
  // 滑行期间用户是否真的动过正文（滚轮/触摸/指针/键盘）。只有动过才算「打断」；没动过、到上限还没到（高负载掉帧）就直接跳到目标。
  const deckGlideInput = useRef(false);
  const readerScrollRef = useRef<((scroll: HTMLElement) => void) | null>(null);
  const spyPendingId = useRef<string | null>(null);
  // 「滚到底 = 最后一个子点」只认用户自己往下滚到底：不在滑行途中、scrollTop 比上次变大并到了底；之后只要还在底部
  // （换子点后卡片重排也算）就沿用。原来不在底、因正文变短被夹到底（scrollTop 只会变小或不变），段落重排后按锚点放回，
  // 以及滑行途中（程序滑行或被用户打断后按最终位置对齐）到了底，都不算（11-12 已知问题）。
  const spyBottom = useRef<{ top: number; latched: boolean } | null>(null);
  // 卡片整步固定（11-11 第六轮）：进入一步时放一次，之后本步内滚动、↑↓ 换子点都沿用同一位置和大小。
  // 只有换步/换图、用户改大小、视口尺寸变化、用户自己拖/缩放画布，或沿用的位置会盖住当前高亮时才重新放。
  const deckFreezeRef = useRef<{ key: string; x: number; y: number; side: PopupSide; tail: number; pkey: string | null; oversized: boolean;
    maxWidth: string; maxHeight: string; width: string; height: string; provisional?: boolean; point?: string } | null>(null);
  const deckUserCam = useRef(0);
  const deckCamRef = useRef({ key: "", at: 0 });
  const deckMovedRef = useRef<string | null>(null);
  const deckMoveCount = useRef<{ key: string | null; n: number }>({ key: null, n: 0 });
  const deckPanCount = useRef<{ key: string | null; n: number }>({ key: null, n: 0 });
  // 临时拖动卡片（11-11 20:44）：只在同一步、同一张图内有效，不持久化；切步/切图/刷新恢复自动定位。
  const deckVisitLesson = useRef<unknown>(null);
  const deckPointSeen = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const deckVisitRef = useRef(0), deckVisitPoint = useRef("");
  const cardDragRef = useRef<{ key: string; x: number; y: number } | null>(null);
  const [cardDragTick, setCardDragTick] = useState(0);
  const deckWheelStateRef = useRef(createDeckWheelState());
  const secPointerRef = useRef<{ pointerId: number; pointId: string; x: number; y: number; scrollTop: number; moved: boolean; gliding: boolean } | null>(null);
  // 画布真正出帧的起点（null = 还没出帧）：屏外提前加载的 lazy iframe、后台标签页不出渲染帧，取景动画排在 rAF 里不开始。
  // frames：变可见后真正跑过的渲染帧数。取景要先等两次 rAF、动画再等一帧才写镜头，只按墙钟等 250ms 在卡顿时不够。
  const shownAtRef = useRef<{ at: number; frames: number } | null>(null);
  // 本步/子点已请求取景、但镜头还一帧没动（取景动画排在两次 rAF 之后才开始）：这段空档里讲解卡只能临时放，不能定格。
  // 嵌入自动点开时内容晚一拍重排（字体晚到），量卡片恰好落在空档里、窗口又已过，就会按取景前的镜头定格，取景后再平移 116（#186）。
  // 这个标记只管卡片定格。避让单独等当前导航的主取景完成，再用新投影测量。
  const framingPendingRef = useRef<{ camKey: string } | null>(null);
  const [shownTick, setShownTick] = useState(0);
  const deckSeenRef = useRef<{ key: string | null; at: number }>({ key: null, at: 0 });
  const sectionTop = (scroll: HTMLElement, pointId: string | null) => {
    if (!deckRef.current || !pointId) return 0;
    const sec = scroll.querySelector<HTMLElement>(`.dl-pr-sec[data-point=${JSON.stringify(pointId)}]`);
    if (!sec) return 0;
    // 用布局偏移而不是 getBoundingClientRect：卡片开合/滑入动画带 scale 变换，屏幕矩形会缩放，
    // 关闭那一刻按矩形换算的段内偏移多记了 7px（463 vs 456，11-11 第四轮定位）。
    if (sec.offsetParent === scroll) return sec.offsetTop;
    if (sec.offsetParent === scroll.offsetParent) return sec.offsetTop - scroll.offsetTop - scroll.clientTop;
    const scale = scroll.offsetHeight ? scroll.getBoundingClientRect().height / scroll.offsetHeight || 1 : 1;
    return (sec.getBoundingClientRect().top - scroll.getBoundingClientRect().top) / scale + scroll.scrollTop;
  };
  const readerOffset = (scroll: HTMLElement) => Math.max(0, scroll.scrollTop - sectionTop(scroll, activePointRef.current));
  const slideDir = useRef<{ key: string; dir: number; step?: number; index?: number }>({ key: "", dir: 0 });
  const popTocButtonRef = useRef<HTMLButtonElement | null>(null);
  const popBarRef = useRef<HTMLDivElement | null>(null);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  useEffect(() => api ? watchReadOnlySelection(api) : undefined, [api]);
  const [diagram, setDiagram] = useState("main");
  const diagramRef = useRef("main");
  const pointFrameKey = `${step}:${activePoint ?? ""}:${diagram}`;
  const pointFrameKeyRef = useRef(pointFrameKey);
  pointFrameKeyRef.current = pointFrameKey;
  const frameMemory = useRef(new Map<string, number>());
  const lectureCameras = useRef(new Map<string, Camera>());
  const lectureScroll = useRef(new Map<string, number>());
  const narrationScrollRef = useRef<HTMLDivElement | null>(null);
  const restoreNarrationScroll = useRef<{ key: string; top: number } | null>(null);
  const [pointView, setPointView] = useState({ key: "", index: 0 });
  const scope = readerScope.current, session = sessionId.current, revision = sessionRevision.current;
  const readerDeck = React.useMemo(() => ({ scope, session, step, diagram }), [scope, session, step, diagram]);
  const planOwner = React.useMemo(() => lesson && !compact ? { deck: readerDeck, lesson, revision, point: activePoint } : null,
    [readerDeck, lesson, revision, activePoint, compact]);
  const [pointPlan, setPointPlan] = useState<{ owner: NonNullable<typeof planOwner>; frames: PointFrame[] } | null>(null);
  const pointFrameIndex = pointView.key === pointFrameKey ? pointView.index : frameMemory.current.get(pointFrameKey) ?? 0;
  const pointFrameRef = useRef(0);
  pointFrameRef.current = pointFrameIndex;
  frameMemory.current.set(pointFrameKey, pointFrameIndex);
  const pointFrameList = pointPlan && pointPlan.owner === planOwner ? pointPlan.frames : [];
  const shownPointFrame = Math.min(pointFrameIndex, Math.max(0, pointFrameList.length - 1));
  // Scene metadata stays stable when only UI language changes.
  const diagrams = React.useMemo(() => lesson ? lessonDiagrams(lesson) : [], [lesson]);
  const useDiagramSelect = narrow && diagrams.length > 4;
  const elementDiagramIndex = React.useMemo(() => lesson ? elementDiagrams(lesson) : new Map<string, string>(), [lesson]);
  // 每张图最后看过的讲解位置（步 + 子点）：内存一份，localStorage 按课程一份（2026-11-10）。
  const diagramPositions = useRef<{ course: string; map: Map<string, DiagramPosition> }>({ course: "", map: new Map() });
  const diagramPositionsFor = useCallback((course: string) => {
    if (diagramPositions.current.course !== course) {
      let storage: Storage | null = null;
      try { storage = window.localStorage; } catch { /* storage may be unavailable */ }
      diagramPositions.current = { course, map: readDiagramPositions(storage, course) };
    }
    return diagramPositions.current.map;
  }, []);
  const refIndex = React.useMemo(() => lesson ? buildRefIndex(lesson) : new Map<string, NarrationRef[]>(), [lesson]);
  const multi = diagrams.length > 1;
  const currentLesson = React.useMemo(() => lesson && diagrams.some(d => d.id === diagram) ? diagramLesson(lesson, diagram) : lesson, [lesson, diagrams, diagram]);
  const currentCanvasLesson = React.useMemo(() => currentLesson ? canvasLesson(currentLesson) : null, [currentLesson]);
  const cameras = useRef(new Map<string, Camera>());
  const history = useRef<Nav[]>([]);
  const forwardHistory = useRef<Nav[]>([]);
  const restoreCamera = useRef<Camera | null>(null);
  const switchingCamera = useRef<{ diagram: string; camera: Camera | null } | null>(null);
  const manualCamera = useRef(false);
  // 初始视图保证节点可读；只有主动「看全图」才允许缩到完整图。
  const fullOverviewRequested = useRef(false);
  const fullOverviewActive = useRef(false);
  const fullOverviewCard = useRef<{ x: number; y: number } | null>(null);
  const skipNextCamera = useRef(false);
  const skipNextFontFlash = useRef(false);
  const scenePending = useRef(false);
  const switchStarted = useRef<number | null>(null);
  const [navTick, setNavTick] = useState(0);
  const diagramTabsRef = useRef<HTMLDivElement | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);
  // 地址里指定了主题也算手动：不跟随系统深浅色变化。
  const themeManual = useRef(viewParams.theme !== null || readStoredTheme() !== null);
  const [fontStyle, setFontStyle] = useState<CanvasFontStyle>(() => readCanvasFont());
  const fontStyleRef = useRef<CanvasFontStyle>(fontStyle);
  const activeCardRef = useRef<HTMLButtonElement | null>(null);
  const revealedToc = useRef<string | null>(null);
  const cardsRef = useRef<HTMLDivElement | null>(null);
  const overviewFitted = useRef(false);
  // 首屏总览还停在画面上（读者没动镜头、也没切到别的镜头）：视口尺寸变化时重新按新尺寸取景。
  const overviewShown = useRef(false);
  // 已要求首屏总览但还没真正取到（视口无尺寸）：实时更新的原位重绘不能把它记成已取景。
  const overviewPending = useRef(false);
  // 当前总览是不是「看全图」（整图缩放）：尺寸变化重新取总览时沿用同一种缩放下限。
  const lastOverviewFull = useRef(false);
  const overviewLessonKey = useRef<string | null>(null);
  const lastCameraStep = useRef<string | null>(null);
  const renderedLesson = useRef(false);
  const lessonSessions = useRef(new WeakMap<Lesson, string>());
  const renderedSessionId = useRef<string | null>(null);
  const preserveCamera = useRef(false);
  const pendingAppear = useRef<{ lesson: Lesson; ids: ReadonlySet<string> } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // 跨 ResizeObserver effect 重挂保留上次视口，避免关卡后重绑时把已变的尺寸当成基线、取消待处理的重新取景。
  const viewSizeRef = useRef("");
  const moduleJump = useRef<PendingModuleJump | null>(null);
  const pressedChip = useRef<{ pointer: number; jump: PendingModuleJump } | null>(null);
  const chipHitForPress = useRef<(x: number, y: number) => boolean>(() => false);
  const nextModuleJumpId = useRef(0);
  const cancelModuleJump = useCallback(() => {
    const jump = moduleJump.current;
    moduleJump.current = null;
    pressedChip.current = null;
    jump?.gate.cancel();
  }, []);
  const startModuleJump = useCallback((at: string) => {
    const previous = moduleJump.current;
    const pending = { id: ++nextModuleJumpId.current, at, gate: createModuleJump() };
    moduleJump.current = pending;
    previous?.gate.cancel();
    void pending.gate.finished.then(() => { if (moduleJump.current === pending) moduleJump.current = null; });
    return pending;
  }, []);
  useEffect(() => {
    // 内容更新可能接连改变卡片或触发 ResizeObserver，直到用户操作或视口变化都不抢镜头。
    const release = (event: Event) => {
      preserveCamera.current = false;
      const target = event.target as HTMLElement | null;
      if (teachingRun.current && !target?.closest?.('.dl-teaching, .dl-settings') && event.type !== 'resize') teaching.current?.cancel('navigation');
      if (event.type === "pointerdown" && target?.tagName === "CANVAS" && wrapRef.current?.contains(target)) {
        const pointer = event as PointerEvent;
        // 从按下时保护 chip，避免更新在 pointerdown 和 pointerup 之间换掉场景。
        if (pointer.button === 0 && chipHitForPress.current(pointer.clientX, pointer.clientY)) {
          const jump = startModuleJump(`${stepRef.current}:${activePointRef.current ?? ""}`);
          pressedChip.current = { pointer: pointer.pointerId, jump };
          if (api) cancelCamera(api);
          switchingCamera.current = null; overviewFitted.current = true; overviewShown.current = false; overviewPending.current = false;
        } else cancelModuleJump();
        return;
      }
      cancelModuleJump();
    };
    const kinds = ["pointerdown", "keydown", "wheel", "resize"];
    for (const type of kinds) window.addEventListener(type, release, true);
    return () => { for (const type of kinds) window.removeEventListener(type, release, true); };
  }, [api, cancelModuleJump, startModuleJump]);
  // 画布点击联动：下一次镜头只做「出屏才平移」
  const clickPan = useRef<string[] | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const popIdRef = useRef<string | null>(null);
  popIdRef.current = pop?.id ?? null;
  const [nodeFilter, setNodeFilter] = useState<NodeFilter | null>(null);
  // 讲解关着时筛选也不生效；关闭讲解的路径各自清掉筛选。
  const activeFilter = pop ? nodeFilter : null;
  const activeFilterRef = useRef(activeFilter);
  activeFilterRef.current = activeFilter;
  const goStopRef = useRef<(stop: NarrationRef) => void>(() => {});
  // 卡片正显示孤立框的标签：这时滚动容器里不是讲解正文，不能写进（或覆盖）讲解的阅读位置。
  const labelOnlyRef = useRef(false);
  // 讲解从任何路径关掉（compact 点外侧、内容刷新等）都退出筛选，下次打开不会带着旧筛选。
  useEffect(() => { if (!pop) setNodeFilter(null); }, [pop]);
  // 离开了筛选里的步骤（←→、点其他圆、历史返回）就退出筛选。不把 nodeFilter 放进依赖：
  // hop 到不含当前步的框时要留下胶囊，若在 setNodeFilter 时就检查会立刻被清掉。
  const nodeFilterRef = useRef(nodeFilter);
  nodeFilterRef.current = nodeFilter;
  useEffect(() => {
    const filter = nodeFilterRef.current;
    if (filter && !filter.stops.some(stop => stop.stepId === step)) setNodeFilter(null);
  }, [step]);
  useEffect(() => { closeTerm(); }, [closeTerm, lesson, step, activePoint, diagram, drawerOpen, compact, !!pop, pop?.id]);
  const [focusCleared, setFocusCleared] = useState(false);
  // 运动层只给课程流里的讲解动作（teaching frames）用；演示按钮已删除（2026-11-10）。
  const motionLayer = useRef<ReturnType<typeof createMotionLayer> | null>(null);
  const teaching = useRef<TeachingActionsHandle | null>(null);
  const teachingCamera = useRef<Camera | null>(null);
  const teachingRun = useRef<{ frame: TeachingFrame; signal: AbortSignal; finish: () => void; fail: (reason: unknown) => void; finished: boolean; stop?: () => void } | null>(null);
  const [teachingTick, setTeachingTick] = useState(0);
  const resetTeaching = useCallback((reason: string) => {
    const run = teachingRun.current;
    teachingRun.current = null;
    run?.stop?.();
    if (run) { motionLayer.current?.stop(); run.fail(new DOMException('Explanation cancelled', 'AbortError')); }
    const saved = teachingCamera.current;
    teachingCamera.current = null;
    if (saved && reason !== 'navigation' && reason !== 'unmounted') {
      if (reason === 'hidden' && api) {
        api.updateScene({ appState: saved });
        preserveCamera.current = true; skipNextCamera.current = true;
      } else {
        preserveCamera.current = false;
        manualCamera.current = true; restoreCamera.current = saved; skipNextCamera.current = false;
      }
    }
    if (run && reason !== 'unmounted') setTeachingTick(n => n + 1);
  }, [api]);
  const playTeachingFrame = useCallback((frame: TeachingFrame, { signal }: { signal: AbortSignal }) => {
    if (!api || !lessonRef.current || signal.aborted) return Promise.reject(new Error('Canvas is not ready'));
    cancelCamera(api);
    if (!teachingCamera.current) {
      const state = api.getAppState();
      teachingCamera.current = { scrollX: state.scrollX, scrollY: state.scrollY, zoom: state.zoom };
    }
    cancelModuleJump();
    return new Promise<void>((resolve, reject) => {
      const abort = () => reject(new DOMException('Explanation cancelled', 'AbortError'));
      const finish = () => { signal.removeEventListener('abort', abort); resolve(); };
      const fail = (reason: unknown) => { signal.removeEventListener('abort', abort); reject(reason); };
      signal.addEventListener('abort', abort, { once: true });
      teachingRun.current = { frame, signal, finish, fail, finished: false };
      setTeachingTick(n => n + 1);
    });
  }, [api, cancelModuleJump]);
  // Cancel before the canvas render effect, so an old callback cannot move a new course.
  React.useLayoutEffect(() => { teaching.current?.cancel('scope-changed'); }, [lesson]);
  React.useLayoutEffect(() => { teaching.current?.cancel('navigation'); }, [step, activePoint, diagram]);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!api || !wrap) return;
    const layer = createMotionLayer(wrap, () => api.getAppState());
    motionLayer.current = layer;
    return () => { layer.destroy(); if (motionLayer.current === layer) motionLayer.current = null; };
  }, [api]);
  // 连线流动叠加层：讲解打开时点中框/当前步骤的线变虚线流动，关掉恢复实线（11-11）。
  const edgeFlow = useRef<EdgeFlowLayer | null>(null);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!api || !wrap) return;
    const layer = createEdgeFlowLayer(wrap);
    edgeFlow.current = layer;
    return () => { layer.destroy(); if (edgeFlow.current === layer) edgeFlow.current = null; };
  }, [api]);
  // 呼吸灯叠加层：讲解打开时，点中的框/当前步高亮的框边框亮暗循环；关掉讲解即停（11-13 21:20）。
  const breathe = useRef<BreatheLayer | null>(null);
  const breatheOn = useRef(false);
  const breatheIds = useRef<readonly string[]>([]);
  const breatheStyles = useRef<Readonly<Record<string, { strokeColor: string; strokeWidth: number }>>>({});
  // 点中的框本身也呼吸：整步 focus 覆盖大半张图时 renderStep 不画高亮，点中的框仍要亮。
  const breathePick = useRef<string | null>(null);
  const applyBreathe = useCallback(() => {
    const layer = breathe.current;
    if (!api || !layer) return;
    const elements = api.getSceneElements();
    const pick = resolveBreathePick(breathePick.current, elements, lessonRef.current?.groups);
    const styles = { ...breatheStyles.current };
    const ids = breatheOn.current
      ? (pick && !breatheIds.current.includes(pick) ? [...breatheIds.current, pick] : breatheIds.current)
      : [];
    // 点中的分组框底描边常是 transparent，且覆盖率规则可能不发布高亮样式：这里补上可见描边再交给叠加层。
    if (breatheOn.current && pick && (!styles[pick]?.strokeColor || styles[pick].strokeColor === 'transparent')) {
      const el = elements.find(e => e.id === pick);
      if (el) styles[pick] = resolveBreatheStyle(el, api.getAppState().theme === 'dark' ? 'dark' : 'light');
    }
    layer.set(ids, styles);
    layer.sync(api.getSceneElements() as never, api.getAppState() as never);
  }, [api]);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!api || !wrap) return;
    const layer = createBreatheLayer(wrap);
    breathe.current = layer;
    onHighlights(api, (ids, styles) => { breatheIds.current = ids; breatheStyles.current = styles; applyBreathe(); });
    return () => { onHighlights(api, null); layer.destroy(); if (breathe.current === layer) breathe.current = null; };
  }, [api, applyBreathe]);
  const compactPopOpen = compact && !!pop;
  const clearScrollSpy = useCallback(() => {
    window.clearTimeout(spyTimer.current); spyTimer.current = 0; spyPendingId.current = null;
  }, []);
  const clearReaderTimers = useCallback(() => {
    clearScrollSpy();
    window.clearTimeout(deckGlideTimer.current); deckGlideTimer.current = 0;
    if (!Number.isNaN(deckGlideTo.current)) {
      const body = deckGlideRef.current?.body;
      if (body?.isConnected && !deckGlideInput.current) body.scrollTo({ top: body.scrollTop, behavior: "instant" });
      deckAnchor.current = null;
    }
    deckGlideTo.current = Number.NaN; deckGlideInput.current = false;
  }, [clearScrollSpy]);
  React.useLayoutEffect(() => clearScrollSpy, [clearScrollSpy, lesson, revision]);
  React.useLayoutEffect(() => clearReaderTimers, [clearReaderTimers, readerDeck, activePoint, !!pop, compact]);
  React.useLayoutEffect(() => {
    if (Number.isNaN(deckGlideTo.current)) return;
    const body = narrationScrollRef.current, anchor = deckAnchor.current;
    if (!deckRef.current || !body?.isConnected || deckGlideRef.current?.deck !== readerDeck || body !== deckGlideRef.current.body || !anchor ||
        anchor.point !== activePoint || !body.querySelector(`.dl-pr-sec[data-point=${JSON.stringify(anchor.point)}]`)) {
      clearReaderTimers();
      return;
    }
    reanchorDeck(body);
  });
  const scheduleGlideCheck = useCallback((scroll: HTMLElement, delay: number) => {
    window.clearTimeout(deckGlideTimer.current);
    const timer = window.setTimeout(() => {
      if (deckGlideTimer.current !== timer) return;
      deckGlideTimer.current = 0;
      if (scroll.isConnected && scroll === narrationScrollRef.current && !Number.isNaN(deckGlideTo.current)) readerScrollRef.current?.(scroll);
    }, delay);
    deckGlideTimer.current = timer;
  }, []);
  const clearNarration = useCallback(() => {
    const key = `${stepRef.current}:${activePointRef.current ?? ""}:${diagramRef.current}`;
    if (narrationScrollRef.current && !labelOnlyRef.current) lectureScroll.current.set(key, readerOffset(narrationScrollRef.current));
    teaching.current?.cancel("hidden");
    clearReaderTimers();
    setPop(null);
    setNodeFilter(null);
    if (popCardRef.current?.contains(document.activeElement)) wrapRef.current?.focus({ preventScroll: true });
  }, [clearReaderTimers]);
  // 换到别的「步:子点:图」：先回顶部，再由下面的恢复 effect 按 lectureScroll 回到这一项上次读到的位置（没读过就是顶部）。
  // 已有显式恢复（历史返回、目录跳转）且 key 相同的保留原值。
  React.useLayoutEffect(() => {
    if (deckRef.current && spyPointRef.current !== null && spyPointRef.current === activePoint) {
      // 滚动跟随换的子点：正文已经在这里了，不回顶也不恢复。
      spyPointRef.current = null; restoreNarrationScroll.current = null; return;
    }
    spyPointRef.current = null;
    if (restoreNarrationScroll.current?.key !== pointFrameKey) {
      restoreNarrationScroll.current = { key: pointFrameKey, top: lectureScroll.current.get(pointFrameKey) ?? 0 };
      if (narrationScrollRef.current && !deckRef.current) narrationScrollRef.current.scrollTop = 0;
    }
  }, [pointFrameKey]);
  React.useLayoutEffect(() => {
    const pending = restoreNarrationScroll.current, scroll = narrationScrollRef.current;
    if (!pop) deckGlideRef.current = null;
    if (!pending || pending.key !== pointFrameKey || !scroll || !pop) return;
    // Frame planning changes the fixed header height in a second render.
    const current = lesson?.steps.find(item => item.id === step);
    const frames = activePoint ? current?.points?.find(point => point.id === activePoint)?.frames : current?.frames;
    const planned = !compact && (!!frames?.length || normalPoints(current?.points).some(point => point.id === activePoint));
    if (planned && pointPlan?.owner !== planOwner) return;
    const target = sectionTop(scroll, activePoint) + pending.top;
    const clampedTarget = Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight, target));
    // 卡片已经开着、同一步内换子点：平滑滚过去（连续滑动）；刚打开或换步：直接到位。
    const glide = deckRef.current && deckGlideRef.current?.deck === readerDeck && deckGlideRef.current.body === scroll && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    deckGlideRef.current = deckRef.current ? { deck: readerDeck, body: scroll } : null;
    if (glide && Math.abs(scroll.scrollTop - clampedTarget) > 1) {
      deckScrollingUntil.current = performance.now() + 1500; deckGlideInput.current = false;
      deckGlideTo.current = clampedTarget;
      scroll.scrollTo({ top: clampedTarget, behavior: "smooth" });
      // 高负载下滑行可能一帧都没走、没有 scroll 事件：到上限时也检查一次（没输入就跳到目标）。
      scheduleGlideCheck(scroll, 1520);
    } else {
      scroll.scrollTop = clampedTarget; deckProgTop.current = scroll.scrollTop; deckGlideTo.current = Number.NaN;
      // 刚打开或换步：「滚到底」的基线换成这次正文的位置（同一步内滑行换子点则保留）。
      spyBottom.current = { top: scroll.scrollTop, latched: false };
    }
    deckAnchor.current = deckRef.current && activePoint ? { step, point: activePoint, rel: pending.top, secTop: sectionTop(scroll, activePoint), pendingAlign: target > clampedTarget + 1 } : null;
    // 卡片挂载时还没按视口定好尺寸，正文可能暂时滚不到这么深；定好尺寸后再按这个值补一次（见 measure）。
    restoredTopRef.current = glide ? null : { key: pending.key, top: pending.top, point: activePoint };
    restoreNarrationScroll.current = null;
  }, [pointFrameKey, pointPlan, planOwner, readerDeck, activePoint, pop, diagram, compact, lesson, step, scheduleGlideCheck]);
  React.useLayoutEffect(() => {
    if (pop && !lesson?.steps.some(s => s.id === step)) setPop(null);
  }, [pop, lesson, step]);
  // 讲解链接临时焦点：只在创建它时的「步:子点」下生效；切步/切点自然失效
  const [linkFocus, setLinkFocus] = useState<LinkFocus | null>(null);
  const clearCanvasFocus = useCallback(() => {
    // 点空白收起讲解，同时清掉常亮强调；手势平移不走这条点击路径。
    clearNarration();
    if (focusCleared && !linkFocus) return;
    // 移除焦点不能触发镜头回到整步。
    skipNextCamera.current = true;
    clickPan.current = null;
    setLinkFocus(null);
    setFocusCleared(true);
  }, [clearNarration, focusCleared, linkFocus]);
  const popRef = useRef<HTMLDivElement | null>(null);
  const popScrollRef = useRef<HTMLDivElement | null>(null);
  const focusMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusMenuRef = useRef<HTMLDivElement | null>(null);
  const [focusMenuOpen, setFocusMenuOpen] = useState(false);
  React.useLayoutEffect(() => { setFocusMenuOpen(false); }, [compact, !!pop, pop?.id, step, activePoint, diagram]);
  React.useLayoutEffect(() => { if (focusMenuOpen) focusMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true }); }, [focusMenuOpen]);
  const closeFocusMenu = () => { setFocusMenuOpen(false); focusMenuButtonRef.current?.focus({ preventScroll: true }); };
  const [reading, setReading] = useState({ overflow: false, atEnd: false });
  // 切换讲解从头开始；同一讲解的实时更新和正文滚动不重置位置。
  React.useLayoutEffect(() => {
    if (compact && pop && popScrollRef.current) popScrollRef.current.scrollTop = 0;
  }, [compact, !!pop, pop?.id, step, activePoint, sessionId.current]);
  React.useLayoutEffect(() => {
    const scroll = compact && pop ? popScrollRef.current : null;
    if (!scroll) return;
    const update = () => {
      const overflow = scroll.scrollHeight > scroll.clientHeight + 1;
      const atEnd = overflow && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2;
      setReading(previous => previous.overflow === overflow && previous.atEnd === atEnd ? previous : { overflow, atEnd });
    };
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    for (const child of scroll.children) observer.observe(child);
    scroll.addEventListener("scroll", update, { passive: true });
    update();
    return () => { observer.disconnect(); scroll.removeEventListener("scroll", update); };
  }, [compact, !!pop, pop?.id, pop?.sel, lesson, step, activePoint]);
  const readFurther = () => {
    const scroll = popScrollRef.current;
    if (!scroll) return;
    // scroll 事件可能晚于下一次点击，操作应读取实际位置，不能依赖上次渲染的状态。
    const max = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    if (max <= 1) return;
    const next = scroll.scrollTop >= max - 2 ? 0 : Math.min(max, scroll.scrollTop + Math.max(40, scroll.clientHeight - 30));
    scroll.scrollTop = next;
    setReading({ overflow: true, atEnd: scroll.scrollTop >= max - 2 });
  };
  const tipRef = useRef<HTMLDivElement | null>(null);
  const edgeInfoRef = useRef<(id: string | null | undefined) => { tip: string } | null>(() => null);
  const zoomRef = useRef<HTMLDivElement | null>(null);
  const embedFs = useEmbedFullscreen();
  const tocFabRef = useRef<HTMLButtonElement | null>(null);
  const compactToolsRef = useRef<HTMLDivElement | null>(null);
  const [zoomPercent, setZoomPercent] = useState(100);
  const takeCameraControl = useCallback((preserveChipPress = false) => {
    if (!api) return;
    markEmbedTouched();
    if (!preserveChipPress) cancelModuleJump();
    deckVisitLesson.current = null;
    cancelCamera(api); switchingCamera.current = null; overviewFitted.current = true; preserveCamera.current = false;
    overviewShown.current = false; overviewPending.current = false;
    fullOverviewActive.current = false;
    if (manualCamera.current || scenePending.current) {
      manualCamera.current = false; restoreCamera.current = null; skipNextCamera.current = true;
    }
  }, [api, cancelModuleJump]);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!api || !wrap) return;
    const pointers = new Map<number, { x: number; y: number }>();
    const onCanvas = (target: EventTarget | null) => target instanceof Element && !!target.closest(".excalidraw");
    const takeControl = takeCameraControl;
    const down = (event: PointerEvent) => {
      if (!onCanvas(event.target)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    };
    const move = (event: PointerEvent) => {
      const start = pointers.get(event.pointerId);
      if (start && (event.clientX !== start.x || event.clientY !== start.y)) {
        takeControl(true);
        pointers.delete(event.pointerId);
      }
    };
    const up = (event: PointerEvent) => { pointers.delete(event.pointerId); };
    const wheel = (event: WheelEvent) => {
      if (!onCanvas(event.target)) return;
      // 嵌入模式和正式版一致：滚轮/双指平移画布，Ctrl/⌘+滚轮（触控板捏合）缩放。
      takeControl();
    };
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey || event.shiftKey) || !["Equal", "NumpadAdd", "Minus", "NumpadSubtract", "Digit0", "Numpad0"].includes(event.code)) return;
      const target = event.target;
      if (target instanceof Element && target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
      takeControl();
    };
    wrap.addEventListener("pointerdown", down, true); wrap.addEventListener("pointermove", move, true);
    wrap.addEventListener("pointerup", up, true); wrap.addEventListener("pointercancel", up, true);
    const gesture = () => takeControl();
    wrap.addEventListener("wheel", wheel, { capture: true, passive: true });
    document.addEventListener("gesturechange", gesture, true); window.addEventListener("keydown", key, true);
    return () => {
      wrap.removeEventListener("pointerdown", down, true); wrap.removeEventListener("pointermove", move, true);
      wrap.removeEventListener("pointerup", up, true); wrap.removeEventListener("pointercancel", up, true);
      wrap.removeEventListener("wheel", wheel, true);
      document.removeEventListener("gesturechange", gesture, true); window.removeEventListener("keydown", key, true);
    };
  }, [api, takeCameraControl]);
  const syncViewInsets = useCallback(() => {
    const wrap = wrapRef.current, wr = wrap?.getBoundingClientRect();
    if (!wrap || !wr) return;
    const card = popRef.current, pr = card?.getBoundingClientRect(), zr = hideChrome ? undefined : zoomRef.current?.getBoundingClientRect();
    const land = compact && wr.width > wr.height;
    const embedOverview = viewParams.embed && overviewStart && !pop;
    const safe = getComputedStyle(wrap);
    let left = compact ? Math.max(8, parseFloat(safe.paddingLeft)) : 0;
    if (land && pr) left = Math.max(left, card!.offsetLeft + card!.offsetWidth + 8);
    let bottom = 0;
    // 与 CSS 手机断点一致：缩放条在左上角，底部只留给目录/步骤条和 compact 讲解卡。
    const zoomOnTop = !hideChrome && window.matchMedia(COMPACT_QUERY).matches;
    if (compact) bottom = pr && !land ? wr.height - card!.offsetTop + 8 : 0;
    else if (!hideChrome) bottom = 72;
    const tools = hideChrome ? undefined : compactToolsRef.current?.getBoundingClientRect();
    if (compact && tools) wrap.style.setProperty("--compact-tools-width", `${tools.width}px`);
    if (zoomOnTop && zr) wrap.style.setProperty("--zoom-reserve", `${Math.round(zr.right - wr.left + 8)}px`);
    else wrap.style.removeProperty("--zoom-reserve");
    if (!compact) {
      // 步骤条视觉中心对齐画板视口中心；用对称 max-width 避开左下缩放条和右侧边距。
      // 以前只要缩放条右缘超过 200px（恢复加减按钮后经常如此），就会改在剩余空间里居中，看起来偏右。
      // 只有按视口中心摆放后宽度不够用时，才退回到剩余空间居中。
      const gap = 8;
      const leftBound = zr && !zoomOnTop ? Math.round(zr.right - wr.left + gap) : Math.max(8, parseFloat(safe.paddingLeft) || 8);
      const rightBound = Math.round(wr.width - Math.max(8, parseFloat(safe.paddingRight) || 8));
      const available = Math.max(0, rightBound - leftBound);
      const viewCenter = wr.width / 2;
      const maxCentered = Math.max(0, 2 * Math.min(viewCenter - leftBound, rightBound - viewCenter));
      const minCenteredBar = 160;
      if (maxCentered >= minCenteredBar) {
        wrap.style.setProperty("--pr-bar-left", "50%");
        wrap.style.setProperty("--pr-bar-max", `${Math.min(available, maxCentered)}px`);
      } else {
        wrap.style.setProperty("--pr-bar-left", `${(leftBound + rightBound) / 2}px`);
        wrap.style.setProperty("--pr-bar-max", `${available}px`);
      }
    } else {
      wrap.style.setProperty("--pr-bar-left", "50%");
      wrap.style.setProperty("--pr-bar-max", `${Math.max(0, wr.width - 16)}px`);
    }
    const tabs = diagramTabsRef.current?.getBoundingClientRect();
    const tabsBottom = tabs ? Math.max(0, tabs.bottom - wr.top + 12) : 0;
    if (wrap.style.getPropertyValue("--diagram-tabs-bottom") !== `${tabsBottom}px`) wrap.style.setProperty("--diagram-tabs-bottom", `${tabsBottom}px`);
    const zoomTop = zoomOnTop && zr ? Math.max(0, zr.bottom - wr.top + 12) : 0;
    let top = Math.max(tabsBottom, zoomTop, compact && tools ? tools.bottom - wr.top + 12 : 0);
    let right = compact ? Math.max(8, parseFloat(safe.paddingRight)) : 0;
    // PC/Pad 取景只由当前段决定：弹框占位是固定的一侧、固定的大小（横屏右侧留最大卡宽，竖屏底部留固定高度），
    // 不随弹框实际落在哪一侧或卡片高度而变，所以同一段取景无论何时进入、往返都得到同一个镜头。
    const portrait = wr.height > wr.width;
    // 预留条宽度跟浮层卡片一致（桌面 560、iPad 400，见 style.css .dl-pr-card）。
    const cardWidth = popCardRef.current?.offsetWidth || (wr.width > 1180 ? 560 : 400);
    // cameraViewport 已另加 SIDE_PAD(28)，这里加 10 使总右侧留白为 卡宽 + 38（14px 屏边 + 卡宽 + 24px 间距），避免重复叠加留白。
    const fixedRight = Math.min(Math.round(cardWidth), Math.round(wr.width * POPUP_MAX_VIEW_FRACTION)) + 10;
    const fixedBottom = Math.round(Math.min(360, wr.height * 0.36)) + 88;
    // 无卡片的总览/关闭状态不占用讲解条带；分段镜头仍用下面的固定 frameInsets。
    if (!compact && !embedOverview && pop && !overviewStart) {
      if (portrait) bottom = Math.max(bottom, fixedBottom);
      else right = fixedRight;
    }
    // 主动「看全图」按屏幕上实际可见的控件居中；不改变普通切步的稳定取景计划。
    if (fullOverviewActive.current) {
      const visibleRect = (el: Element | null | undefined) => {
        if (!el) return null;
        const r = el.getBoundingClientRect(), style = getComputedStyle(el);
        return r.width && r.height && style.display !== "none" && style.visibility !== "hidden"
          && r.right > wr.left && r.left < wr.right && r.bottom > wr.top && r.top < wr.bottom ? r : null;
      };
      left = right = top = bottom = 8;
      for (const el of [diagramTabsRef.current, hideChrome ? null : compactToolsRef.current]) {
        const r = visibleRect(el);
        if (r) top = Math.max(top, r.bottom - wr.top + 8);
      }
      const zoomBox = visibleRect(hideChrome ? null : zoomRef.current);
      if (zoomBox) {
        if ((zoomBox.top + zoomBox.bottom) / 2 < wr.top + wr.height / 2) top = Math.max(top, zoomBox.bottom - wr.top + 8);
        else bottom = Math.max(bottom, wr.bottom - zoomBox.top + 8);
      }
      const barBox = visibleRect(wrap.querySelector(".dl-pr-bar"));
      if (barBox) bottom = Math.max(bottom, wr.bottom - barBox.top + 8);
      for (const el of [tocRef.current, compact ? popRef.current : popCardRef.current]) {
        const r = visibleRect(el);
        if (!r) continue;
        const horizontal = Math.max(r.left - wr.left - left - 8, wr.right - right - r.right - 8);
        const vertical = Math.max(r.top - wr.top - top - 8, wr.bottom - bottom - r.bottom - 8);
        if (horizontal * (wr.height - top - bottom) >= vertical * (wr.width - left - right)) {
          if (r.left - wr.left - left >= wr.right - right - r.right) right = Math.max(right, wr.right - r.left + 8);
          else left = Math.max(left, r.right - wr.left + 8);
        } else if (r.top - wr.top - top >= wr.bottom - bottom - r.bottom) bottom = Math.max(bottom, wr.bottom - r.top + 8);
        else top = Math.max(top, r.bottom - wr.top + 8);
      }
    }
    const teachingBox = wrap.querySelector('.dl-teaching')?.getBoundingClientRect();
    const teachingBottom = teachingRun.current && teachingBox ? Math.max(0, wr.bottom - teachingBox.top + 12) : 0;
    const insets = { right, bottom: Math.max(bottom, teachingBottom), top, left };
    // compact 按实际卡片避让；PC/Pad 分段仍用固定占位，弹框位置变化不重排取景。
    popupFrameInsets.current = compact ? insets : portrait
      ? { right: 0, bottom: fixedBottom, top: Math.max(tabsBottom, zoomTop), left: 0 }
      : { right: fixedRight, bottom: 72, top: Math.max(tabsBottom, zoomTop), left: 0 };
    setViewInsets(insets);
    window.__dlViewInsets = insets;
    window.__dlFrameInsets = popupFrameInsets.current;
    if (card) card.inert = compact && drawerOpen;
  }, [compact, drawerOpen, overviewStart, pop]);
  // 在 renderStep 安排镜头之前测量当前卡片（切步后内容已提交）。
  React.useLayoutEffect(() => { syncViewInsets(); }, [syncViewInsets, lesson, step, activePoint, pop?.id, !!pop, diagram, viewTick, navTick, teachingTick, locale]);

  const cameraToRemember = useCallback(() => {
    if (!api) return null;
    const { scrollX, scrollY, zoom } = api.getAppState();
    return cameraForHistory(diagramRef.current, { scrollX, scrollY, zoom }, switchingCamera.current);
  }, [api]);
  const captureHistoryEntry = useCallback((): Nav => {
    const camera = cameraToRemember();
    if (camera) {
      cameras.current.set(diagramRef.current, camera);
      lectureCameras.current.set(`${stepRef.current}:${activePointRef.current ?? ""}:${diagramRef.current}`, camera);
    }
    const scrollTop = narrationScrollRef.current && !labelOnlyRef.current ? readerOffset(narrationScrollRef.current) : undefined;
    return {
      diagram: diagramRef.current,
      step: stepRef.current,
      point: activePointRef.current,
      camera,
      link: linkFocus,
      frame: pointFrameRef.current,
      ...(scrollTop !== undefined ? { scrollTop } : {}),
      ...(overviewStartRef.current ? { overview: true } : {}),
      ...(wrapRef.current ? { view: `${wrapRef.current.clientWidth}:${wrapRef.current.clientHeight}` } : {}),
    };
  }, [linkFocus, cameraToRemember]);
  const remember = useCallback(() => {
    if (!api || !lesson) return;
    history.current.push(captureHistoryEntry());
    if (history.current.length > 50) history.current.shift();
    forwardHistory.current = [];
  }, [api, lesson, captureHistoryEntry]);
  const selectDiagram = useCallback((id: string, started = performance.now()) => {
    if (id !== diagramRef.current) {
      if (api) cancelCamera(api);
      setFocusCleared(false);
      switchStarted.current = started;
      scenePending.current = !!sceneLessonRef.current && !hasDiagramScene(sceneLessonRef.current, id, fontStyleRef.current);
      diagramRef.current = id; setDiagram(id);
      if (tipRef.current) tipRef.current.hidden = true;
    }
  }, [api]);
  const manualDiagram = useCallback((id: string, started = performance.now()) => {
    if (id === diagramRef.current || !diagrams.some(d => d.id === id)) return;
    remember(); skipNextCamera.current = false;
    // 嵌入总览切图：保持总览，重新按收紧边距装下整张图，不跳到那张图的第一步（否则会走入口 0.6 镜头，宽图会被裁切）。
    if (overviewStartRef.current) {
      preserveCamera.current = false;
      manualCamera.current = false; restoreCamera.current = null;
      overviewFitted.current = false; overviewPending.current = false; overviewShown.current = false;
      switchingCamera.current = { diagram: id, camera: null };
      selectDiagram(id, started);
      setLinkFocus(null);
      setViewTick(value => value + 1);
      return;
    }
    markEmbedTouched();
    // 手动切图：当前讲解不在这张图上时，讲解跳到这张图的第一步，标题、计数和目录一起换
    // （2026-11-10 第一批）。
    const currentStep = lesson?.steps.find(item => item.id === stepRef.current);
    const currentPoint = activePointRef.current ? currentStep?.points?.find(item => item.id === activePointRef.current) : undefined;
    // 2026-11-10：回到这张图上次看过的步和子点；第一次来才是第一步。
    const entry = lesson && currentStep && stepDiagram(lesson, currentStep, currentPoint, elementDiagramIndex) !== id
      ? diagramEntryPosition(diagramPositionsFor(sessionId.current ?? lesson.title), lesson, elementDiagramIndex, id) : null;
    if (entry) {
      if (pop && narrationScrollRef.current && !labelOnlyRef.current) lectureScroll.current.set(`${stepRef.current}:${activePointRef.current ?? ""}:${diagramRef.current}`, readerOffset(narrationScrollRef.current));
      restoreNarrationScroll.current = { key: `${entry.step}:${entry.point ?? ""}:${id}`, top: lectureScroll.current.get(`${entry.step}:${entry.point ?? ""}:${id}`) ?? 0 };
      manualCamera.current = false; restoreCamera.current = null;
      switchingCamera.current = { diagram: id, camera: null };
      selectDiagram(id, started);
      setFocusCleared(false); setLinkFocus(null);
      stepRef.current = entry.step; activePointRef.current = entry.point;
      const viewKey = `${entry.step}:${entry.point ?? ""}:${id}`;
      if (!entry.remembered) for (const key of frameMemory.current.keys()) if (key.startsWith(`${entry.step}:${entry.point ?? ""}:`)) frameMemory.current.delete(key);
      setPointView({ key: viewKey, index: entry.remembered ? frameMemory.current.get(viewKey) ?? 0 : 0 });
      userNavigatedRef.current = true;
      setStep(entry.step); setActivePoint(entry.point); setNavTick(n => n + 1);
      setPop(previous => previous ? { id: null, refs: [], sel: 0 } : previous);
      return;
    }
    const key = `${stepRef.current}:${activePointRef.current ?? ""}:${id}`;
    if (pop && narrationScrollRef.current) {
      const fromKey = `${stepRef.current}:${activePointRef.current ?? ""}:${diagramRef.current}`;
      const top = labelOnlyRef.current ? lectureScroll.current.get(fromKey) ?? 0 : readerOffset(narrationScrollRef.current);
      if (!labelOnlyRef.current) lectureScroll.current.set(fromKey, top);
      restoreNarrationScroll.current = { key, top: lectureScroll.current.get(key) ?? top };
    }
    const saved = pop ? lectureCameras.current.get(key) : cameras.current.get(id);
    // First arrival during a lecture frames the current explanation. A return
    // restores this explanation's camera, not another chapter's view of the map.
    manualCamera.current = !pop || !!saved;
    restoreCamera.current = saved ?? null;
    switchingCamera.current = { diagram: id, camera: restoreCamera.current };
    selectDiagram(id, started);
    setLinkFocus(null);
    // Source/edge selections belong to the old scene; retain the lecture itself.
    setPop(previous => previous?.id ? { id: null, refs: [], sel: 0 } : previous);
  }, [diagrams, remember, selectDiagram, pop, lesson, elementDiagramIndex, diagramPositionsFor]);
  // 讲解位置真正落在当前图上时，记为这张图的位置。打开页面时默认落在的第 1 步（或 URL 参数启动定位）不算「看过」，
  // 即使后续课程流推送新版 lesson，也只在用户真正导航后才覆盖本地位置记忆。
  const userNavigatedRef = useRef(false);
  useEffect(() => {
    if (!lesson || navTick === 0 || !userNavigatedRef.current) return;
    const course = sessionId.current ?? lesson.title;
    const map = diagramPositionsFor(course);
    if (!recordDiagramPosition(map, lesson, elementDiagramIndex, { step, point: activePoint, diagram })) return;
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { /* storage may be unavailable */ }
    writeDiagramPositions(storage, course, map);
  }, [lesson, step, activePoint, diagram, elementDiagramIndex, diagramPositionsFor, navTick]);
  // 独立页通过 ?step= 深链打开后，后续用户导航用 replaceState 同步地址栏，保留其他 query / hash / history.state；
  // 干净 URL（未带 step）不主动写参数，避免改变普通刷新行为。
  useEffect(() => {
    if (viewParams.embed || viewParams.start === null || !lesson || !userNavigatedRef.current) return;
    syncDeepLinkUrl(window.location, window.history, lesson.steps, step, activePoint, overviewStart);
  }, [lesson, step, activePoint, overviewStart, navTick]);
  const applyHistoryEntry = useCallback((dest: Nav, started = performance.now()) => {
    if (!lesson || !api) return;
    closeTerm();
    setNodeFilter(null);
    const view = wrapRef.current ? `${wrapRef.current.clientWidth}:${wrapRef.current.clientHeight}` : "";
    const staleOverview = !!(dest.overview && dest.view && dest.view !== view);
    const key = `${dest.step}:${dest.point ?? ""}:${dest.diagram}`;
    restoreNarrationScroll.current = { key, top: dest.scrollTop ?? lectureScroll.current.get(key) ?? 0 };
    manualCamera.current = !staleOverview; restoreCamera.current = staleOverview ? null : dest.camera; skipNextCamera.current = false;
    switchingCamera.current = { diagram: dest.diagram, camera: staleOverview ? null : dest.camera };
    selectDiagram(dest.diagram, started);
    setFocusCleared(false);
    stepRef.current = dest.step; activePointRef.current = dest.point;
    setPointView({ key, index: dest.frame });
    userNavigatedRef.current = true;
    setStep(dest.step); setActivePoint(dest.point); setLinkFocus(dest.link); setNavTick(n => n + 1);
    if (dest.overview) {
      overviewStartRef.current = true;
      setOverviewStart(true);
      setPop(null);
      embedViewTouched.current = false;
      if (staleOverview) {
        overviewFitted.current = false; overviewShown.current = false; overviewPending.current = false;
      }
    } else {
      leaveOverview();
      setPop({ id: null, refs: [], sel: 0 });
    }
  }, [lesson, api, selectDiagram, closeTerm]);
  const back = useCallback((started = performance.now()) => {
    if (!lesson || !api) return;
    const dest = history.current.pop();
    if (!dest) return;
    forwardHistory.current.push(captureHistoryEntry());
    if (forwardHistory.current.length > 50) forwardHistory.current.shift();
    applyHistoryEntry(dest, started);
  }, [lesson, api, captureHistoryEntry, applyHistoryEntry]);
  const forward = useCallback((started = performance.now()) => {
    if (!lesson || !api) return;
    const dest = forwardHistory.current.pop();
    if (!dest) return;
    history.current.push(captureHistoryEntry());
    if (history.current.length > 50) history.current.shift();
    applyHistoryEntry(dest, started);
  }, [lesson, api, captureHistoryEntry, applyHistoryEntry]);

  useEffect(() => { stepRef.current = step; }, [step]);

  useEffect(() => {
    applyThemeAttr(theme);
  }, [theme]);

  // 未手动选择时，跟随系统深浅色
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (themeManual.current) return;
      setTheme(mq.matches ? "dark" : "light");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      themeManual.current = true;
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const changeFontStyle = useCallback((next: CanvasFontStyle) => {
    writeCanvasFont(next);
    if (next === fontStyleRef.current) return;
    fontStyleRef.current = next;
    cancelOtherSceneFontWaits(next);
    if (lessonRef.current && renderedLesson.current) skipNextFontFlash.current = true;
    setFontStyle(next);
  }, []);

  useEffect(() => onSceneFontsLoaded(loadedStyle => {
    if (loadedStyle === fontStyleRef.current && lessonRef.current) {
      skipNextFontFlash.current = true;
      setSceneTick(n => n + 1);
    }
  }), []);

  // 即使重访同一景，旧测量也不能领取新导航的避让名额。
  const cameraNavigation = React.useMemo(() => ({}), [
    lesson, pointFrameKey, navTick, viewTick, compact, compactPopOpen, linkFocus, focusCleared, teachingTick, overviewStart,
  ]);
  React.useLayoutEffect(() => api ? () => cancelCamera(api) : undefined, [api, diagram, lesson]);
  React.useLayoutEffect(() => {
    if (!api) return;
    if (!lesson || !sceneLesson) {
      api.updateScene({ elements: [] });
      return;
    }
    if (!hasDiagramScene(sceneLesson, diagram, fontStyle)) {
      if (lessonRef.current === lesson && diagramRef.current === diagram) scenePending.current = true;
      let active = true;
      void prepareDiagramScene(sceneLesson, diagram, fontStyle).then(() => { if (active) setSceneTick(n => n + 1); });
      return () => { active = false; };
    }
    if (lessonRef.current === lesson && diagramRef.current === diagram) scenePending.current = false;
    const presentation = teachingRun.current;
    if (presentation && !presentation.signal.aborted) {
      const { frame } = presentation;
      const current = () => teachingRun.current === presentation && !presentation.signal.aborted;
      let restarting = false;
      const stop = renderStep(api, sceneLesson, step, {
        navigation: cameraNavigation, diagramId: diagram, fontStyle, animate: false, camera: !presentation.finished,
        focusOverride: frame.focus, forceHighlight: true,
        semanticFrames: [frame], pointFrame: 0, routeEdgeIds: frame.demo.map(hop => hop.edge),
        onCameraDone: completed => {
          if (!current() || presentation.finished || restarting) return;
          if (!completed) { presentation.fail(new Error('Framing interrupted')); return; }
          const elements = new Map(api.getSceneElements().map(element => [element.id, element]));
          const tracks: MotionTrack[] = frame.demo.flatMap((hop, index) => {
            const element = elements.get(hop.edge);
            if (!element || !('points' in element)) return [];
            const path = edgePath(element);
            return pathLength(path) > 0 ? [{ path,
              ...(hop.reverse !== undefined ? { reverse: hop.reverse } : {}),
              ...(hop.direction !== undefined ? { direction: hop.direction } : {}),
              color: element.strokeColor, style: motionStyleForEdge(semanticStroke(element), semanticStrokeStyle(element)),
              delay: index * 0.7, duration: 0.6 }] : [];
          });
          const done = () => { if (current()) { presentation.finished = true; presentation.finish(); } };
          if (tracks.length && motionLayer.current) motionLayer.current.play(tracks, { onDone: done });
          else done();
        },
      });
      presentation.stop = stop;
      return () => {
        restarting = teachingRun.current === presentation && !presentation.signal.aborted;
        stop();
        motionLayer.current?.stop();
      };
    }
    // 首屏可读总览；之后切步镜头移到该步 + 高亮（全部元素始终可见）
    const preserve = preserveCamera.current || skipNextCamera.current;
    const skipFlash = skipNextFontFlash.current;
    skipNextCamera.current = false;
    skipNextFontFlash.current = false;
    const lessonKey = lesson.title;
    if (overviewLessonKey.current !== lessonKey) {
      overviewLessonKey.current = lessonKey;
      if (!preserve) overviewFitted.current = false;
    }
    if (preserve && !overviewPending.current) overviewFitted.current = true;
    const point = activePoint
      ? lesson.steps.find((x) => x.id === step)?.points?.find((p) => p.id === activePoint)
      : undefined;
    const currentStep = lesson.steps.find(item => item.id === step);
    const semanticFrames = point ? point.frames : currentStep?.frames;
    const at = `${step}:${point?.id ?? ""}`;
    const link = linkFocus && linkFocus.at === at ? linkFocus : null;
    const useFrames = !overviewStart && !compact && !link && !focusCleared && (!!semanticFrames?.length || !!point && !isOverviewPoint(point));
    const pendingJump = moduleJump.current;
    const jump = pendingJump && link?.jumpId !== undefined && pendingJump.id === link.jumpId && pendingJump.at === at ? pendingJump : null;
    const frameViewport = !compact ? `${wrapRef.current?.clientWidth}:${wrapRef.current?.clientHeight}` : "";
    const cameraKeyFor = (frame: number) => `${at}:F${frame}:${frameViewport}${link ? `:L${link.n}` : ""}${multi ? `:${diagram}` : ""}:${navTick}:${compact}:${compactPopOpen}:${viewTick}`;
    const cameraKey = cameraKeyFor(pointFrameIndex);
    const manual = manualCamera.current, savedCamera = restoreCamera.current;
    const fullOverview = fullOverviewRequested.current;
    fullOverviewRequested.current = false;
    manualCamera.current = false; restoreCamera.current = null;
    const pendingCamera = switchingCamera.current;
    // 首屏总览还没真正取到（视口无尺寸、或被紧接着的实时更新打断）时，原位重绘也继续取首屏，
    // 不把它记成已取景；此时镜头还没放过，取景不算抢镜头。
    let fitOverview = (!preserve || (overviewPending.current && !manual)) && (manual ? !savedCamera : !overviewFitted.current);
    // 总览中视口或 compact 变了：重新按整图取景，不要走第一步的入口镜头（会裁切大图）。
    if (overviewStart && !preserve && !manual && lastCameraStep.current !== cameraKey) {
      fitOverview = true; overviewFitted.current = false;
    }
    if (fitOverview) { lastCameraStep.current = cameraKey; overviewPending.current = true; lastOverviewFull.current = fullOverview; }
    // 只有步号/子要点真的变了才移镜头（同步重渲染/SSE 刷新不抢镜头）
    const camera = !preserve && !manual && !fitOverview && (lastCameraStep.current !== cameraKey || !!jump && !jump.gate.cameraDone);
    if (camera && fullOverviewActive.current) { fullOverviewActive.current = false; syncViewInsets(); }
    if (!manual && (camera || fitOverview) && pendingCamera?.diagram === diagram) pendingCamera.camera = null;
    const cameraMarker = !preserve && pendingCamera?.diagram === diagram && (manual || camera || fitOverview) ? pendingCamera : null;
    lastCameraStep.current = cameraKey;
    if (overviewStart && manual && savedCamera) overviewShown.current = true;
    else if (camera || (!preserve && manual && !fitOverview)) overviewShown.current = false;
    const panTo = clickPan.current ?? undefined;
    clickPan.current = null;
    // 新增 ID 只交给对应课程的第一次绘制；导航或视口重绘不会重复播放。
    const pending = pendingAppear.current;
    // 首屏总览还没取到时这次要先取景：新增元素直接画出、不走渐入（渐入路径不调度镜头）。
    const appearIds = pending?.lesson === lesson && preserve && !fitOverview ? pending.ids : undefined;
    if (pending?.lesson === lesson) pendingAppear.current = null;
    const framingPending = camera ? (() => { const st = api.getAppState(); return { camKey: `${st.scrollX}|${st.scrollY}|${Number(st.zoom.value)}` }; })() : null;
    framingPendingRef.current = framingPending;
    const stop = renderStep(api, sceneLesson, step, {
      navigation: cameraNavigation,
      diagramId: diagram,
      fontStyle,
      animate: !preserve && !skipFlash && !jump?.gate.flashDone,
      appearIds,
      fitOverview,
      animateOverview: manual && fitOverview,
      // compact 总览装下卡片、控件外的整张图；PC/Pad 和嵌入模式沿用各自的现有规则。
      overviewMinZoom: fullOverview || viewParams.embed || compact ? 0.01 : 0.6,
      overviewCenter: fullOverview || viewParams.embed || compact,
      overviewPad: fullOverview || compact || viewParams.embed && overviewStart ? EMBED_OVERVIEW_PAD : undefined,
      fitToViewport: compact,
      // 电脑/平板整步优先保证 20px 标签显示为至少 12 CSS px。
      // 子点同样有可读下限：装不下时从第一个交接取景，不再缩到全图（批次 1 去掉 10% 兜底）。
      cameraMinZoom: !compact && !fullOverview && !link ? 0.6 : undefined,
      restoreCamera: !preserve && manual ? savedCamera ?? undefined : undefined,
      camera,
      onCameraTarget: cameraMarker ? target => { if (switchingCamera.current === cameraMarker) cameraMarker.camera = target; } : undefined,
      onCameraDone: cameraMarker || jump || framingPending ? completed => {
        if (framingPending && framingPendingRef.current === framingPending) framingPendingRef.current = null;
        if (completed && cameraMarker && switchingCamera.current === cameraMarker) switchingCamera.current = null;
        if (completed && jump && moduleJump.current === jump) jump.gate.completeCamera();
      } : undefined,
      onFlashDone: jump ? completed => { if (completed && moduleJump.current === jump) jump.gate.completeFlash(); } : undefined,
      onFitted: () => { overviewFitted.current = true; overviewShown.current = true; overviewPending.current = false; },
      focusOverride: overviewStart || focusCleared ? [] : link ? link.ids : point && point.focus.length > 0 ? point.focus : undefined,
      focusTitleId: link?.titleId,
      readableTarget: link?.objectFocus,
      routeEdgeIds: point?.demo?.map(hop => hop.edge),
      semanticFrames,
      pointFrame: useFrames && !link ? pointFrameIndex : undefined,
      frameInsets: !compact ? popupFrameInsets.current : undefined,
      onPointFrames: useFrames && !link && planOwner ? frames => {
        const index = Math.min(pointFrameIndex, Math.max(0, frames.length - 1));
        if (index !== pointFrameIndex) {
          // The renderer already uses the clamped frame. Update UI/history without
          // restarting that animation or taking the camera during a live update.
          setPointView({ key: pointFrameKey, index });
          pointFrameRef.current = index;
          if (lastCameraStep.current === cameraKey) lastCameraStep.current = cameraKeyFor(index);
        }
        setPointPlan(previous => previous?.owner === planOwner && JSON.stringify(previous.frames) === JSON.stringify(frames)
          ? previous : { owner: planOwner, frames });
      } : undefined,
      forceHighlight: !focusCleared && !!link?.forceHighlight,
      panTo: camera ? panTo : undefined,
    });
    renderedLesson.current = true;
    renderedCourse.current = lesson;
    renderedSessionId.current = lessonSessions.current.get(lesson) ?? null;
    const w = window;
    w.__dlDiag = { current: diagram, list: diagrams, lastSwitchMs: switchStarted.current === null ? w.__dlDiag?.lastSwitchMs ?? 0 : performance.now() - switchStarted.current };
    switchStarted.current = null;
    return stop;
  }, [api, lesson, sceneLesson, step, activePoint, linkFocus, focusCleared, diagram, navTick, multi, diagrams, compact, compactPopOpen, viewTick, sceneTick, semanticLines, fontStyle, pointFrameKey, teachingTick, overviewStart, cameraNavigation, planOwner]);
  const flowPopOpen = !!pop, flowPopId = pop?.id;
  const frameFocus = pointFrameList[shownPointFrame]?.focus;
  // 底部横条是进度指示：高亮项留在原位，切步时只有超出可视区才做最小滚动（09:33）。
  // 进出筛选时胶囊会挤窄横条，横条宽度变化后也重新检查一次当前步是否还露在外面。
  const filterKey = activeFilter ? `${activeFilter.id}:${activeFilter.stops.length}` : "";
  React.useLayoutEffect(() => {
    const dots = popBarRef.current?.querySelector<HTMLElement>(".dl-pr-dots");
    if (!dots) return;
    const reveal = () => {
      const on = dots.querySelector<HTMLElement>(".dl-pr-dot.on");
      if (!on) return;
      const left = on.offsetLeft - dots.offsetLeft, right = left + on.offsetWidth, pad = 4;
      let target: number | null = null;
      if (left - pad < dots.scrollLeft) target = Math.max(0, left - pad);
      else if (right + pad > dots.scrollLeft + dots.clientWidth) target = right + pad - dots.clientWidth;
      if (target === null) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      dots.scrollTo({ left: target, behavior: reduce ? "auto" : "smooth" });
    };
    reveal();
    let width = dots.clientWidth;
    const ro = new ResizeObserver(() => { if (dots.clientWidth !== width) { width = dots.clientWidth; reveal(); } });
    ro.observe(dots);
    return () => ro.disconnect();
  }, [step, !!lesson, filterKey]);
  useEffect(() => {
    const layer = edgeFlow.current;
    if (!api || !layer) return;
    const cur = lesson?.steps.find(item => item.id === step);
    const point = activePoint ? cur?.points?.find(item => item.id === activePoint) : null;
    const focus = focusCleared || overviewStart ? [] : linkFocus?.at === `${step}:${activePoint ?? ""}` ? linkFocus.ids : frameFocus;
    layer.set(teachingRun.current ? [] : flowEdgeIds(lesson, flowPopOpen ? flowPopId ?? null : undefined, cur, point, diagram, focus));
    layer.sync(api.getSceneElements() as never, api.getAppState() as never);
  }, [api, lesson, flowPopOpen, flowPopId, step, activePoint, diagram, sceneTick, theme, fontStyle, frameFocus, linkFocus, focusCleared, overviewStart, teachingTick]);
  useEffect(() => { breatheOn.current = flowPopOpen; breathePick.current = flowPopId ?? null; applyBreathe(); }, [applyBreathe, flowPopOpen, flowPopId]);

  // 高亮描边按主题取色；「调暗其他部分」已删除（2026-11-10）。
  useEffect(() => {
    if (api) setSceneTheme(api, theme === "dark" ? "dark" : "light");
  }, [api, theme]);

  // 浮层目录关闭即卸载，滚动位置随之丢失；重新打开时必须再定位到当前条目。
  useEffect(() => {
    if (!popTocOpen) revealedToc.current = null;
  }, [popTocOpen]);

  // New reading selections reveal the current row once; reopening preserves browsing.
  useEffect(() => {
    const key = `${sessionId.current}:${step}:${activePoint ?? ""}:${lesson?.steps.length}`;
    if (revealedToc.current === key) return;
    const box = cardsRef.current;
    if (!box) return;
    const raf = requestAnimationFrame(() => {
      const card = activeCardRef.current;
      if (!card || box.clientHeight === 0) return;
      revealedToc.current = key;
      const boxRect = box.getBoundingClientRect(), cardRect = card.getBoundingClientRect();
      if (cardRect.top >= boxRect.top && cardRect.bottom <= boxRect.bottom) return;
      const cardTop = cardRect.top - boxRect.top + box.scrollTop;
      const target = cardTop - (box.clientHeight - cardRect.height) / 2;
      box.scrollTo({ top: Math.max(0, Math.min(box.scrollHeight - box.clientHeight, target)), behavior: "auto" });
    });
    return () => cancelAnimationFrame(raf);
  }, [step, activePoint, lesson?.steps.length, compact, drawerOpen, popTocOpen]);

  // 监听内容推送；只更新画布与步骤卡，绝不调用 /api/chat
  useEffect(() => {
    let closed = false;
    let request = 0;
    const pinned = new URLSearchParams(window.location.search).get("session");
    const applySession = async (isCurrent = () => true, pushed?: CourseSession & { ok: true; courseRevision: string }): Promise<LocalRefreshResult> => {
      const version = ++request;
      const isFresh = () => !closed && version === request && isCurrent();
      let readingResponse = true;
      try {
        // ?session=<id> 只读查看指定会话（不切换后端 current 指针）
        const data = pushed ?? await (async () => {
          const res = await fetch((CLOUD_MODE ? pinned !== null : !!pinned) ? `/api/session/current?session=${encodeURIComponent(pinned!)}` : "/api/session/current");
          if (!res.ok) return { transportFailure: res.status >= 500 || res.status === 408 || res.status === 429 ? "retry" : "invalid" };
          return res.json();
        })();
        readingResponse = false;
        if (!isFresh()) return { status: "stale" };
        if (data.transportFailure) return { status: data.transportFailure };
        if (!data.ok || !data.lesson) return { status: "invalid" };
        if (data.lessonError) { console.warn("[Turing] Session validation failed. Keeping the previous version:", data.lessonError); return { status: "invalid" }; }
        // The local stream includes invalidations for other sessions. An unchanged
        // applied course must not interrupt a transient lecture or replace its scene.
        if (!CLOUD_MODE && lessonRef.current && sessionId.current === data.sessionId &&
            typeof data.courseRevision === "string" && data.courseRevision === sessionRevision.current) {
          return { status: "applied", revision: { sessionId: data.sessionId, updatedAt: data.updatedAt } };
        }
        const next = validateLesson(data.lesson);
        hydrateLayouts(next, data.layouts);
        const initialPosition = livePosition(lessonRef.current, next, { step: stepRef.current, point: activePointRef.current, diagram: diagramRef.current });
        // 首屏只准备当前图，其他图在浏览器空闲时逐张准备。
        const preparedStyle = fontStyleRef.current;
        await prepareDiagramScenes(next, initialPosition.diagram, preparedStyle);
        if (!isFresh()) return { status: "stale" };
        if (fontStyleRef.current !== preparedStyle) {
          await prepareDiagramScenes(next, initialPosition.diagram, fontStyleRef.current);
          if (!isFresh()) return { status: "stale" };
        }
        // 别让同一会话的实时替换打断刚点的标签跳转；只保留最新请求。
        while (moduleJump.current && sessionId.current === data.sessionId) {
          const current = () => moduleJump.current?.gate ?? null;
          const stillCurrent = () => isFresh() && sessionId.current === data.sessionId;
          if (!(await waitForModuleJumps(current, stillCurrent)) || !stillCurrent()) return { status: "stale" };
          if (!moduleJump.current || moduleJump.current.gate.done) break;
        }
        const previous = lessonRef.current;
        const position = livePosition(previous, next, { step: stepRef.current, point: activePointRef.current, diagram: diagramRef.current });
        scenePending.current = !hasDiagramScene(next, position.diagram, fontStyleRef.current);
        // SSE 与云端更新共用：已有画面直接换内容，连标题或 current 改变也不重新取景。
        preserveCamera.current = !!previous && renderedLesson.current;
        const sameSession = sessionId.current === data.sessionId;
        if (!sameSession || position.step !== stepRef.current || position.point !== activePointRef.current || position.diagram !== diagramRef.current) setFocusCleared(false);
        const pending = pendingAppear.current;
        const added = preserveCamera.current
          ? liveAppearIds(previous, next, { previousSessionId: sessionId.current, sessionId: data.sessionId, renderedSessionId: renderedSessionId.current }, pending?.lesson === previous ? pending.ids : undefined)
          : undefined;
        pendingAppear.current = added ? { lesson: next, ids: added } : null;
        if (typeof data.sessionId === "string") lessonSessions.current.set(next, data.sessionId);
        sessionRevision.current = typeof data.courseRevision === "string" && data.courseRevision ? data.courseRevision : null;
        lessonRef.current = next;
        setLesson(next);
        if (!sameSession) {
          setNodeFilter(null); // 换了会话：上一份内容里的筛选不能带过来
          cancelModuleJump();
          sessionId.current = data.sessionId;
          cameras.current.clear(); lectureCameras.current.clear(); lectureScroll.current.clear(); restoreNarrationScroll.current = null; frameMemory.current.clear(); history.current = []; forwardHistory.current = []; setPointView({ key: "", index: 0 });
          switchingCamera.current = null; manualCamera.current = false; restoreCamera.current = null; skipNextCamera.current = false;
          if (previous) setLinkFocus(null);
        }
        const knownElements = new Set([...next.nodes, ...next.edges, ...(next.groups || [])].map(e => e.id));
        setPop(p => {
          if (!p?.id) return p;
          if (!knownElements.has(p.id)) return null;
          const isEdge = next.edges.some(e => e.id === p.id);
          const refs = isEdge ? findRefs(next, p.id) : nodeStops(next, findRefs(next, p.id)), selected = p.refs[p.sel];
          const index = selected ? refs.findIndex(r => r.stepId === selected.stepId && r.pointId === selected.pointId) : -1;
          return { ...p, refs, sel: index < 0 ? Math.min(p.sel, Math.max(0, refs.length - 1)) : index };
        });
        diagramRef.current = position.diagram;
        setDiagram(position.diagram);
        const knownDiagrams = new Set(lessonDiagrams(next).map(d => d.id));
        for (const id of cameras.current.keys()) if (!knownDiagrams.has(id)) cameras.current.delete(id);
        const validNav = (h: Nav) => knownDiagrams.has(h.diagram) && next.steps.some(s => s.id === h.step && (!h.point || s.points?.some(p => p.id === h.point)));
        history.current = history.current.filter(validNav);
        forwardHistory.current = forwardHistory.current.filter(validNav);
        stepRef.current = position.step; activePointRef.current = position.point;
        setStep(position.step); setActivePoint(position.point);
        return { status: "applied", revision: { sessionId: data.sessionId, updatedAt: data.updatedAt } };
      } catch (error) {
        if (!isFresh()) return { status: "stale" };
        // Retry transport failures, but do not repeatedly parse/prepare an invalid course.
        return { status: readingResponse && !(error instanceof SyntaxError) ? "retry" : "invalid" };
      }
    };
    if (STREAM_MODE) {
      // demo.turing.cztcode.com 显示打包的自讲解，不连发布端；API 仍按原路径工作。
      if (pageContentForHost(window.location.hostname).kind === "static") {
        let loadSeq = 0;
        let activeLang: Locale | null = null;
        const loadStatic = (lang: Locale) => {
          if (lang === activeLang) return;
          const seq = ++loadSeq;
          const promise: Promise<{ session: CourseSession; loadedLang: Locale }> = lang === "en"
            ? import("./static/turing-self.en.json")
              .then(mod => ({ session: mod.default as CourseSession, loadedLang: "en" as Locale }))
              .catch(() => ({ session: turingSelfSession as CourseSession, loadedLang: "zh" as Locale }))
            : Promise.resolve({ session: turingSelfSession as CourseSession, loadedLang: "zh" as Locale });
          void promise.then(async ({ session: staticSession, loadedLang }) => {
            if (closed || seq !== loadSeq) return;
            const result = await applySession(() => !closed && seq === loadSeq, {
              ok: true,
              ...staticSession,
              courseRevision: `static:${staticSession.sessionId}:${loadedLang}`,
            });
            if (!closed && seq === loadSeq) {
              activeLang = result.status === "applied" && loadedLang === lang ? lang : null;
            }
          });
        };
        applyStaticLocaleRef.current = loadStatic;
        loadStatic(localeRef.current);
        return () => { closed = true; applyStaticLocaleRef.current = null; cancelModuleJump(); };
      }
      const viewer = startCourseStreamViewer({
        streamId: new URLSearchParams(window.location.search).get("stream") ?? "default",
        hasCourse: () => lessonRef.current !== null,
        onSession: async (data, current) => {
          const result = await applySession(current, data);
          if (result.status !== "applied") return result;
          const expected = lessonRef.current, until = performance.now() + 10000;
          // Queue actions only after React committed the new diagram, not merely setState.
          while (!closed && current() && renderedCourse.current !== expected) {
            if (performance.now() >= until) return { status: "retry" };
            await new Promise(resolve => setTimeout(resolve, 16));
          }
          return !closed && current() ? result : { status: "stale" };
        },
        onAction: (action, metadata) => teaching.current?.receive(JSON.stringify(action), metadata),
        onCancel: reason => teaching.current?.cancel(reason),
        onStatus: setStreamStatus,
        onScopeChange: scope => {
          readerScope.current = scope; clearReaderTimers(); setPointPlan(null);
          request++; teaching.current?.cancel("scope-changed"); cancelModuleJump();
          lessonRef.current = null; renderedCourse.current = null; sessionId.current = null;
          sessionRevision.current = null; setLesson(null); setPop(null); setLinkFocus(null);
        },
      });
      streamViewer.current = viewer;
      return () => { closed = true; cancelModuleJump(); viewer.stop(); if (streamViewer.current === viewer) streamViewer.current = null; };
    }
    // 构建常量让 cloud 产物直接裁掉 EventSource 分支。
    if (CLOUD_MODE) {
      const live = { rev: "", checks: 0, applied: 0, lastApplyMs: 0 };
      window.__dlLive = live;
      const stop = startCloudPolling(async () => {
        const result = await applySession();
        return result.status === "applied" ? result.revision : undefined;
      }, { session: pinned, live });
      return () => { closed = true; cancelModuleJump(); stop(); };
    }
    const stop = startLocalEvents(applySession, {
      onTeachingAction: raw => teaching.current?.receive(raw),
      onDisconnect: () => teaching.current?.cancel("disconnected"),
    });
    return () => {
      closed = true;
      cancelModuleJump();
      stop();
    };
  }, [cancelModuleJump, clearReaderTimers]);

  useEffect(() => {
    applyStaticLocaleRef.current?.(locale);
  }, [locale]);

  useEffect(() => {
    if (!sceneLesson) return;
    const remaining = lessonDiagrams(sceneLesson).map(d => d.id).filter(id => id !== diagramRef.current);
    let stopped = false, timer = 0, idle = 0;
    const schedule = () => {
      if (stopped || !remaining.length) return;
      timer = window.setTimeout(() => {
        const run = () => {
          if (stopped) return;
          const id = remaining.shift();
          if (id) void prepareDiagramScene(sceneLesson, id, fontStyle).finally(schedule);
        };
        if (window.requestIdleCallback) idle = window.requestIdleCallback(run, { timeout: 2000 });
        else run();
      }, 250);
    };
    schedule();
    return () => { stopped = true; clearTimeout(timer); if (idle && window.cancelIdleCallback) window.cancelIdleCallback(idle); };
  }, [sceneLesson, fontStyle]);

  // 讲解跟着图走：目标步/子点的图示在另一张图时自动切过去（2026-11-10 第一批）。
  const pickPoint = useCallback((stepId: number, pointId: string | null, retainFrame = false, keepBox = false) => {
    if (!lesson) return;
    const targetStep = lesson.steps.find(item => item.id === stepId);
    const targetPoint = pointId ? targetStep?.points?.find(item => item.id === pointId) : undefined;
    if (!targetStep || (pointId !== null && !targetPoint)) return;
    markEmbedTouched();
    setFocusCleared(false);
    setDrawerOpen(false);
    popInsetSide.current = defaultPopSide(); popPlacementKey.current = null;
    remember();
    leaveOverview();
    manualCamera.current = false; restoreCamera.current = null; switchingCamera.current = null; skipNextCamera.current = false;
    const targetDiagram = stepDiagram(lesson, targetStep, targetPoint, elementDiagramIndex);
    // 筛选中选中的是框：本步内换子点（↑↓ 键、卡片 ↑/↓ 按钮、竖排圆点、在卡片上滚动）都走这一处——卡片仍是这个框的，
    // 镜头只在框出屏时平移把它拉回来，不飞去新子点的取景；否则框被移出屏外，卡片按框定位就一直藏着（11-12 10:43 / 17:22）。
    // 换到别的图会清掉框的卡片，照常取景；换步（筛选的 ←→）由 showStop 自己取景。
    // 必须在下面换图（selectDiagram 会同步改 diagramRef）之前判断。
    // 只有保留筛选的调用方显式传 keepBox：目录等会退出筛选的路径调用时 ref 里还是上一帧的筛选和框，不能沿用。
    if (keepBox && activeFilterRef.current && popIdRef.current && stepId === stepRef.current && targetDiagram === diagramRef.current) clickPan.current = [popIdRef.current];
    if (targetDiagram !== diagramRef.current && diagrams.some(item => item.id === targetDiagram)) {
      setLinkFocus(null);
      setPop(previous => previous?.id ? { id: null, refs: [], sel: 0 } : previous);
      selectDiagram(targetDiagram);
    }
    stepRef.current = stepId; activePointRef.current = pointId;
    if (!retainFrame) {
      restoreNarrationScroll.current = null;
      for (const key of frameMemory.current.keys()) if (key.startsWith(`${stepId}:${pointId ?? ""}:`)) frameMemory.current.delete(key);
      for (const key of lectureCameras.current.keys()) if (key.startsWith(`${stepId}:${pointId ?? ""}:`)) lectureCameras.current.delete(key);
      setPointView({ key: `${stepId}:${pointId ?? ""}:${diagramRef.current}`, index: 0 });
    }
    setStep(stepId); setActivePoint(pointId);
    setLinkFocus(null);
    if (!applyingEmbedStart.current) userNavigatedRef.current = true;
    setNavTick(n => n + 1);
  }, [lesson, remember, diagrams, elementDiagramIndex, selectDiagram]);
  // 方向键、目录和上下步按钮都打开当前讲解。
  const openCard = useCallback(() => {
    if (overviewStartRef.current) remember();
    leaveOverview();
    if (!pop) {
      const key = `${stepRef.current}:${activePointRef.current ?? ""}:${diagramRef.current}`;
      restoreNarrationScroll.current = { key, top: lectureScroll.current.get(key) ?? 0 };
    }
    setFocusCleared(false);
    setPop((p) => (p && p.id === null ? (p.sel === 0 ? p : { ...p, sel: 0 }) : { id: null, refs: [], sel: 0 }));
  }, [pop, remember]);
  // 有课程就默认打开当前步（首次为第 1 步或恢复的位置）的讲解；每个会话只自动打开一次，用户关掉后不再弹出。
  const autoOpenedSession = useRef<string | null>(null);
  useEffect(() => {
    if (!lesson || !lesson.steps.length) return;
    const key = sessionId.current ?? lesson.title;
    if (autoOpenedSession.current === key) return;
    // 无尺寸（iframe 初始 0×0）或窄屏不自动打开，也先不记账：尺寸到位后再打开一次。
    // 嵌入模式始终用桌面布局，不再靠 compact 判断 0×0。
    if (compact || !hasViewportSize()) return;
    // ?step=0：保持整图总览，不自动弹出第 1 步讲解卡，也不把当前位置落到第 1 步。
    if (viewParams.start?.step === 0) { autoOpenedSession.current = key; return; }
    autoOpenedSession.current = key;
    if (!pop) openCard();
  }, [lesson, compact, pop, openCard]);
  const pickPointRef = useRef(pickPoint);
  pickPointRef.current = pickPoint;
  const pickFromToc = useCallback((stepId: number, pointId: string | null) => {
    setNodeFilter(null);
    const reopening = !pop && stepRef.current === stepId && activePointRef.current === pointId;
    if (reopening) {
      const key = `${stepId}:${pointId ?? ""}:${diagramRef.current}`;
      restoreNarrationScroll.current = { key, top: lectureScroll.current.get(key) ?? 0 };
    }
    pickPointRef.current(stepId, pointId, reopening); openCard();
  }, [openCard, pop]);
  const pickFromTocRef = useRef(pickFromToc);
  pickFromTocRef.current = pickFromToc;
  // ?step=N&point=M（嵌入模式默认第 1 步第 1 个子点）：内容第一次到位、视口有尺寸（iframe 初始 0×0 时等尺寸到位）后
  // 按读者点目录的同一条路径点开一次。只做一次：之后的实时更新沿用读者当前位置，不把人拉回来。
  // 「有尺寸」按视口宽高都大于 0 判断，不用 compact：桌面上矮的 iframe（如 1280×480）也算 compact，但照样要点开。
  const startApplied = useRef(viewParams.start === null);
  // 定位前一直跟着视口：有尺寸后又被宿主收起成 0×0，也要等再次展开。
  const [sized, setSized] = useState(hasViewportSize);
  useEffect(() => {
    if (startApplied.current) return;
    const check = () => setSized(hasViewportSize());
    window.addEventListener("resize", check);
    check();
    return () => window.removeEventListener("resize", check);
  }, []);
  useEffect(() => {
    if (startApplied.current || !lesson || !lesson.steps.length || !sized || !hasViewportSize()) return;
    startApplied.current = true;
    const target = resolveStart(lesson.steps, viewParams.start);
    if (!target) return; // step=0：保持整图总览
    // 首屏不再先取整图总览，也不沿用实时流「保留镜头」：这次直接取子点镜头（与切步相同的镜头路径）。
    overviewFitted.current = true; overviewPending.current = false; overviewShown.current = false;
    preserveCamera.current = false; skipNextCamera.current = false;
    applyingEmbedStart.current = true;
    try { pickFromToc(target.stepId, target.pointId); }
    finally { applyingEmbedStart.current = false; }
  }, [lesson, sized, pickFromToc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (searchOpenRef.current) return;
      const started = performance.now();
      const el = e.target as HTMLElement | null;
      if (el?.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
      const mod = IS_MAC ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
      const isBack = (!e.metaKey && !e.ctrlKey && e.altKey && !e.shiftKey && e.key === "ArrowLeft")
        || (mod && !e.altKey && !e.shiftKey && e.key === "[")
        || (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "Backspace");
      const isForward = (!e.metaKey && !e.ctrlKey && e.altKey && !e.shiftKey && e.key === "ArrowRight")
        || (mod && !e.altKey && !e.shiftKey && e.key === "]");
      if (isBack) { e.preventDefault(); e.stopPropagation(); back(started); return; }
      if (isForward) { e.preventDefault(); e.stopPropagation(); forward(started); return; }
      if (e.metaKey || e.ctrlKey) return;
      if (e.key === "Tab" && el?.closest(".dl-pop")) return;
      // 术语浮层里 Tab 走正常焦点，不触发切图（切图会关闭浮层）。
      if (e.key === "Tab" && (el?.closest(".dl-term-popover") || !compact)) return;
      if ((compact || overviewStartRef.current) && drawerOpen) return;
      if (!multi || e.altKey) return;
      let id: string | undefined;
      if (e.key === "Tab") {
        if (useDiagramSelect) return;
        const i = diagrams.findIndex(d => d.id === diagramRef.current);
        id = diagrams[(i + (e.shiftKey ? -1 : 1) + diagrams.length) % diagrams.length].id;
      } else if (!e.shiftKey && /^[1-9]$/.test(e.key)) id = diagrams[Number(e.key) - 1]?.id;
      if (id) { e.preventDefault(); e.stopPropagation(); manualDiagram(id, started); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [multi, diagrams, manualDiagram, back, forward, compact, drawerOpen, useDiagramSelect]);

  // ←→ 切步骤（筛选态只在相关步骤间走）；↑↓ 只在本步概览/子点间走，到头停住。
  // 同一步内换子点：正文按方向上下滑入（不跨步、不重建滚动区，保留阅读位置逻辑）。
  useEffect(() => {
    const dir = slideDir.current.dir, body = document.getElementById("dl-reader-body");
    if (deckRef.current || !dir || !body || typeof body.animate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    body.dataset.slide = dir > 0 ? "down" : "up";
    const anim = body.animate([{ transform: `translateY(${dir * 24}px)`, opacity: 0.2 }, { transform: "none", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
    anim.onfinish = anim.oncancel = () => { delete body.dataset.slide; };
  }, [step, activePoint]);

  // 键盘不滚动卡片正文（长文用鼠标/触摸滚）；输入框内不拦截。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (searchOpenRef.current) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
      const el = e.target as HTMLElement | null;
      if (el) {
        if (el.closest(".dl-focus-menu, [role=tablist], #dl-toc-panel, .dl-toc-list, .dl-drawer-mask")) return;
        if (el.closest("#dl-settings-menu")) return;
        const tag = el.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable) {
          return;
        }
      }
      if (!lesson || lesson.steps.length === 0) return;
      if (drawerOpen && (compact || overviewStartRef.current)) return;
      // 画布里选中了元素时，方向键留给 Excalidraw 微移元素
      const selected = api?.getAppState().selectedElementIds ?? {};
      if (Object.values(selected).some(Boolean)) return;
      // 捕获阶段先处理，避免点过画布后被 Excalidraw 吞掉
      e.stopPropagation();
      e.preventDefault();
      if (overviewStartRef.current) {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          const target = stepEntry(lesson.steps, lesson.steps[0].id);
          if (target) pickPoint(target.stepId, target.pointId, false, true);
          openCard();
        }
        return;
      }
      const chapterIndex = lesson.steps.findIndex(s => s.id === stepRef.current);
      if (chapterIndex < 0) return;
      const chapter = lesson.steps[chapterIndex];
      let target: { stepId: number; pointId: string | null } | undefined;
      let stopped = false;
      const filter = activeFilterRef.current;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (filter) {
          const { previous, next } = stopNeighbors(filter.stops, filter.stops.findIndex(stop => stop.stepId === stepRef.current), stepRef.current);
          const stop = e.key === "ArrowRight" ? next : previous;
          if (stop) goStopRef.current(stop);
          stopped = true; // showStop 已设好选中框的卡片，不能再用 openCard 换成普通步骤卡
        } else {
          const next = lesson.steps[chapterIndex + (e.key === "ArrowRight" ? 1 : -1)];
          if (next) target = stepEntry(lesson.steps, next.id);
        }
      } else {
        const neighbors = stepItemNeighbors(lesson.steps, chapter.id, activePointRef.current);
        target = (e.key === "ArrowDown" ? neighbors.next : neighbors.previous) ?? undefined;
      }
      // 筛选中选中的是框：↑/↓ 换子点时卡片仍是这个框的，镜头只在框出屏时平移把它拉回来，不飞去新子点的取景——
      // 否则框被移出屏外，卡片按框定位就一直藏着、镜头停在别处（11-12 10:43；点底部圆点才恢复）。
      // 只在目标子点仍在当前图（框的卡片保留）时这样做；换到别的图会清掉框的卡片，应照常取景。
      // （平移规则在 pickPoint 里，所有换子点方式共用。）
      if (target) pickPoint(target.stepId, target.pointId, false, true);
      // 筛选中选中的是框：↑/↓ 换子点时保留框的卡片和流动边，不换成普通步骤卡。
      if (!stopped && !(filter && popIdRef.current)) openCard();
      // 快捷键切步时不要把横条圆点的键盘轮廓带出来。
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest(".dl-pr-bar")) {
        wrapRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [lesson, step, api, activePoint, openCard, pickPoint, compact, elementDiagramIndex, drawerOpen]);

  // —— 画布点击 → 对象旁的讲解 ——
  // 边的说明：起点 → 终点 + label（无 label 用「起点→终点」兜底，只在 tooltip/卡片里）
  const edgeInfo = React.useCallback((id: string | null | undefined) => {
    if (!lesson || !id) return null;
    const e = lesson.edges.find((x) => x.id === id);
    if (!e) return null;
    const name = (nid: string) => shortLabel(lesson.nodes.find((n) => n.id === nid)?.label ?? (lesson.groups || []).find((g) => g.id === nid)?.label ?? nid);
    const from = name(e.from), to = name(e.to), label = (e.label || "").trim();
    return { id, from, to, label, style: edgeStyle(e), color: e.color, stroke: edgeSourceStroke(lesson, e), tip: `${from} → ${to}${label ? `：${label}` : ""}` };
  }, [lesson, semanticLines]);
  edgeInfoRef.current = edgeInfo;
  const sequence = React.useMemo(() => lesson ? noteSequence(lesson, diagram) : [], [lesson, diagram]);
  const lessonIds = React.useMemo(() => {
    if (!lesson) return new Set<string>();
    const canvas = canvasLesson(lesson);
    return new Set([...canvas.nodes, ...canvas.edges, ...(canvas.groups || [])].map((x) => x.id));
  }, [lesson]);
  // 链接点击：相机移到目标，描边闪两下；不切步、不关讲解。
  const focusLink = useCallback((ids: string[], forceHighlight = false, titleOnly?: boolean) => {
    if (!lesson) return;
    ids = ids.filter(id => elementDiagramIndex.get(id) === diagramRef.current);
    if (!ids.length) return;
    if (api) cancelCamera(api);
    setFocusCleared(false);
    const at = `${stepRef.current}:${activePointRef.current ?? ""}`;
    let jumpId: number | undefined;
    if (forceHighlight) jumpId = startModuleJump(at).id;
    else cancelModuleJump();
    remember();
    manualCamera.current = false; restoreCamera.current = null; switchingCamera.current = null; skipNextCamera.current = false;
    if (forceHighlight || titleOnly !== undefined) { overviewFitted.current = true; overviewShown.current = false; overviewPending.current = false; clickPan.current = null; }
    setLinkFocus((prev) => ({ ids, at, n: (prev?.n ?? 0) + 1,
      ...(forceHighlight ? { forceHighlight: true, ...(jumpId !== undefined ? { jumpId } : {}) } : {}),
      ...(titleOnly !== undefined ? { objectFocus: true } : {}), ...(titleOnly ? { titleId: ids[0] } : {}) }));
    // 链接改了焦点：浮层锚点让给链接对象，不再跟着先前点过的画布元素。
    setPop(p => p?.id ? { id: null, refs: [], sel: 0 } : !compact && forceHighlight ? p ?? { id: null, refs: [], sel: 0 } : p);
  }, [api, lesson, remember, elementDiagramIndex, cancelModuleJump, startModuleJump, compact]);
  const focusLinkRef = useRef(focusLink);
  // 讲解正文里的取景链接：点一下画布切到对应取景（取景不再单独展示）。
  const changeFrame = (index: number) => {
    if (index < 0 || index >= pointFrameList.length) return;
    if (api) cancelCamera(api);
    cancelModuleJump();
    popInsetSide.current = defaultPopSide(); popPlacementKey.current = null;
    setFocusCleared(false); setLinkFocus(null);
    // 显式切景：锚点改由新取景决定。
    setPop(p => p?.id ? { id: null, refs: [], sel: 0 } : p);
    manualCamera.current = false; restoreCamera.current = null; skipNextCamera.current = false;
    setPointView({ key: pointFrameKey, index }); setNavTick(n => n + 1);
  };
  const changeFrameRef = useRef(changeFrame);
  changeFrameRef.current = changeFrame;
  const narrationViews = React.useMemo(() => !compact && lesson ? viewPlan(lesson, pointFrameList) : undefined, [compact, lesson, pointFrameList]);
  React.useLayoutEffect(() => {
    for (const link of document.querySelectorAll<HTMLElement>(".dl-view-link")) {
      const on = Number(link.dataset.frame) === shownPointFrame;
      link.classList.toggle("on", on);
      link.setAttribute("aria-current", on ? "true" : "false");
    }
  });
  // 测试钩子：取景不再有可见的选择框，e2e 通过它读写当前取景（与 __dlDiag 同类）。
  React.useEffect(() => {
    window.__dlFrames = {
      index: shownPointFrame, count: pointFrameList.length,
      text: pointFrameList[shownPointFrame]?.text ?? null, label: pointFrameList[shownPointFrame]?.label ?? null,
      set: (index: number) => changeFrameRef.current(index),
    };
  });
  focusLinkRef.current = focusLink;
  const mdComponents = React.useMemo<Components>(() => ({
    a: ({ href, children }) => {
      const termId = parseTermHref(href);
      if (termId !== null) {
        if (!Object.hasOwn(lesson?.glossary ?? {}, termId)) return <span className="dl-link-dead">{children}</span>;
        return <button type="button" className="dl-term-link" data-term-id={termId} aria-haspopup="dialog" title={t("defineTerm", { term: termId })}
          onClick={(event) => { event.stopPropagation(); showTerm(termId, event.currentTarget); }}>{children}</button>;
      }
      const ids = parseNodeHref(href);
      if (ids) {
        const known = ids.filter((id) => lessonIds.has(id));
        if (!known.length) return <span className="dl-link-dead">{children}</span>; // 未知 id 降级为普通文字
        const local = known.filter(id => elementDiagramIndex.get(id) === diagram);
        // 两张图之间不再互相链接（2026-11-10）：另一张图的对象只按普通文字显示。
        if (!local.length) return <span className="dl-link-dead">{children}</span>;
        return (
          <a href="#" role="button" className="dl-link" data-ids={local.join(",")} title={t("locate", { ids: local.join(", ") })}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); closeTerm(); focusLinkRef.current(local); }}>{children}</a>
        );
      }
      const view = parseViewHref(href);
      if (view !== null) return <button type="button" className="dl-view-link" data-frame={view} title={t("showOnCanvas")}
        onClick={(e) => { e.stopPropagation(); closeTerm(); changeFrameRef.current(view); }}>{children}</button>;
      if (isExternalHref(href)) return <a href={href} className="dl-ext-link" target="_blank" rel="noopener noreferrer">{children}<ExternalIcon /></a>;
      return <a href={href}>{children}</a>;
    },
  }), [lessonIds, lesson?.glossary, showTerm, closeTerm, diagram, elementDiagramIndex, t]);
  const htmlExplanation = (selection: { html?: string; html_en?: string; id: string | number; title: string }, markdown: React.ReactNode) => (
    <HtmlExplanation key={JSON.stringify([sessionId.current, diagram, step, activePoint, selection.id])} html={localizedHtml(selection, locale)} theme={theme} title={selection.title}
      onNode={id => {
        if (!lessonIds.has(id) || elementDiagramIndex.get(id) !== diagram) return;
        closeTerm(); focusLinkRef.current([id]);
      }} onTerm={showTerm} onPointer={closeTerm}>{markdown}</HtmlExplanation>
  );
  const readerComponents = React.useMemo<Components>(() => {
    const block = (Tag: 'p' | 'li') => ({ node, children }: ExtraProps & { children?: React.ReactNode }) => {
      const emphasis = lesson && node && !(Tag === 'p' && node.properties['data-reader-list']) ? readerEmphasis(node, lesson, diagram) : null;
      if (!emphasis) return <Tag>{children}</Tag>;
      if (emphasis.kind === 'hint') return <Tag className="dl-reader-hint" role={Tag === 'p' ? 'note' : undefined}>{children}</Tag>;
      const colors = emphasis.colors;
      const swatch = colors.map((color, i) => `${color} ${100 * i / colors.length}% ${100 * (i + 1) / colors.length}%`).join(', ');
      return <Tag className="dl-reader-direction" data-direction={emphasis.kind}>
        {!!colors.length && <span className="dl-direction-swatch" aria-hidden="true" style={{ background: `linear-gradient(to bottom, ${swatch})` }} />}
        {children}
      </Tag>;
    };
    return { ...mdComponents, p: block('p'), li: block('li') };
  }, [mdComponents, lesson, diagram]);
  const sceneHit = useCallback((clientX: number, clientY: number) => {
    if (!api || !lesson) return null;
    const { x, y, zoom } = toScenePoint(clientX, clientY, api.getAppState());
    return hitTest(api.getSceneElements(), x, y, zoom, lessonIds);
  }, [api, lesson, lessonIds]);
  const sceneModuleHit = useCallback((clientX: number, clientY: number) => {
    if (!api || !lesson) return null;
    const { x, y } = toScenePoint(clientX, clientY, api.getAppState());
    return hitModuleChip(api.getSceneElements(), x, y, lessonIds);
  }, [api, lesson, lessonIds]);
  chipHitForPress.current = (x, y) => !!sceneModuleHit(x, y);
  useEffect(() => { const w = window; w.__dlPick = { ...(w.__dlPick || {}), sceneHit }; }, [sceneHit]);
  const jumpTo = useCallback((ref: NarrationRef, id: string) => {
    const sameDiagram = ref.diagram === diagramRef.current;
    if (sameDiagram) clickPan.current = [id];
    const samePoint = sameDiagram && ref.stepId === stepRef.current && ref.pointId === activePointRef.current;
    pickPoint(ref.stepId, ref.pointId, samePoint);
  }, [pickPoint]);
  // 跳到筛选里的一站：框在那张图上就保持「点中这个框」（流动它连着的线）；跨图时按那一步打开。
  const showStop = useCallback((stops: NarrationRef[], index: number, id: string) => {
    const stop = stops[index];
    jumpTo(stop, id);
    // compact 用卡片里的相关步骤按钮导航，始终保留点中的框。
    setPop(compact || stop.diagram === elementDiagramIndex.get(id) ? { id, refs: stops, sel: index } : { id: null, refs: [], sel: 0 });
  }, [jumpTo, elementDiagramIndex, compact]);
  goStopRef.current = (stop: NarrationRef) => {
    const filter = activeFilterRef.current;
    if (!filter) return;
    const index = filter.stops.indexOf(stop);
    if (index >= 0) showStop(filter.stops, index, filter.id);
  };
  const openFor = useCallback((id: string, opts?: { fromHop?: boolean }) => {
    if (!lesson) return;
    const leave = () => { remember(); leaveOverview(); };
    const refs = refIndex.get(id) ?? [];
    const isEdge = lesson.edges.some((x) => x.id === id);
    skipNextCamera.current = false;
    setFocusCleared(false);
    if (isEdge) {
      setNodeFilter(null);
      // 当前步已经含这条边：只选中线，不换步。只在一步出现且当前步不含它时仍定位到那一步。
      if (stepHasEdge(lesson, stepRef.current, id)) { leave(); setLinkFocus(null); setPop({ id, refs, sel: 0 }); return; }
      if (refs.length) jumpTo(refs[0], id);
      else { leave(); setLinkFocus({ ids: [id], at: `${stepRef.current}:${activePointRef.current ?? ""}`, n: Date.now() }); }
      setPop({ id, refs, sel: 0 });
      return;
    }
    const stops = nodeStops(lesson, refs);
    const item = lesson.nodes.find(x => x.id === id) ?? (lesson.groups || []).find(x => x.id === id);
    const label = shortLabel((item?.label || id).split("\n")[0]);
    if (opts?.fromHop && hopKeepsStep(stops, stepRef.current)) {
      // 从当前步的流动线 hop 到框，但框的站不含当前步：只选中框、显示胶囊，不换步。
      // 清掉先前讲解链接的焦点，避免高亮还停在旧对象上。
      leave();
      setLinkFocus(null);
      setNodeFilter(stops.length >= 2 && !compact ? { id, label, stops } : null);
      setPop({ id, refs: stops.length ? stops : refs, sel: -1 });
      return;
    }
    if (!stops.length && compact && refs.length) {
      // 手机卡片沿用原来的做法：只在引入步出现的框跳到引入步。
      setNodeFilter(null); jumpTo(refs[0], id); setPop({ id, refs, sel: 0 }); return;
    }
    if (!stops.length) {
      // 不在任何步骤里的框：只显示框自身的标签，不跳步。
      setNodeFilter(null);
      if (!item) { clearCanvasFocus(); return; }
      leave();
      setLinkFocus({ ids: [id], at: `${stepRef.current}:${activePointRef.current ?? ""}`, n: Date.now() });
      setPop({ id, refs: [], sel: 0 });
      return;
    }
    // 只出现在一步的框不进筛选，直接定位那一步。
    // compact（手机）没有底部横条，保留卡片里的相关步骤按钮，不进筛选。
    setNodeFilter(stops.length >= 2 && !compact ? { id, label, stops } : null);
    showStop(stops, initialStop(stops, stepRef.current), id);
  }, [lesson, jumpTo, refIndex, clearCanvasFocus, showStop, compact, remember]);
  const handleSearchSelect = useCallback((item: SearchItem) => {
    const curLesson = lessonRef.current;
    closeSearch(false);
    setDrawerOpen(false);
    setPopTocOpen(false);
    if (!curLesson) return;
    if (item.kind === "step" && typeof item.stepId === "number") {
      if (curLesson.steps.some(s => s.id === item.stepId)) pickFromToc(item.stepId, null);
      return;
    }
    if (item.kind === "point" && typeof item.stepId === "number" && item.pointId) {
      const targetStep = curLesson.steps.find(s => s.id === item.stepId);
      if (targetStep?.points?.some(p => p.id === item.pointId)) pickFromToc(item.stepId, item.pointId);
      return;
    }
    if (item.kind === "term" && item.termId) {
      if (!Object.hasOwn(curLesson.glossary ?? {}, item.termId)) return;
      // 术语浮层需要浮层关闭后仍挂在 DOM 且可聚焦的稳定锚点（优先卡片正文区以保留侧边定位）。
      const cardBody = popCardRef.current?.isConnected ? popCardRef.current.querySelector<HTMLElement>(".dl-pr-body") : null;
      const anchor = cardBody ?? wrapRef.current;
      if (anchor) showTerm(item.termId, anchor);
      return;
    }
    if (item.kind === "node" && item.nodeId) {
      const exists = curLesson.nodes.some(n => n.id === item.nodeId) || (curLesson.groups ?? []).some(g => g.id === item.nodeId);
      if (!exists) return;
      const refs = refIndex.get(item.nodeId) ?? [];
      const stops = nodeStops(curLesson, refs);
      const targetDiag = item.diagramId;
      // 跨图且无步骤站点的对象：单次记历史直接切图并高亮，避免串联 manualDiagram + openFor 记两条历史。
      if (!stops.length && !(compact && refs.length) && targetDiag && targetDiag !== diagramRef.current && diagrams.some(d => d.id === targetDiag)) {
        remember();
        leaveOverview();
        setNodeFilter(null);
        setFocusCleared(false);
        manualCamera.current = false;
        restoreCamera.current = null;
        skipNextCamera.current = false;
        switchingCamera.current = { diagram: targetDiag, camera: null };
        selectDiagram(targetDiag);
        setLinkFocus({ ids: [item.nodeId], at: `${stepRef.current}:${activePointRef.current ?? ""}`, n: Date.now(), forceHighlight: true, objectFocus: true });
        setPop({ id: item.nodeId, refs: [], sel: 0 });
        return;
      }
      openFor(item.nodeId);
    }
  }, [closeSearch, pickFromToc, showTerm, refIndex, compact, diagrams, remember, selectDiagram, openFor]);
  const handleCopyPositionLink = useCallback(async () => {
    const curLesson = lessonRef.current;
    if (!curLesson) return false;
    const url = buildPositionUrl(window.location.href, curLesson.steps, stepRef.current, activePointRef.current, overviewStartRef.current);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        return true;
      }
    } catch { /* fallback below */ }
    let ta: HTMLTextAreaElement | null = null;
    try {
      ta = document.createElement("textarea");
      ta.value = url;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      ta?.remove();
    }
  }, []);
  // 点流动虚线（13:20）：第一次选中它指向的框；再点同一条线换到发出它的框，之后在两端间来回切。
  // 只有流动层里的虚线可点（实线不在这一层）；点击区在线上方，不会落到下面的框。
  const edgeHopRef = useRef<{ edge: string; node: string } | null>(null);
  // 流动层本身不接事件（滚轮、拖动照常落到画布）；画布点按时按几何判断是不是点在某条流动虚线上。
  const flowEdgeAt = useCallback((x: number, y: number) => {
    const wrap = wrapRef.current;
    if (!wrap || !lesson) return null;
    let best: string | null = null, bestD = Infinity;
    for (const path of wrap.querySelectorAll<SVGPathElement>(".dl-edge-flow-hit")) {
      const id = path.getAttribute("data-edge");
      const m = path.getScreenCTM();
      if (!id || !m) continue;
      const local = new DOMPoint(x, y).matrixTransform(m.inverse());
      const points = parsePathPoints(path.getAttribute("d"));
      const maxDist = Number(path.getAttribute("stroke-width") || 0) / 2;
      if (nearestFlowHit([{ id, points, maxDist }], local.x, local.y) !== id) continue;
      const d = distToPolyline(points, local.x, local.y);
      if (d < bestD) { bestD = d; best = id; }
    }
    return best ? lesson.edges.find(item => item.id === best) ?? null : null;
  }, [lesson]);
  const hopEdge = useCallback((edge: Lesson["edges"][number]) => {
    const last = edgeHopRef.current, same = !!last && last.edge === edge.id && popIdRef.current === last.node;
    const node = same ? (last!.node === edge.to ? edge.from : edge.to) : edge.to;
    edgeHopRef.current = { edge: edge.id, node };
    openFor(node, { fromHop: true });
  }, [openFor]);
  const flowEdgeAtRef = useRef(flowEdgeAt); flowEdgeAtRef.current = flowEdgeAt;
  const hopEdgeRef = useRef(hopEdge); hopEdgeRef.current = hopEdge;
  // 内容刷新后按新内容重算筛选；框没了或只剩一步就退出筛选。
  useEffect(() => {
    setNodeFilter(filter => {
      if (!filter || !lesson) return null;
      const stops = nodeStops(lesson, refIndex.get(filter.id));
      return stops.length >= 2 ? { ...filter, stops } : null;
    });
  }, [lesson, refIndex]);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !api) return;
    let down: { x: number; y: number; moved: boolean; pointer: number; touch: boolean; chip: ModuleChipHit | null; hold: PendingModuleJump | null } | null = null;
    const pointers = new Set<number>();
    let raf = 0;
    const onCanvas = (e: PointerEvent) => (e.target as HTMLElement | null)?.tagName === "CANVAS";
    const releasePress = (press: typeof down) => {
      if (press?.hold && moduleJump.current === press.hold) cancelModuleJump();
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !onCanvas(e)) return;
      pointers.add(e.pointerId);
      if (pointers.size > 1) { if (down) down.moved = true; cancelModuleJump(); return; } // 两指手势交给画布
      const chip = sceneModuleHit(e.clientX, e.clientY), pressed = pressedChip.current;
      const hold = chip ? pressed?.pointer === e.pointerId && moduleJump.current === pressed.jump
        ? pressed.jump : startModuleJump(`${stepRef.current}:${activePointRef.current ?? ""}`) : null;
      pressedChip.current = null;
      if (!hold) cancelModuleJump();
      down = { x: e.clientX, y: e.clientY, moved: false, pointer: e.pointerId, touch: e.pointerType !== "mouse", chip, hold };
      if (down.touch) { cancelAnimationFrame(raf); wrap.classList.remove("dl-hover"); if (tipRef.current) tipRef.current.hidden = true; }
    };
    const onMove = (e: PointerEvent) => {
      if (down) {
        if (e.pointerId !== down.pointer) return;
        const distance = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        if (!down.moved && (down.touch ? distance > 8 : distance >= 4)) {
          down.moved = true;
          releasePress(down);
          if (!down.touch && compact) setPop(null);
          wrap.classList.remove("dl-hover");
        }
        return;
      }
      if (e.pointerType !== "mouse" || !onCanvas(e)) { wrap.classList.remove("dl-hover"); if (tipRef.current) tipRef.current.hidden = true; return; }
      cancelAnimationFrame(raf);
      const { clientX, clientY } = e;
      raf = requestAnimationFrame(() => {
        const chip = sceneModuleHit(clientX, clientY);
        // 流动虚线上不弹悬停说明（会盖住卡片，11-11）；只给可点的手型。
        const onFlow = !chip && !!flowEdgeAtRef.current(clientX, clientY);
        const hid = chip || onFlow ? null : sceneHit(clientX, clientY);
        wrap.classList.toggle("dl-hover", !!chip || !!hid || onFlow);
        const tip = tipRef.current; if (!tip) return;
        const text = chip ? translate(localeRef.current, "moduleHint", { name: chip.name }) : edgeInfoRef.current(hid)?.tip;
        if (text) {
          tip.textContent = text; tip.hidden = false;
          tip.style.left = `${Math.max(8, Math.min(clientX + 14, window.innerWidth - tip.offsetWidth - 8))}px`;
          tip.style.top = `${Math.max(8, Math.min(clientY + 16, window.innerHeight - tip.offsetHeight - 8))}px`;
        }
        else tip.hidden = true;
      });
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (!down || down.pointer !== e.pointerId) return;
      const d = down; down = null;
      if (!isCanvasTap(d, e.clientX, e.clientY, e.button, pointers.size)) { releasePress(d); return; }
      if (d.chip) {
        const items = [...(lessonRef.current?.nodes ?? []), ...(lessonRef.current?.groups ?? [])];
        if (!items.some(item => item.id === d.chip!.owner) || !items.some(item => item.id === d.chip!.target)) { releasePress(d); return; }
      }
      const flowEdge = !d.chip && flowEdgeAtRef.current(e.clientX, e.clientY);
      if (flowEdge) { hopEdgeRef.current(flowEdge); releasePress(d); return; }
      // 流动线的标签离笔画可能很远：命中文字时也走 hopEdge，不走实线的 refs[0]。
      if (!d.chip) {
        const hid = sceneHit(e.clientX, e.clientY);
        const flowing = new Set((wrap.getAttribute("data-edge-flow") ?? "").split(/\s+/).filter(Boolean));
        const labeled = hid && flowing.has(hid) ? lessonRef.current?.edges.find(item => item.id === hid) : null;
        if (labeled) { hopEdgeRef.current(labeled); releasePress(d); return; }
      }
      const chip = d.chip ?? sceneModuleHit(e.clientX, e.clientY);
      if (chip) { openFor(chip.owner); releasePress(d); return; }
      dispatchCanvasClick(null, () => sceneHit(e.clientX, e.clientY),
        ids => focusLinkRef.current(ids, true), openFor, clearCanvasFocus);
      releasePress(d);
    };
    const onCancel = (e: PointerEvent) => { pointers.delete(e.pointerId); if (down?.pointer === e.pointerId) { releasePress(down); down = null; } };
    const onLeave = () => { wrap.classList.remove("dl-hover"); if (tipRef.current) tipRef.current.hidden = true; };
    wrap.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    wrap.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      releasePress(down);
      wrap.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      wrap.removeEventListener("pointerleave", onLeave);
    };
  }, [api, sceneHit, sceneModuleHit, openFor, clearCanvasFocus, cancelModuleJump, startModuleJump, compact]);
  // compact 保留点击外侧关闭；桌面 Esc 返回目录并保留讲解。
  useEffect(() => {
    if (!pop || (compact && drawerOpen)) return;
    const onKey = (e: KeyboardEvent) => {
      if (searchOpenRef.current || e.key !== "Escape" || e.defaultPrevented) return;
      if (focusMenuOpen) { e.preventDefault(); e.stopImmediatePropagation(); closeFocusMenu(); return; }
      if (!compact && popTocOpen) return;
      if (document.getElementById("dl-settings-menu")) return; // 设置菜单自己处理 Esc
      e.preventDefault(); e.stopImmediatePropagation(); clearNarration();
    };
    const onDown = (e: PointerEvent) => {
      if (searchOpenRef.current) return;
      const t = e.target as Node | null;
      if ((t as HTMLElement | null)?.closest(".dl-toc-fab, .dl-drawer-mask, .dl-zoom, .dl-note-layer, .dl-corner, .dl-status-slot, .dl-search-mask, .dl-search-dialog")) return;
      if (popRef.current && t && popRef.current.contains(t)) return;
      if (termPopoverRef.current && t && termPopoverRef.current.contains(t)) return;
      if (diagramTabsRef.current && t && diagramTabsRef.current.contains(t)) return;
      if (tocRef.current && t && tocRef.current.contains(t)) return;
      if ((t as HTMLElement | null)?.tagName === "CANVAS") return;
      setPop(null);
    };
    window.addEventListener("keydown", onKey, true);
    if (compact) window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (compact) window.removeEventListener("pointerdown", onDown, true);
    };
  }, [pop, compact, drawerOpen, popTocOpen, focusMenuOpen, clearNarration]);
  const popOpen = !!pop;
  // 课程刷新后，popover 的元素不在了就关
  useEffect(() => { if (pop && pop.id && !lessonIds.has(pop.id)) setPop(null); }, [lessonIds, pop]);
  // 尺寸变化同步安全区；compact 的正文高度变化也触发重新取景。
  useEffect(() => {
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf); raf = requestAnimationFrame(() => {
        syncViewInsets();
        const w = wrapRef.current, p = popRef.current;
        const next = `${w?.clientWidth}:${w?.clientHeight}:${compact ? `${p?.offsetHeight}:${JSON.stringify(popupFrameInsets.current)}` : ""}`;
        if (viewSizeRef.current && viewSizeRef.current !== next) {
          // 嵌入且用户已缩放/平移/换步：只同步安全区，保持当前视角。
          if (viewParams.embed && embedViewTouched.current) { viewSizeRef.current = next; return; }
          // 视口变了而首屏总览还在：按新尺寸重新取总览，而不是跳到当前步的镜头（iframe 尺寸晚到或被宿主改大小）。
          if (overviewShown.current) { overviewFitted.current = false; fullOverviewRequested.current = lastOverviewFull.current; }
          setViewTick(n => n + 1);
        }
        viewSizeRef.current = next;
      });
    };
    const ro = new ResizeObserver(update);
    for (const el of [wrapRef.current, popRef.current, tocRef.current, diagramTabsRef.current, zoomRef.current, compactToolsRef.current]) if (el) ro.observe(el);
    update(); window.addEventListener("resize", update); window.visualViewport?.addEventListener("resize", update);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener("resize", update); window.visualViewport?.removeEventListener("resize", update); };
  }, [syncViewInsets, popOpen, lesson, compact, multi]);
  const toggleToc = () => setDrawerOpen(v => !v);
  // 抽屉内 Tab 正常走焦点；Esc/遮罩关闭后回到目录按钮。
  useEffect(() => {
    if (!(compact || overviewStart) || !drawerOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    tocRef.current?.querySelector<HTMLButtonElement>(".dl-toc-collapse")?.focus();
    const key = (e: KeyboardEvent) => {
      if (searchOpenRef.current) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); setDrawerOpen(false); }
      if (e.key === "Tab") {
        const buttons = Array.from(tocRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        const first = buttons[0], last = buttons.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("keydown", key, true); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, [compact, drawerOpen, overviewStart]);
  useEffect(() => {
    if (!api) return;
    let last = Math.round(Number(api.getAppState().zoom.value) * 100);
    setZoomPercent(last);
    return api.onChange((elements, state) => {
      motionLayer.current?.refresh();
      edgeFlow.current?.sync(elements as never, state as never);
      breathe.current?.sync(elements as never, state as never);
      const next = Math.round(Number(state.zoom.value) * 100);
      if (next !== last) { last = next; setZoomPercent(next); }
    });
  }, [api]);
  const zoomCanvas = (factor: number) => {
    if (!api) return;
    takeCameraControl();
    const state = api.getAppState(), zoom = Number(state.zoom.value);
    const next = Math.max(0.1, Math.min(30, zoom * factor));
    const card = compact ? popRef.current : null;
    const x = state.width / 2, y = card ? card.offsetTop / 2 : state.height / 2;
    api.updateScene({ appState: {
      zoom: { value: next as typeof state.zoom.value },
      scrollX: state.scrollX + x / next - x / zoom,
      scrollY: state.scrollY + y / next - y / zoom,
    } });
  };
  const fitAll = useCallback(() => {
    if (api) cancelCamera(api);
    preserveCamera.current = false; skipNextCamera.current = false;
    manualCamera.current = true; restoreCamera.current = null; overviewFitted.current = false;
    fullOverviewRequested.current = true;
    fullOverviewActive.current = true;
    const card = popCardRef.current, wrap = wrapRef.current;
    const cr = card?.getBoundingClientRect(), wr = wrap?.getBoundingClientRect();
    fullOverviewCard.current = card && cr && wr && getComputedStyle(card).visibility !== "hidden"
      ? { x: cr.left - wr.left, y: cr.top - wr.top } : null;
    // 「看全图」回到整图总览：之后改尺寸应再贴边，与历史返回总览一样清掉操作标记。
    if (viewParams.embed) embedViewTouched.current = false;
    setViewTick(value => value + 1);
  }, [api]);

  const apiCallback = useCallback((value: ExcalidrawImperativeAPI) => {
    // 本地调试/验证用（只读场景）
    window.__dlApi = value;
    setApi(value);
  }, []);
  const canvas = React.useMemo(() => <Excalidraw
    excalidrawAPI={apiCallback}
    langCode={locale === "zh" ? "zh-CN" : "en"}
    theme={theme}
    viewModeEnabled
    zenModeEnabled
    UIOptions={{ canvasActions: {
      loadScene: false, saveToActiveFile: false, export: false,
      clearCanvas: false, changeViewBackgroundColor: false, toggleTheme: false,
    } }}
  />, [apiCallback, theme, locale]);
  const stopTouch = (e: React.PointerEvent) => { if (e.pointerType !== "mouse") e.stopPropagation(); };
  const stopTouchScroll = (e: React.TouchEvent) => e.stopPropagation();
  const touchPanel = { onPointerDown: stopTouch, onPointerMove: stopTouch, onPointerUp: stopTouch, onTouchStart: stopTouchScroll, onTouchMove: stopTouchScroll };
  const hasLesson = !!lesson && lesson.steps.length > 0;
  const hasNoteContent = !!lesson && (lesson.steps.some(item => item.gist || item.points?.some(point => point.gist))
    || [...lesson.nodes, ...lesson.edges, ...(lesson.groups || [])].some(item => item.takeaway) || lesson.edges.some(edge => edge.seq && typeof edge.seq === "object"));
  const steps = lesson?.steps ?? [];
  const tocList = <div className="dl-toc-list" ref={cardsRef}>
    {steps.map((s) => (
      <TocStep key={s.id} s={s} active={!overviewStart && s.id === step} point={!overviewStart && s.id === step ? activePoint : null}
        compact={compact} activeRef={activeCardRef} onPick={(stepId, pointId) => { pickFromToc(stepId, pointId); setPopTocOpen(false); }} />
    ))}
  </div>;

  // Pop references stay stable across language changes; regenerate only product titles.
  const narrationTitle = (ref: NarrationRef) => {
    const step = lesson?.steps.find(s => s.id === ref.stepId);
    const point = step?.points?.find(p => p.id === ref.pointId);
    if (ref.kind === "point" && ref.pointIndex === 0) return t("moduleLocationTitle", { title: displayTitle(step?.title) });
    return point ? point.title : step ? displayTitle(step.title) : ref.title;
  };
  const narration = compact && pop && lesson ? (() => {
    const ref = pop.refs[pop.sel];
    const cur = lesson.steps.find((x) => x.id === step);
    if (!cur) return null;
    const pts = normalPoints(cur.points);
    const point = activePoint ? cur.points?.find((p) => p.id === activePoint) : undefined;
    const focusOptions = compact && point ? [...new Set(point.focus)].flatMap(id => {
      if (!lessonIds.has(id) || elementDiagramIndex.get(id) !== diagram) return [];
      const node = lesson.nodes.find(item => item.id === id);
      if (node) return [{ id, label: node.label || id, group: false }];
      const group = lesson.groups?.find(item => item.id === id);
      return group ? [{ id, label: group.label || id, group: true }] : [];
    }) : [];
    // 桌面阅读列已显示子点标题，正文开头重复的标题或「为什么这样设计」这类标签去掉；手机卡片不变。
    const content = point ? pointContent(point) : undefined;
    const ovPoint = !!point && isOverviewPoint(point);
    const pi = point && !ovPoint ? pts.findIndex((p) => p.id === point.id) : -1;
    // 手机没有底部横条：点框后仍在卡片底部列出它出现的几步（每步一项）。
    const tag = (r: NarrationRef) => (r.pointIndex ? `${r.stepId}.${r.pointIndex}` : `${r.stepId}`);
    const related = pop.refs.length > 1 && (
      <div className="dl-pop-refs" aria-label={t("relatedSteps")}>
        {pop.refs.map((r, i) => (
          <button key={`${r.stepId}-${r.pointId ?? ""}`} type="button" className={`dl-pop-ref${i === pop.sel ? " on" : ""}`}
            title={narrationTitle(r)} onClick={() => { setPop({ ...pop, sel: i }); jumpTo(r, pop.id!); }}>
            <b>{tag(r)}</b> {narrationTitle(r)}
          </button>
        ))}
      </div>
    );
    const showClose = compact;
    return (
      <div {...touchPanel} ref={compact ? popRef : undefined} className="dl-pop" role={compact ? "dialog" : undefined} aria-label={compact ? t("explanation") : undefined} aria-hidden={compact && drawerOpen || undefined}>
        {/* 桌面阅读列的标题行不再放 ×（20:05 B）；只在有「引入步」提示时留这一行。 */}
        {(showClose || ref?.kind === "intro") && <div className="dl-pop-head">
          {compact && <span className="dl-pop-grip" aria-hidden>⋮⋮</span>}
          {/* 桌面阅读列的节头和顶栏已经给出编号和进度，这里不再重复（2026-11-10）。 */}
          {compact && <span className="dl-pop-tag">{point && !ovPoint ? `${cur.id}.${pi + 1}` : `${cur.id}`}</span>}
          {ref?.kind === "intro" && <span className="dl-pop-hint">{t("introduced")}</span>}
          {compact && point && <button type="button" className="dl-pop-crumb dl-pop-crumb-head" title={t("backToStep", { step: cur.id, title: displayTitle(cur.title) })}
            onClick={() => { pickPoint(cur.id, null); openCard(); }}>{t("stepTitle", { step: cur.id, title: displayTitle(cur.title) })}</button>}
          {compact && <span className="dl-pop-count">{cur.id}/{lesson.steps.length}</span>}
          {showClose && <button type="button" className="dl-pop-close" aria-label={t("close")} title={t("closeEsc")} onPointerDown={(e) => e.stopPropagation()} onClick={clearNarration}>×</button>}
        </div>}
        <div key={JSON.stringify([sessionId.current, step, activePoint])} ref={element => { narrationScrollRef.current = element; if (compact) popScrollRef.current = element; }} id={compact ? "dl-narration-scroll" : undefined}
          className="dl-pop-scroll" tabIndex={0} role="region" aria-label={t("explanationContent")}>
          {(() => { const ei = edgeInfo(pop.id); return ei && (
            <div className="dl-pop-edge" data-edge={ei.id}>
              <div className="dl-pop-edge-route"><LineSwatch style={ei.style} color={ei.color} strokeColor={ei.stroke} /><b>{ei.from}</b><span className="dl-pop-edge-arrow">→</span><b>{ei.to}</b></div>
              {ei.label ? <div className="dl-pop-edge-label">{ei.label}</div> : <div className="dl-pop-edge-label dl-muted">{t("unlabeledConnection")}</div>}
              {pop.refs.length === 0 && <div className="dl-pop-edge-label dl-muted">{t("noConnectionExplanation")}</div>}
            </div>
          ); })()}
          {pop.refs.length > 0 || !edgeInfo(pop.id) ? (<>
          {point ? (<>
          {(compact || ovPoint) && <div className="dl-pop-title dl-pop-ptitle" title={ovPoint ? ovTitle(point.title, locale) : plainTitle(point.title)}>{ovPoint ? ovTitle(point.title, locale) : plainTitle(point.title)}</div>}
          {(content?.text || content?.more || localizedHtml(point, locale)) && (
            <div className="dl-pop-body step-card-narration">
              {htmlExplanation(point, (content?.text || content?.more) ? <MarkdownBody text={readerText(content?.text, content?.more)} components={compact ? mdComponents : readerComponents} views={narrationViews} /> : null)}
            </div>
          )}
          </>) : (<>
          {compact && <div className="dl-pop-title" title={displayTitle(cur.title)}>{displayTitle(cur.title)}</div>}
          {(cur.narration || cur.analysis?.trim() || localizedHtml(cur, locale)) && (
            <div className="dl-pop-body step-card-narration">
              {htmlExplanation(cur, (cur.narration || cur.analysis?.trim()) ? <MarkdownBody text={readerText(cur.narration, cur.analysis)} components={compact ? mdComponents : readerComponents} views={narrationViews} /> : null)}
            </div>
          )}
          {compact && (cur.points?.length ?? 0) > 0 && (
            <div className="dl-pop-sublist" aria-label={t("stepPoints")}>
              {pts.map((p) => (
                <button type="button" key={p.id} className="dl-pop-sub" data-point={p.id} title={plainTitle(p.title)}
                  onClick={() => { pickPoint(cur.id, p.id); openCard(); }}>
                  {plainTitle(p.title)}
                </button>
              ))}
              {(cur.points ?? []).filter((p) => isOverviewPoint(p)).map((p) => (
                <button type="button" key={p.id} className="dl-pop-sub" data-point={p.id} title={ovTitle(p.title, locale)}
                  onClick={() => { pickPoint(cur.id, p.id); openCard(); }}>
                  <b>{cur.id}</b> {ovTitle(p.title, locale)}
                </button>
              ))}
            </div>
          )}
          </>)}
          </>) : null}
          {related}
        </div>
        {compact ? <div className="dl-pop-actions">
          {reading.overflow && <button type="button" className="dl-pop-read" aria-controls="dl-narration-scroll"
            onClick={readFurther}>{reading.atEnd ? t("backToTop") : t("keepReading")}</button>}
          {focusOptions.length > 0 && <button type="button" ref={focusMenuButtonRef} className="dl-pop-object" aria-expanded={focusMenuOpen} aria-controls="dl-focus-menu"
            onClick={() => setFocusMenuOpen(true)}>{t("diagramObjects")}</button>}
        </div> : null}
        {compact && focusMenuOpen && <div id="dl-focus-menu" ref={focusMenuRef} className="dl-focus-menu" role="region" aria-label={t("diagramObjects")}>
          <div className="dl-focus-menu-head"><b>{t("diagramObjects")}</b><button type="button" onClick={closeFocusMenu}>{t("close")}</button></div>
          <div className="dl-focus-menu-list">{focusOptions.map(option => <button type="button" key={option.id} data-focus-id={option.id}
            onClick={() => { closeFocusMenu(); focusLink([option.id], false, option.group); }}>{option.label}</button>)}</div>
        </div>}
      </div>
    );
  })() : null;

  // 按住卡片头部拖动（按钮、链接、正文、边角不算）；指针捕获在头部上，松手不会被当成点空白。
  const startCardDrag = useCallback((event: React.PointerEvent) => {
    if (compact || event.button || (event.target as HTMLElement).closest("button, a, input, .dl-pr-resize")) return;
    const card = popCardRef.current, wrap = wrapRef.current;
    if (!card || !wrap) return;
    event.preventDefault(); event.stopPropagation();
    const key = `${stepRef.current}:${diagramRef.current}`, pointer = event.pointerId, el = event.currentTarget as HTMLElement;
    const sx = event.clientX, sy = event.clientY, ox = card.offsetLeft, oy = card.offsetTop;
    el.setPointerCapture(pointer);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      ev.preventDefault();
      fullOverviewActive.current = false;
      cardDragRef.current = { key, x: ox + ev.clientX - sx, y: oy + ev.clientY - sy };
      setCardDragTick(t => t + 1);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  }, [compact]);
  const startPopupResize = useCallback((event: React.PointerEvent, corner: "nw" | "ne" | "sw" | "se") => {
    if (event.button) return;
    event.preventDefault(); event.stopPropagation();
    const card = popCardRef.current, wrap = wrapRef.current;
    if (!card || !wrap) return;
    const startX = event.clientX, startY = event.clientY;
    const origin = { width: card.offsetWidth, height: card.offsetHeight };
    const saved = popupSizeRef.current;
    const pointer = event.pointerId;
    (event.currentTarget as HTMLElement).setPointerCapture(pointer);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      fullOverviewActive.current = false;
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      const movedX = !saved || Math.abs(dx) >= 4;
      const movedY = !saved || Math.abs(dy) >= 4;
      const width = movedX ? origin.width + (corner.includes("e") ? dx : -dx) : saved.width;
      const height = movedY ? origin.height + (corner.includes("s") ? dy : -dy) : saved.height;
      const wr = wrap.getBoundingClientRect();
      const tabs = diagramTabsRef.current?.getBoundingClientRect();
      const view = { width: wrap.clientWidth, height: wrap.clientHeight, top: tabs ? tabs.bottom - wr.top + 12 : 20, bottom: 80 };
      const fitted = fitPopupSize({ width, height }, view, popupSizeLimits(view.width, view.height, true));
      // 仅持久化用户实际拖动的轴，未拖动轴保留原偏好值（临时视口夹取留给 measure 渲染层）。
      const nextSize = {
        width: movedX ? fitted.width : Math.min(POPUP_MAX_WIDTH, Math.max(POPUP_SIZE_MIN.width, saved.width)),
        height: movedY ? fitted.height : Math.min(POPUP_MAX_HEIGHT, Math.max(POPUP_SIZE_MIN.height, saved.height)),
      };
      setPopupSize(nextSize); writePopupSize(nextSize);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
    // 捕获阶段：卡片的 touchPanel 会对触摸指针 stopPropagation，冒泡阶段收不到 Pad 上的拖动。
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
  }, []);
  const resetCardLayout = useCallback(() => {
    const refocus = !!document.activeElement?.closest(".dl-pr-reset");
    fullOverviewActive.current = false;
    fullOverviewCard.current = null;
    cardDragRef.current = null;
    deckFreezeRef.current = null;
    setPopupSize(null);
    clearPopupSize();
    setCardDragTick(t => t + 1);
    if (refocus) {
      requestAnimationFrame(() => {
        const target = narrationScrollRef.current?.isConnected ? narrationScrollRef.current : wrapRef.current;
        target?.focus({ preventScroll: true });
      });
    }
  }, []);

  // 画布在不在出帧：iframe 在宿主视口里（IntersectionObserver 的隐式根是顶层视口，跨源也成立）且页面可见。
  // 变成可见时记下时间并重量一次讲解卡（官网 11-13：屏外提前加载时卡片按取景前的镜头定格，滚到可见后不重算）。
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof IntersectionObserver === "undefined") { shownAtRef.current = { at: 0, frames: SHOWN_FRAMES }; return; }
    let inView = false, raf = 0;
    const update = () => {
      const shown = inView && document.visibilityState === "visible";
      if (shown === (shownAtRef.current !== null)) return;
      cancelAnimationFrame(raf); raf = 0;
      if (!shown) { shownAtRef.current = null; return; }
      const mark = { at: performance.now(), frames: 0 };
      shownAtRef.current = mark;
      const tick = () => {
        if (shownAtRef.current !== mark) return;
        if (++mark.frames < SHOWN_FRAMES) raf = requestAnimationFrame(tick);
        else { raf = 0; setShownTick(n => n + 1); }
      };
      raf = requestAnimationFrame(tick);
      setShownTick(n => n + 1);
    };
    const io = new IntersectionObserver(entries => { inView = entries[entries.length - 1].isIntersecting; update(); });
    io.observe(wrap);
    document.addEventListener("visibilitychange", update);
    return () => { io.disconnect(); cancelAnimationFrame(raf); document.removeEventListener("visibilitychange", update); };
  }, []);
  // 弹框只有显式关闭才清掉 pop；离屏只隐藏，拖回或切步即可再次看到。
  // 正文常驻（11-11 起正文和分析都没有开关）：阅读位置按「步:子点:图」记在 lectureScroll，切子点/切图/关闭再开都回到上次位置。
  React.useLayoutEffect(() => {
    if (compact || !api || !lesson || !pop) return;
    let active = true, raf = 0, deckRecheck = 0;
    const measure = () => {
      raf = 0;
      const card = popCardRef.current, wrap = wrapRef.current;
      if (!active || !card || !wrap || lessonRef.current !== lesson || diagramRef.current !== diagram) return;
      // 看全图以此刻卡片的可见位置取景；镜头动画不能再带着卡片追锚点，反过来改变可见区。
      const pinned = fullOverviewActive.current && fullOverviewCard.current;
      if (pinned) {
        card.style.left = `${Math.max(8, Math.min(pinned.x, wrap.clientWidth - card.offsetWidth - 8))}px`;
        card.style.top = `${Math.max(20, Math.min(pinned.y, wrap.clientHeight - card.offsetHeight - 80))}px`;
        syncViewInsets();
        return;
      }
      const current = lesson.steps.find(s => s.id === step);
      const point = activePoint ? current?.points?.find(p => p.id === activePoint) : undefined;
      const action = teachingRun.current?.frame;
      const link = linkFocus?.at === `${step}:${activePoint ?? ""}` ? linkFocus : null;
      const frame = pointFrameList[shownPointFrame];
      // Legacy geometry frames have ids but no focus: player still highlights the
      // entire point.focus. Only the anchor uses that smaller camera subject.
      const focus = action?.focus ?? (focusCleared ? [] : link?.ids ?? frame?.focus ?? point?.focus ?? current?.focus ?? []);
      const anchorIds = action?.focus?.length ? action.focus : pop.id ? [pop.id]
        : link?.ids ?? frame?.ids ?? frame?.focus ?? point?.focus ?? current?.focus ?? []; // 分景的实际相机主体（作者 anchor），完整 focus 只作高亮罚分
      const state = api.getAppState(), wr = wrap.getBoundingClientRect(), elements = api.getSceneElements();
      // 连续滑动：卡片按本步所有子点 focus 的并集选位，整一步只算一次——滚动换子点时卡片不动、高度不变，
      // 也就不会反过来改变正文可见区、再触发滚动跟随（打断反馈循环）。
      const deckUnion = deckRef.current && !action && !link && !pop.id
        ? [...new Set(normalPoints(current?.points).flatMap(p => p.focus ?? []))] : null;
      const unionAnchor = deckUnion ? projectPopupFocus(elements, deckUnion, state, wr) : null;
      let anchor = unionAnchor ?? projectPopupFocus(elements, anchorIds, state, wr);
      let highlight = unionAnchor ?? projectPopupFocus(elements, focus, state, wr);
      const tabs = diagramTabsRef.current?.getBoundingClientRect();
      const teachingBox = teachingRun.current && wrap.querySelector(".dl-teaching")?.getBoundingClientRect();
      const bottom = teachingBox ? Math.max(80, wr.bottom - teachingBox.top + 12) : 80;
      const obstacles = projectPopupObstacles(elements, focus, state, wr, { width: wrap.clientWidth, height: wrap.clientHeight });
      const view = { width: wrap.clientWidth, height: wrap.clientHeight, top: tabs ? tabs.bottom - wr.top + 12 : 20, bottom };
      const place = (size: { width: number; height: number }) => placePopup(anchor, highlight, size, view, popInsetSide.current,
        wrap.clientHeight > wrap.clientWidth ? "bottom" : "right", { obstacles, previousKey: popPlacementKey.current });
      // 先按用户调过的大小（或内容尺寸）量，再夹进视口：卡片必须完整可见，超出的正文在卡内滚动。
      const body = card.querySelector<HTMLElement>(".dl-pr-body"), keepTop = body?.scrollTop ?? 0;
      const user = popupSizeRef.current;
      // 筛选中选中框（pop.id）时上下切子点也按同一规则定格：卡片屏幕位置和尺寸不变，只动镜头。以前这里排除了 pop.id，
      // 每个子点都按新高亮重新选位/压矮，卡片就会突然从固定位置跳到贴框处并变小（11-12 12:42）。换选中框才重新选位。
      const freezeKey = deckRef.current && !action && !link
        ? `${step}:${diagram}:${pop.id ?? ""}:${view.width}x${view.height}:${view.top}:${view.bottom}:${user ? `${user.width}x${user.height}` : ""}` : null;
      if (deckVisitPoint.current !== pointFrameKey) { deckVisitPoint.current = pointFrameKey; deckVisitRef.current++; deckVisitLesson.current = lesson; }
      window.__dlDeckFocus = focus;
      // 离开拖动时的步或图就清掉临时位置，回来也恢复自动定位。
      if (cardDragRef.current && cardDragRef.current.key !== `${step}:${diagram}`) cardDragRef.current = null;
      const dragKey = `${step}:${diagram}`, dragged = !compact && cardDragRef.current?.key === dragKey ? cardDragRef.current : null;
      // 定格窗口（进入本步/换选中框后头 250ms，或镜头还在动）里放的位置先记成临时的：同一子点上停稳前照常重放，
      // 但窗口内就换了子点（点框后立即 ↓）时沿用它，不按新子点重新选位（11-12 12:59）。
      const pending = deckFreezeRef.current?.provisional && deckFreezeRef.current.point === (activePoint ?? "");
      const frozenRaw = freezeKey && deckFreezeRef.current?.key === freezeKey && !pending && performance.now() - deckUserCam.current >= 400 ? deckFreezeRef.current : null;
      if (frozenRaw?.provisional) deckFreezeRef.current = { ...frozenRaw, provisional: false };
      // 拖动位置先夹进视口再用于避让和摆放，两处用同一个夹取。
      const clampDrag = (d: { x: number; y: number }, w: number, h: number) => ({ x: Math.min(Math.max(0, d.x), Math.max(0, view.width - w)), y: Math.min(Math.max(view.top, d.y), Math.max(view.top, view.height - h)) });
      const frozen = frozenRaw && dragged ? { ...frozenRaw, ...clampDrag(dragged, card.offsetWidth, card.offsetHeight) } : frozenRaw;
      let size = { width: 0, height: 0 }, placement: ReturnType<typeof placePopup> = null as never, reused = false, panned = false;
      const replaced = false;
      // 镜头还在动（进入本步的取景动画、滚动跟随平移）：先不定格，停稳 180ms 后再量一次。
      const camKey = `${state.scrollX}|${state.scrollY}|${Number(state.zoom.value)}`, now = performance.now();
      if (deckCamRef.current.key !== camKey) deckCamRef.current = { key: camKey, at: now };
      // 进入本步后的头 250ms 也算「还在动」：取景动画可能晚一两帧才开始，不能把动画前的位置定格。
      if (deckSeenRef.current.key !== freezeKey) deckSeenRef.current = { key: freezeKey, at: now };
      // 换子点后取景动画可能晚一两帧才开始：新子点的头 250ms 也不做避让平移，免得平移完又被取景盖回去。
      if (deckPointSeen.current.key !== `${freezeKey}|${activePoint ?? ""}`) deckPointSeen.current = { key: `${freezeKey}|${activePoint ?? ""}`, at: now };
      // 画布还没出帧、或刚变成可见（头 250ms 且至少 SHOWN_FRAMES 个渲染帧）也算「还在动」：不出帧时取景动画还没开始，镜头停在取景前不变，
      // 只按镜头 key 判稳会把取景前的位置定格成整步位置；可见后取景飞走、卡片留在原地（官网 11-13 lazy iframe）。
      const shownAt = shownAtRef.current;
      const moving = !!freezeKey && (now - deckCamRef.current.at < 120 || now - deckSeenRef.current.at < 250 || !shownAt || shownAt.frames < SHOWN_FRAMES || now - shownAt.at < 250);
      if (framingPendingRef.current && framingPendingRef.current.camKey !== camKey) framingPendingRef.current = null;
      const framingPending = !!freezeKey && framingPendingRef.current !== null;
      const pointSettling = !!freezeKey && now - deckPointSeen.current.at < 250;
      if (pointSettling && !moving) { window.clearTimeout(deckRecheck); deckRecheck = window.setTimeout(schedule, 260 - (now - deckPointSeen.current.at)); }
      if (moving) { window.clearTimeout(deckRecheck); deckRecheck = window.setTimeout(schedule, Math.max(130, 260 - (now - deckSeenRef.current.at))); }
      if (frozen) {
        card.style.maxWidth = frozen.maxWidth; card.style.maxHeight = frozen.maxHeight; card.style.width = frozen.width; card.style.height = frozen.height;
        size = { width: card.offsetWidth, height: card.offsetHeight };
        const check = place(size);
        // 沿用的位置在镜头停稳后仍盖住当前子点的高亮（比如程序直接改了镜头）才重放；镜头动画途中高亮扫过卡片下面不算。离屏照常隐藏。
        const own = moving || pointSettling ? null : projectPopupFocus(elements, focus, state, wr);
        // 高亮本身很大或伸出视口时，重放也避不开它：保持不动（镜头已按卡片避让取景）。
        window.__dlDeckOwn = own && { x: own.x, y: own.y, width: own.width, height: own.height };
        const avoidable = !!own && own.x >= 0 && own.y >= 0 && own.x + own.width <= view.width && own.y + own.height <= view.height
          && own.width < view.width * 0.6 && own.height < view.height * 0.6;
        // 同一步内卡片在屏幕上不动（11-11 20:42，取代「被挡时挪开一次」）：当前子点高亮被盖住时只平移镜头，
        // 把高亮移到卡片外的可见区；每个子点最多平移一次，避免和取景来回拉扯。
        // 每次进入一个子点（含往返回来）最多平移一次：取景会把回来的子点放回原处，需要重新避开。
        const moveKey = `${freezeKey}|${activePoint ?? ""}|${deckVisitRef.current}|${navTick}`;
        // 主取景完成后重新测量当前投影。等待期间不消耗本次进入的避让名额。
        const canDodge = deckMovedRef.current !== moveKey && deckPanAllowed(
          { preserveCamera: preserveCamera.current, visitLesson: deckVisitLesson.current, lesson },
          { api, navigation: cameraNavigation, remeasure: schedule },
        );
        const frozenRect = { x: frozen.x, y: frozen.y, ...size };
        const shift = check.visible && own && avoidable && canDodge && popupIntersects(frozenRect, own, 4) ? deckPanOut(frozenRect, own, view) : null;
        if (shift) {
          deckMovedRef.current = moveKey;
          panned = true; deckPanCamera(api, shift);
        } else if (check.visible && own && canDodge && !pop.id && deckUserCam.current < deckPointSeen.current.at) {
          // 整体平移挪不开（高亮比卡片旁的空白还宽、或伸出屏外）时，有的高亮框会整个压在卡片下或在屏外，
          // 指针也就没处可指（第 2 步 7/7 的 OutputProcessor，11-12 19:15）。逐个看本子点高亮的框（不算连线、分组）：
          // 有被盖住或出屏的，就平移、必要时在可读下限内缩小，把它们放进安全区内卡片旁边的空白。卡片仍不动；筛选留框时不做。
          // 旧式几何分景（一个子点拆成几景、景里没有 focus）时其余框属于后面的景，这一景只管取景主体。
          const fit = deckFocusBoxes(lesson, elements, anchorIds, frame && !frame.focus && pointFrameList.length > 1 ? [] : focus, state, wr);
          const to = fit && deckFitBoxes(fit.boxes, frozenRect, cameraViewport(state), { scrollX: state.scrollX, scrollY: state.scrollY, zoom: Number(state.zoom.value) }, fit.minZoom);
          // 只有真要动镜头才记「本次进入已动过」：没被盖住时不占名额，之后镜头被程序挪到卡片下仍能避让。
          if (to) { deckMovedRef.current = moveKey; panned = true; deckMoveCamera(api as unknown as Parameters<typeof deckMoveCamera>[0], to); }
        } else if (check.visible && own && avoidable && canDodge && popupIntersects(frozenRect, own, 4)) deckMovedRef.current = moveKey;
        if (!check.visible) deckFreezeRef.current = null;
        placement = check.visible ? { ...check, x: frozen.x, y: frozen.y, side: frozen.side, tail: frozen.tail, key: frozen.pkey ?? check.key, oversized: frozen.oversized } : check;
        reused = true;
      }
      if (!reused) {
      fitDeckTail(body, true);
      if (user) { card.style.width = `${user.width}px`; card.style.height = ""; }
      else { card.style.width = ""; card.style.height = ""; }
      card.style.maxWidth = ""; card.style.maxHeight = "";
      // 用户拖过的大小直接按请求值夹进视口（量 offsetHeight 会被 CSS 默认 max-height 先截一刀）。
      // 读到的已保存尺寸也套同一上限（旧版本可能存过接近满屏的宽/高）；高度用 maxHeight 约束，短步不留空白。
      const fitted = fitPopupSize(user ?? { width: card.offsetWidth, height: card.offsetHeight }, view, popupSizeLimits(view.width, view.height, Boolean(user)));
      card.style.maxWidth = `${fitted.width}px`;
      card.style.maxHeight = `${fitted.height}px`;
      if (user) { card.style.width = `${fitted.width}px`; card.style.height = ""; }
      size = { width: card.offsetWidth, height: card.offsetHeight };
      placement = place(size);
      // 并集太大、找不到不压住它的位置时，退回按当前子点选位（相机本来就是按子点取景的）。
      if (unionAnchor && (placement.oversized || popupIntersects({ x: placement.x, y: placement.y, ...size }, unionAnchor, 8))) {
        const byUnion = { anchor, highlight, placement };
        anchor = projectPopupFocus(elements, anchorIds, state, wr);
        highlight = projectPopupFocus(elements, focus, state, wr);
        placement = place(size);
        // 换子点后镜头还在飞向新子点（或被打断停在半路）时，新子点的取景主体可能整个在屏外：按它选位会把卡片藏起来，
        // 看起来就是「上下切子点时卡片消失、镜头跑到别处」（11-12 10:43）。并集仍在屏内就保留按并集的位置。
        if (!placement.visible && byUnion.placement.visible) ({ anchor, highlight, placement } = byUnion);
      }
      // 连续滑动的卡片装着整步正文、通常顶到最高：压矮时要避开整个高亮（不只是取景主体），否则长连线会被盖住。
      const avoid = deckRef.current && anchor && highlight ? (() => {
        const x = Math.min(anchor.x, highlight.x), y = Math.min(anchor.y, highlight.y);
        return { x, y, width: Math.max(anchor.x + anchor.width, highlight.x + highlight.width) - x, height: Math.max(anchor.y + anchor.height, highlight.y + highlight.height) - y };
      })() : anchor;
      if (avoid && popupIntersects({ x: placement.x, y: placement.y, ...size }, avoid, 8)) {
        const below = view.height - view.bottom - (avoid.y + avoid.height + 20), above = avoid.y - 20 - Math.max(14, view.top);
        const fit = Math.floor(Math.max(below, above));
        if (fit >= POPUP_MIN_FIT && fit < size.height) {
          card.style.maxHeight = `${fit}px`;
          const shorter = { width: card.offsetWidth, height: card.offsetHeight };
          const retry = place(shorter);
          if (!popupIntersects({ x: retry.x, y: retry.y, ...shorter }, avoid, 8)) { size = shorter; placement = retry; }
          else { card.style.maxHeight = `${fitted.height}px`; }
        }
      }
      // 横屏连续滑动卡片整步定格在右侧预留条内：贴齐右侧安全边距，不悬停在画布中间挤占后续宽子点空间。
      if (freezeKey && !pop.id && placement.visible && placement.side === "right" && wrap.clientWidth >= wrap.clientHeight) {
        const rightDockX = Math.max(POPUP_VIEW_PAD, view.width - POPUP_VIEW_PAD - size.width);
        if (rightDockX > placement.x && (!avoid || !popupIntersects({ x: rightDockX, y: placement.y, ...size }, avoid, 8))) {
          placement = { ...placement, x: rightDockX };
        }
      }
      const keepFinal = moving && deckFreezeRef.current?.key === freezeKey && !deckFreezeRef.current.provisional;
      deckFreezeRef.current = !freezeKey || !placement.visible ? null : keepFinal ? deckFreezeRef.current : { key: freezeKey, provisional: moving || framingPending, point: activePoint ?? "", x: placement.x, y: placement.y, side: placement.side, tail: placement.tail, pkey: placement.key, oversized: placement.oversized,
        maxWidth: card.style.maxWidth, maxHeight: card.style.maxHeight, width: card.style.width, height: card.style.height };
      }
      // 卡片位置定格，但指针每个子点都重新对准当前取景主体（以前沿用进入本步时的尖，切到别的子点就指着空白）。
      if (deckRef.current && placement.visible && placement.side !== "none") {
        const aim = projectPopupFocus(elements, anchorIds, state, wr);
        const t = aim && aimPopupTail({ x: placement.x, y: placement.y, ...size }, aim);
        if (t) placement = { ...placement, ...t };
      }
      if (deckRef.current) fitDeckTail(body);
      // 测试钩子：本子点停稳后（取景/避让已决定）记一笔，e2e 等它再量镜头和指针。
      if (freezeKey && !moving && !pointSettling) window.__dlDeckAim = { point: activePoint ?? null, moved: panned };
      const restored = restoredTopRef.current;
      restoredTopRef.current = null;
      // 段内偏移在卡片定好宽高、正文重排之后再换算成 scrollTop（连续滑动时前面段落的高度会随宽度变）。
      const restoredTop = restored && body ? sectionTop(body, restored.point) + restored.top : 0;
      const wantTop = restored && restored.key === pointFrameKeyRef.current ? (deckRef.current ? restoredTop : Math.max(keepTop, restoredTop)) : keepTop;
      if (body && deckRef.current && !restored && !Number.isNaN(deckGlideTo.current)) {
        // 平滑滑行途中：上面重新量了卡片尺寸（清掉宽高再夹回）时，正文中间那次布局会被夹取/滚动锚定挪位置，浏览器就把滑行停了；
        // 直接写 scrollTop 也会打断滑行（停在半路，要等 1.5s 上限才跳到目标）。所以放回原位后按（夹进新范围的）终点重新起滑。
        if (!deckGlideInput.current && (!reused || body.scrollTop !== keepTop)) {
          if (body.scrollTop !== keepTop) body.scrollTop = keepTop;
          deckGlideTo.current = Math.max(0, Math.min(body.scrollHeight - body.clientHeight, deckGlideTo.current));
          body.scrollTo({ top: deckGlideTo.current, behavior: "smooth" });
        }
      } else if (body && body.scrollTop !== wantTop) { body.scrollTop = wantTop; if (deckRef.current) deckProgTop.current = body.scrollTop; }
      // 连续滑动换子点后卡片高度会跟着当前段变，重新判断底部渐隐。
      if (body && deckRef.current) markScrollMore(body);
      if (dragged && placement.visible) {
        const { x, y } = clampDrag(dragged, size.width, size.height);
        placement = { ...placement, x, y, side: "none" };
      }
      card.dataset.dragged = String(!!dragged);
      popPlacementKey.current = placement.visible ? placement.key : null;
      card.style.left = `${Math.round(placement.x)}px`; card.style.top = `${Math.round(placement.y)}px`;
      card.style.setProperty("--tail", `${Math.round(placement.tail)}px`);
      card.dataset.side = placement.side; card.dataset.oversized = String(placement.oversized);
      card.style.visibility = placement.visible ? "visible" : "hidden";
      card.inert = !placement.visible;
      if (!placement.visible && card.contains(document.activeElement)) wrap.focus({ preventScroll: true });
      // 本步内挪开卡片不改镜头避让的边（不触发重新取景）：卡片挪位永远不带动镜头。
      if (!replaced && !(reused && freezeKey)) popInsetSide.current = placement.side === "none" ? defaultPopSide() : placement.side;
      if (deckMoveCount.current.key !== freezeKey) deckMoveCount.current = { key: freezeKey, n: 0 };
      if (replaced) deckMoveCount.current.n++;
      if (deckPanCount.current.key !== freezeKey) deckPanCount.current = { key: freezeKey, n: 0 };
      if (panned) deckPanCount.current.n++;
      card.dataset.deckMoves = String(deckMoveCount.current.n);
      card.dataset.deckPans = String(deckPanCount.current.n);
      syncViewInsets();
    };
    const schedule = () => { if (active && !raf) raf = requestAnimationFrame(measure); };
    measure();
    const off = api.onChange(schedule);
    const ro = new ResizeObserver(schedule);
    if (popCardRef.current) ro.observe(popCardRef.current);
    if (wrapRef.current) ro.observe(wrapRef.current);
    window.addEventListener("resize", schedule);
    return () => { active = false; off(); ro.disconnect(); cancelAnimationFrame(raf); window.clearTimeout(deckRecheck); window.removeEventListener("resize", schedule); };
  }, [api, lesson, step, activePoint, pop, compact, diagram, sceneTick, pointPlan, shownPointFrame, linkFocus, focusCleared, teachingTick, syncViewInsets, popupSize, cardDragTick, shownTick, cameraNavigation]);
  // 用户自己拖/滚/捏画布时卡片跟着锚点重放（不沿用整步固定的位置）；卡片里的滚动不算。
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const mark = (event: Event) => {
      if ((event.target as Element | null)?.closest?.(".dl-pr-card")) return;
      if (event.type === "pointermove" && !(event as PointerEvent).buttons) return;
      deckUserCam.current = performance.now();
    };
    wrap.addEventListener("pointermove", mark, true); wrap.addEventListener("wheel", mark, { capture: true, passive: true });
    document.addEventListener("gesturechange", mark, true);
    return () => { wrap.removeEventListener("pointermove", mark, true); wrap.removeEventListener("wheel", mark, true); document.removeEventListener("gesturechange", mark, true); };
  }, [api]);
  // 正文上下渐隐：内容或卡片尺寸变化后重新判断上下是否还有内容。
  React.useLayoutEffect(() => {
    const body = compact ? null : narrationScrollRef.current;
    if (!body) return;
    const update = () => { fitDeckTail(body); markScrollMore(body); };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(body); for (const child of Array.from(body.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [compact, pop, pointFrameKey, pointPlan, shownPointFrame, lesson, teachingTick]);
  const markDeckGlideInput = useCallback(() => {
    if (!Number.isNaN(deckGlideTo.current)) deckGlideInput.current = true;
  }, []);
  // 连续滑动卡片滚轮切子点：短步内容装得下一屏（不可滚动）时直接用滚轮切换上/下子点并阻止事件漏给底层画布；
  // 可滚动卡片保持原生滚动，到达顶/底后继续推也可切换。跨同一步换图时保留手势冷却，避免单次手势连跳。
  useEffect(() => {
    deckWheelStateRef.current = createDeckWheelState();
    const card = popCardRef.current;
    if (compact || !pop || !card) return;
    const canScrollY = (el: HTMLElement | null, dy: number) => !!el && el.scrollHeight > el.clientHeight + 2
      && ((dy < 0 && el.scrollTop > 1) || (dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 2));
    const onWheel = (event: WheelEvent) => {
      if (!deckRef.current) return;
      const target = event.target as Element | null;
      const pinned = target?.closest(".dl-pr-frame-pinned") as HTMLElement | null;
      if (canScrollY(pinned, event.deltaY)) return;
      const pre = target?.closest("pre") as HTMLElement | null;
      if (canScrollY(pre, event.deltaY) || (event.shiftKey && !!pre && pre.scrollWidth > pre.clientWidth + 2)) return;
      const body = narrationScrollRef.current;
      const currentLesson = lessonRef.current;
      if (!body || !currentLesson) return;
      const neighbors = stepItemNeighbors(currentLesson.steps, stepRef.current, activePointRef.current);
      const decision = decideDeckWheel(deckWheelStateRef.current, {
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        scrollTop: body.scrollTop,
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
        hasPrev: !!neighbors.previous,
        hasNext: !!neighbors.next,
        now: performance.now(),
      });
      if ((decision.action === "native" || (decision.action === "consume" && !decision.preventDefault))
        && target && body.contains(target)) {
        markDeckGlideInput();
      }
      if (decision.preventDefault) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (decision.action !== "step") return;
      const nextTarget = decision.dir === 1 ? neighbors.next : neighbors.previous;
      if (!nextTarget) return;
      if (activeFilterRef.current) pickPointRef.current(nextTarget.stepId, nextTarget.pointId, false, true);
      else pickFromTocRef.current(nextTarget.stepId, nextTarget.pointId);
    };
    card.addEventListener("wheel", onWheel, { passive: false });
    return () => card.removeEventListener("wheel", onWheel);
  }, [compact, popOpen, step, markDeckGlideInput]);
  // 目录面板非模态；Esc、选择或点外面关闭后回到入口，Tab 沿正常文档顺序走。
  React.useLayoutEffect(() => {
    if (compact || !popTocOpen) return;
    tocRef.current?.querySelector<HTMLButtonElement>(".dl-pr-toc-close")?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || searchOpenRef.current || openTermRef.current || document.getElementById("dl-settings-menu")) return;
      event.preventDefault(); event.stopImmediatePropagation(); setPopTocOpen(false);
    };
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("keydown", key, true); popTocButtonRef.current?.focus({ preventScroll: true }); };
  }, [compact, popTocOpen]);
  // 嵌入全屏下，所有浮层/卡片/目录/菜单都已关闭时，按 Esc 通知宿主退出全屏。
  useEffect(() => {
    if (!embedFs.on || pop || popTocOpen || drawerOpen || openTerm || searchOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (searchOpenRef.current || openTermRef.current || document.getElementById("dl-settings-menu")) return;
      const el = event.target as HTMLElement | null;
      if (el?.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
      event.preventDefault();
      embedFs.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedFs.on, embedFs.toggle, pop, popTocOpen, drawerOpen, openTerm, searchOpen]);
  // 锚到正在读的那一段（scrollTop 所在段），而不是当前子点：滚动跟随换子点前后、前面某段变高时都能放回。
  const anchorDeckAt = (scroll: HTMLElement) => {
    let point: string | null = null, top = 0;
    for (const sec of scroll.querySelectorAll<HTMLElement>(".dl-pr-sec")) {
      const id = sec.dataset.point ?? null, t = sectionTop(scroll, id);
      if (!id || (point && t > scroll.scrollTop + 1)) break;
      point = id; top = t;
    }
    deckAnchor.current = point ? { step: stepRef.current, point, rel: scroll.scrollTop - top, secTop: top } : null;
  };
  const reanchorDeck = (scroll: HTMLElement) => {
    const a = deckAnchor.current;
    if (!deckRef.current || labelOnlyRef.current || !a || a.step !== stepRef.current || !scroll.isConnected || scroll !== narrationScrollRef.current) return false;
    if (!scroll.querySelector(`.dl-pr-sec[data-point=${JSON.stringify(a.point)}]`)) return false;
    const top = sectionTop(scroll, a.point);
    const gliding = !Number.isNaN(deckGlideTo.current);
    const want = Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight, top + a.rel));
    const needPending = !!a.pendingAlign && Math.abs(scroll.scrollTop - want) >= 1;
    if (!gliding && !needPending && Math.abs(top - a.secTop) < 1) return false;
    a.secTop = top;
    if (a.pendingAlign && Math.abs(want - (top + a.rel)) < 1) a.pendingAlign = false;
    if (gliding) {
      if (Math.abs(want - deckGlideTo.current) < 1) return false;
      deckGlideTo.current = want;
      if (!deckGlideInput.current) scroll.scrollTo({ top: want, behavior: "smooth" });
    } else if (Math.abs(scroll.scrollTop - want) >= 1) { scroll.scrollTop = want; deckProgTop.current = scroll.scrollTop; }
    return true;
  };
  const snapDeckGlide = (scroll: HTMLElement) => {
    const to = deckGlideTo.current;
    deckGlideTo.current = Number.NaN;
    scroll.scrollTop = to; deckProgTop.current = scroll.scrollTop;
    anchorDeckAt(scroll);
  };
  const onReaderBodyScroll = (scroll: HTMLElement) => {
    if (!deckRef.current) { if (!labelOnlyRef.current) lectureScroll.current.set(pointFrameKey, scroll.scrollTop); return; }
    // 卡片刚打开、还没记过：当作从顶部开始。
    const previous = spyBottom.current ?? { top: 0, latched: false };
    const atBottom = scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2;
    const scrolledToBottom = atBottom && (previous.latched || (Number.isNaN(deckGlideTo.current) && scroll.scrollTop > previous.top + 0.5));
    spyBottom.current = { top: scroll.scrollTop, latched: scrolledToBottom };
    if (labelOnlyRef.current) return;
    // 平滑滚动途中不记位置、不跟随（目标子点已经定了）：到达目标或超过上限时间才恢复跟随。
    if (!Number.isNaN(deckGlideTo.current)) {
      const arrived = Math.abs(scroll.scrollTop - deckGlideTo.current) < 1;
      const capped = performance.now() >= deckScrollingUntil.current;
      if (!arrived && capped && !deckGlideInput.current) { snapDeckGlide(scroll); return; }
      if (arrived || capped) {
        deckGlideTo.current = Number.NaN;
        if (arrived) { deckProgTop.current = scroll.scrollTop; return; }
        deckProgTop.current = Number.NaN; deckAnchor.current = null;
      } else {
        // 用户打断后可能没有后续 scroll 事件，按原截止时刻和实际阅读位置收尾。
        if (!deckGlideTimer.current) scheduleGlideCheck(scroll, Math.max(0, deckScrollingUntil.current - performance.now()) + 20);
        return;
      }
    }
    // 段落刚重排（锚点段的位置变了）：这次 scroll 是重排/夹取带来的，不是用户滚的，按锚点放回去，不记位置、不跟随。
    if (reanchorDeck(scroll)) {
      spyBottom.current = { top: scroll.scrollTop, latched: previous.latched && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2 };
      return;
    }
    if (Math.abs(scroll.scrollTop - deckProgTop.current) < 1) return;
    anchorDeckAt(scroll);
    deckProgTop.current = Number.NaN;
    const line = scroll.scrollTop + Math.min(48, scroll.clientHeight * 0.25);
    let hit: HTMLElement | null = null;
    for (const sec of scroll.querySelectorAll<HTMLElement>(".dl-pr-sec")) { if (sectionTop(scroll, sec.dataset.point ?? null) <= line) hit = sec; else break; }
    // 滚到底时最后一个子点也要能成为当前项。
    if (scrolledToBottom) hit = scroll.querySelector<HTMLElement>(".dl-pr-sec:last-of-type") ?? hit;
    const id = hit?.dataset.point ?? scroll.querySelector<HTMLElement>(".dl-pr-sec")?.dataset.point ?? null;
    if (id && id !== activePointRef.current) {
      // 节流（不是去抖）：连续滑动时最多每 140ms 换一次子点。原来每个 scroll 事件都重置计时器，
      // 触摸/惯性滚动事件间隔 <140ms，计时器一直触发不了，停下时直接从 1/7 跳到 7/7（11-11 第六轮定位）。
      spyPendingId.current = id;
      if (spyTimer.current) return;
      const fromStep = stepRef.current, fromDiagram = diagramRef.current;
      const timer = window.setTimeout(() => {
        if (spyTimer.current !== timer) return;
        spyTimer.current = 0;
        const id = spyPendingId.current; spyPendingId.current = null;
        // 卡片已关（Esc、点空白等任何关闭路径）就丢弃，否则关掉后还会换子点、动镜头、重新打开。
        if (!id || activePointRef.current === id || !deckRef.current || !popCardRef.current?.isConnected) return;
        // 排队期间换了步，或目标子点已不属于当前步：丢弃。
        if (lessonRef.current !== lesson || stepRef.current !== fromStep || diagramRef.current !== fromDiagram) return;
        const target = normalPoints(lesson?.steps.find(item => item.id === fromStep)?.points).find(item => item.id === id);
        if (!target) return;
        spyPointRef.current = id;
        // 滚动跟随选中的子点：把此刻在它段里的偏移记下来（之后没有新的 scroll 事件也不丢）。
        const reading = narrationScrollRef.current;
        if (reading && !labelOnlyRef.current) lectureScroll.current.set(`${fromStep}:${id}:${diagramRef.current}`, Math.max(0, reading.scrollTop - sectionTop(reading, id)));
        if (reading) anchorDeckAt(reading);
        const keepSide = popInsetSide.current, keepKey = popPlacementKey.current;
        pickPointRef.current(stepRef.current, id, false, true);
        // 滚动跟随只换高亮和流动边：新高亮还在可见区里就不动镜头；超出可见区才按正常取景移过去。卡片位置沿用。
        popInsetSide.current = keepSide; popPlacementKey.current = keepKey;
        const wrap = wrapRef.current;
        // 筛选中选中框时 pickPoint 已改成只按框平移（框在屏内就不动），不再另判。
        if (api && wrap && target?.focus?.length && !clickPan.current) {
          const wr = wrap.getBoundingClientRect(), box = projectPopupFocus(api.getSceneElements(), target.focus, api.getAppState(), wr);
          const cr = popCardRef.current?.getBoundingClientRect();
          const underCard = !!cr && !!box && popupIntersects({ x: cr.left - wr.left, y: cr.top - wr.top, width: cr.width, height: cr.height }, box, 4);
          if (box && !underCard && box.x >= 0 && box.y >= 0 && box.x + box.width <= wr.width && box.y + box.height <= wr.height) skipNextCamera.current = true;
        }
      }, 140);
      spyTimer.current = timer;
    } else {
      // 节流窗口内滑进别的段又滑回当前段：撤销排队中的切换。
      if (spyTimer.current) { window.clearTimeout(spyTimer.current); spyTimer.current = 0; spyPendingId.current = null; }
      if (!labelOnlyRef.current) lectureScroll.current.set(pointFrameKey, readerOffset(scroll));
    }
  };
  readerScrollRef.current = onReaderBodyScroll;
  // 段落重排（卡片宽度变、图片/字体晚到）后按阅读锚点放回原处；滑行途中则把滑行终点改到重排后的位置。
  useEffect(() => {
    const scroll = narrationScrollRef.current;
    if (!scroll || !pop || compact || typeof ResizeObserver === "undefined") return;
    const reanchor = () => { reanchorDeck(scroll); };
    const ro = new ResizeObserver(reanchor);
    ro.observe(scroll);
    for (const sec of scroll.querySelectorAll(".dl-pr-sec")) ro.observe(sec);
    const pad = scroll.querySelector(".dl-pr-tailpad");
    if (pad) ro.observe(pad);
    const kinds = ["touchstart", "touchmove", "pointerdown", "keydown"] as const;
    for (const k of kinds) scroll.addEventListener(k, markDeckGlideInput, { passive: true });
    return () => { ro.disconnect(); for (const k of kinds) scroll.removeEventListener(k, markDeckGlideInput); };
  }, [pop, compact, step, lesson, diagram, activePoint, markDeckGlideInput]);

  const popupReader = (() => {
    const cur = lesson?.steps.find(s => s.id === step);
    const point = activePoint ? cur?.points?.find(p => p.id === activePoint) : undefined;
    const pts = normalPoints(cur?.points);
    const pointIndex = pts.findIndex(p => p.id === activePoint);
    const content = point ? readerPointContent(point) : { text: cur?.narration, more: cur?.analysis?.trim() ? cur.analysis : undefined };
    const plain = (md?: string) => (md ?? "").split(/\n\s*\n/).map(x => x.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`>#]+/g, "").replace(/^\s*[-+]\s+/gm, "").trim()).find(Boolean) ?? "";
    const ei = edgeInfo(pop?.id);
    const edgeOnly = !!ei && !pop?.refs.length;
    // 不在任何步骤里的框：卡片只显示框自身的标签（第一行做标题，其余行做正文）。
    const nodeItem = !ei && pop?.id && !pop.refs.length ? lesson?.nodes.find(x => x.id === pop.id) ?? lesson?.groups?.find(x => x.id === pop.id) : undefined;
    labelOnlyRef.current = !!nodeItem;
    const nodeLines = nodeItem ? (nodeItem.label || nodeItem.id).split("\n").map(line => line.trim()).filter(Boolean) : [];
    const filterIndex = activeFilter ? activeFilter.stops.findIndex(stop => stop.stepId === step) : -1;
    const filterStops = filterIndex >= 0 ? activeFilter!.stops : null;
    const teachingFrame = teachingRun.current?.frame;
    const frameText = teachingFrame ? undefined : pointFrameList[shownPointFrame]?.text;
    const title = nodeItem ? nodeLines[0] ?? nodeItem.id : edgeOnly ? ei.tip : point ? (isOverviewPoint(point) ? ovTitle(point.title, locale) : plainTitle(point.title)) : displayTitle(cur?.title ?? "");
    const summary = nodeItem ? nodeLines.slice(1).join(" ") : edgeOnly ? ei.label || t("noConnectionExplanation") : plain(frameText ?? content?.text) || plain(content?.more);
    const hasMore = !nodeItem && (!!content?.text || !!content?.more || !!frameText || !!ei);
    const progress = filterStops ? `${activeFilter!.label} · ${filterIndex + 1}/${filterStops.length} · ${t("step", { step })}`
      : nodeItem ? t("diagramAnnotation") : `${t("step", { step })}${pointIndex >= 0 ? t("pointProgress", { point: pointIndex + 1, total: pts.length }) : ""}`;
    // 子点切换留给键盘 ↑↓、滑动、右侧竖点和目录；卡片标题行不再放上下箭头。
    const items = cur && lesson ? stepItems(lesson.steps, cur.id, locale) : [];
    const keepFilter = (target: { stepId: number; pointId: string | null }) => {
      if (activeFilter) pickPoint(target.stepId, target.pointId, false, true); else pickFromToc(target.stepId, target.pointId);
    };
    const itemIndex = items.findIndex(item => item.pointId === activePoint);
    // 连续滑动：普通子点、不是讲解动画/框标签/线说明，且本步至少两个子点（手机卡片另有实现）。
    const deck = !compact && !nodeItem && !edgeOnly && !teachingFrame && pointIndex >= 0 && pts.length > 1;
    deckRef.current = deck;
    if (slideDir.current.key !== pointFrameKey) {
      const last = slideDir.current;
      slideDir.current = { key: pointFrameKey, dir: last.step === step && last.index !== undefined && itemIndex >= 0 ? Math.sign(itemIndex - last.index) : 0, step, index: itemIndex };
    }
    const hasCustomCardLayout = Boolean(popupSize || (!compact && cardDragRef.current?.key === `${step}:${diagram}`));
    return <>
      {pop && cur && <div ref={popCardRef} {...touchPanel} className={`dl-pr-card dl-float${items.length > 1 && !nodeItem && !edgeOnly ? " has-vdots" : ""}${popupSize ? " sized" : ""}`}
        data-side="none" data-step={step} data-point={activePoint ?? ""} data-tag={pointIndex >= 0 ? `${step}.${pointIndex + 1}` : String(step)}
        role="dialog" aria-labelledby="dl-reader-title" aria-describedby="dl-reader-summary">
        <div className="dl-pr-head" onPointerDown={startCardDrag} onDoubleClick={event => {
          if ((event.target as HTMLElement).closest("button, a, input")) return;
          if (hasCustomCardLayout) resetCardLayout();
        }}>
          <div className="dl-pr-heading"><h2 id="dl-reader-title" className={`dl-pr-title dl-pop-title${deck ? " dl-pr-title-hidden" : ""}`} title={title}>{title}</h2>
            <div className="dl-pr-count" aria-live="polite">{progress}</div></div>
          {hasCustomCardLayout && <button type="button" className="dl-pr-reset" aria-label={t("resetCardLayout")} title={t("resetCardLayout")}
            onPointerDown={event => event.stopPropagation()} onClick={resetCardLayout}>
            <svg className="dl-pr-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3.5 7A4.5 4.5 0 1 1 5 11.2" /><path d="M3.5 3.5V7H7" />
            </svg>
          </button>}
        </div>
        {/* 摘要只给读屏当对话框描述；视觉上标题下面直接是完整正文（一个阅读流，超出在卡内滚动）。 */}
        <p id="dl-reader-summary" className="dl-pr-summary-hidden">{summary}</p>
        {items.length > 1 && !nodeItem && !edgeOnly && <div className="dl-pr-vdots" role="group" aria-label={t("stepPoints")}>
          {items.map((item) => <button type="button" key={item.pointId ?? "-"} data-point={item.pointId ?? ""} className={`dl-pr-vdot${item.pointId === activePoint ? " on" : ""}`}
            aria-label={item.label} title={item.pointId === null ? displayTitle(cur.title) : plainTitle(cur.points?.find(p => p.id === item.pointId)?.title ?? item.label)} aria-current={item.pointId === activePoint ? "step" : undefined}
            onClick={() => keepFilter(item)} />)}
        </div>}
        {(["nw", "ne", "sw", "se"] as const).map(corner => <span key={corner} className={`dl-pr-resize dl-pr-resize-${corner}`} aria-hidden="true"
          onPointerDown={event => startPopupResize(event, corner)} />)}
        {deck && frameText && <div className="dl-point-frame-text dl-pr-frame-pinned"><MarkdownBody text={frameText} components={mdComponents} views={narrationViews} /></div>}
        <div id="dl-reader-body" ref={narrationScrollRef} className="dl-pr-body dl-pop-body step-card-narration" onScroll={event => { onReaderBodyScroll(event.currentTarget); markScrollMore(event.currentTarget); }} tabIndex={0} role="region" aria-label={t("explanationContent")}>
          {!hasMore && summary && <p>{summary}</p>}
          {!nodeItem && !deck && frameText && <div className="dl-point-frame-text"><MarkdownBody text={frameText} components={mdComponents} views={narrationViews} /></div>}
          {ei && <div className="dl-pop-edge" data-edge={ei.id}><div className="dl-pop-edge-route"><LineSwatch style={ei.style} color={ei.color} strokeColor={ei.stroke} /><b>{ei.from}</b> → <b>{ei.to}</b></div><div className="dl-pop-edge-label">{ei.label || t("unlabeledConnection")}</div></div>}
          {deck ? <>{pts.map((p, i) => {
            const on = p.id === activePoint, c = readerPointContent(p);
            return <section key={p.id} className={`dl-pr-sec${on ? " on" : ""}`} data-point={p.id} data-current={on ? "true" : undefined} aria-label={t("point", { step, point: i + 1 })}
              onPointerDown={event => {
                if (on || event.button) { secPointerRef.current = null; return; }
                secPointerRef.current = {
                  pointerId: event.pointerId,
                  pointId: p.id,
                  x: event.clientX,
                  y: event.clientY,
                  scrollTop: narrationScrollRef.current?.scrollTop ?? 0,
                  moved: false,
                  gliding: !Number.isNaN(deckGlideTo.current) && Math.abs((narrationScrollRef.current?.scrollTop ?? 0) - deckGlideTo.current) > 1,
                };
              }}
              onPointerMove={event => {
                const down = secPointerRef.current;
                if (down && down.pointerId === event.pointerId && down.pointId === p.id && !down.moved
                  && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) down.moved = true;
              }}
              onPointerCancel={event => {
                if (secPointerRef.current?.pointerId === event.pointerId) secPointerRef.current = null;
              }}
              onClick={event => {
                const down = secPointerRef.current;
                secPointerRef.current = null;
                if (on || event.defaultPrevented) return;
                if (event.detail > 0 && (!down || down.pointId !== p.id || down.gliding || down.moved
                  || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4
                  || Math.abs((narrationScrollRef.current?.scrollTop ?? 0) - down.scrollTop) > 2)) return;
                if ((event.target as Element | null)?.closest("a, button, input, textarea, select, summary, [role='button'], [role='link']")) return;
                if (window.getSelection()?.toString().trim()) return;
                keepFilter({ stepId: cur.id, pointId: p.id });
              }}>
              {/* 小节结构与是否当前无关（11-11 第八轮）：当前段少一行标题会让后面的段上移，阅读线落回上一段，慢滚时 4→3→4 来回跳。 */}
              <h3 className="dl-pr-sec-title">{plainTitle(p.title)}</h3>
              {on ? htmlExplanation(p, (c?.text || c?.more) ? <MarkdownBody text={readerText(c.text, c.more)} components={readerComponents} views={narrationViews} /> : null) : (c?.text || c?.more) && <MarkdownBody text={readerText(c.text, c.more)} components={readerComponents} />}
            </section>;
          })}<div className="dl-pr-tailpad" aria-hidden="true" /></> : !edgeOnly && !nodeItem && <>
            {htmlExplanation(point ?? cur, (content?.text || content?.more) ? <MarkdownBody text={readerText(content?.text, content?.more)} components={readerComponents} views={narrationViews} /> : null)}
          </>}
          {!point && !nodeItem && !!cur.points?.length && <div className="dl-pop-sublist" aria-label={t("stepPoints")}>
            {cur.points.map(p => <button type="button" className="dl-pop-sub" key={p.id} data-point={p.id}
              onClick={() => pickFromToc(cur.id, p.id)}>{isOverviewPoint(p) ? ovTitle(p.title, locale) : plainTitle(p.title)}</button>)}
          </div>}
        </div>
      </div>}
      <div {...touchPanel} ref={popBarRef} className="dl-pr-bar" role="group" aria-label={t("steps")} aria-description={lesson?.title}>
        {!hideChrome && <button type="button" ref={popTocButtonRef} className="dl-pr-toc-btn" aria-label={t("contents")} aria-current={popTocOpen || undefined} aria-expanded={popTocOpen} aria-controls="dl-popup-toc"
          onClick={() => setPopTocOpen(v => !v)} data-tip={t("contents")}>
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden focusable="false"><path d="M3 4h10M3 8h10M3 12h7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        </button>}
        {activeFilter && <div className="dl-pr-filter" role="status" aria-label={t("filterStatus", { name: activeFilter.label, count: activeFilter.stops.length })}>
          <span className="dl-pr-filter-name" title={activeFilter.label}>{activeFilter.label}</span><span className="dl-pr-filter-n"> · {t("stepCount", { count: activeFilter.stops.length })}</span>
          <button type="button" className="dl-pr-filter-x" aria-label={t("showAllSteps")} title={t("showAllStepsHint")} onClick={() => setNodeFilter(null)}>
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden focusable="false"><path d="M3 3l6 6M9 3l-6 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
        </div>}
        <div className={`dl-pr-dots${activeFilter ? " filtered" : ""}`} aria-label={t("stepSelection")}>
          {steps.map(s => {
            const stop = activeFilter?.stops.find(item => item.stepId === s.id);
            return <button type="button" key={s.id} data-step={s.id} className={`dl-pr-dot${s.id === step ? " on" : s.id < step ? " done" : ""}${activeFilter ? stop ? " hit" : " dim" : ""}`}
              title={displayTitle(s.title)} aria-label={t("stepLabel", { step: s.id, title: displayTitle(s.title) })} aria-current={s.id === step ? "step" : undefined}
              onClick={() => { if (stop) { goStopRef.current(stop); return; } // 桌面/iPad 点横条和 ←→ 一样进入该步第一个子点（连续滑动），停在步首卡时卡片没有可滑的小节（11-11 21:39）。
                const entry = !compact && lesson && stepItems(lesson.steps, s.id).length >= 2 ? stepEntry(lesson.steps, s.id) : null; pickFromToc(s.id, entry?.pointId ?? null); }}>{stop && <span className="dl-pr-dot-n">{s.id}</span>}</button>;
          })}
        </div>
      </div>
      {!hideChrome && popTocOpen && <div className="dl-pr-toc-mask" onClick={() => setPopTocOpen(false)} aria-hidden="true" />}
      {!hideChrome && popTocOpen && <nav {...touchPanel} className="dl-pr-toc dl-toc" id="dl-popup-toc" aria-label={t("contents")} ref={tocRef}>
        <div className="dl-pr-toc-head"><b title={lesson?.title}>{lesson?.title || t("noExplainer")}</b><button type="button" className="dl-pr-toc-close" onClick={() => setPopTocOpen(false)} aria-label={t("closeContents")}>×</button></div>
        {tocList}
      </nav>}
    </>;
  })();
  const termEntry = openTerm && lesson?.glossary && Object.hasOwn(lesson.glossary, openTerm.id) ? lesson.glossary[openTerm.id] : null;

  return (
    <div className="app viewer" data-theme={theme} data-overview={overviewStart ? "1" : undefined} data-chrome={hideChrome ? "0" : undefined}>
      <main className="workspace">
        <div className={`canvas-wrap canvas-wrap-full${(compact || overviewStart) && drawerOpen ? " dl-drawer-open" : ""}`} ref={wrapRef}
          tabIndex={0} aria-label={t("canvas")}>
          <div ref={tipRef} className="dl-edge-tip" role="tooltip" hidden />
          {/* 连接状态在左上角，只显示小圆点（11-11 09:38）；右上角只剩设置。 */}
          {!hideChrome && !compact && STREAM_MODE && pageContentForHost(window.location.hostname).kind !== "static" && <div {...touchPanel} className="dl-status-slot"><StreamStatusBadge status={streamStatus} hasLesson={hasLesson} onRetry={() => streamViewer.current?.retry()} /></div>}
          {!hideChrome && !compact && <div {...touchPanel} className="dl-corner" role="group" aria-label={t("canvasSettings")}>
            {overviewStart && hasLesson && <button type="button" className="dl-corner-btn dl-overview-toc" onClick={toggleToc} aria-expanded={drawerOpen} aria-controls="dl-toc-panel" aria-label={t("contents")} title={t("contents")}>{t("contents")}</button>}
            <SettingsMenu theme={theme} onToggleTheme={toggleTheme} fontStyle={fontStyle} onChangeFontStyle={changeFontStyle} onOpenSearch={hasLesson ? target => { if (teachingRun.current) teaching.current?.cancel("navigation"); openSearch(target); } : undefined} onCopyLink={hasLesson && !viewParams.embed ? handleCopyPositionLink : undefined} />
          </div>}
          {multi && (
            <DiagramTabs ref={diagramTabsRef} diagrams={diagrams} diagram={diagram} narrow={narrow} onSelect={manualDiagram} />
          )}
          {multi && currentCanvasLesson && ![...currentCanvasLesson.nodes, ...currentCanvasLesson.edges, ...(currentCanvasLesson.groups || [])].length && (
            <div className="dl-diagram-empty" role="status">{t("emptyDiagram")}</div>
          )}
          {canvas}
          {!CLOUD_MODE && <TeachingActions ref={teaching}
            getScope={() => sessionId.current && sessionRevision.current ? { sessionId: sessionId.current, courseRevision: sessionRevision.current, diagramId: diagramRef.current } : null}
            getDiagram={() => lessonRef.current ? diagramLesson(lessonRef.current, diagramRef.current) : null}
            playFrame={playTeachingFrame} reset={resetTeaching} />}
          {api && sceneLesson && hasNoteContent && <NoteLayer api={api} lesson={sceneLesson} diagram={diagram} step={step} point={activePoint}
            sceneTick={sceneTick} />}
          {api && sceneLesson && !!sequence.length && <SequenceLayer api={api} lesson={sceneLesson} diagram={diagram} sceneTick={sceneTick} />}
          {!hideChrome && <div {...touchPanel} className="dl-zoom" ref={zoomRef} role="group" aria-label={t("canvasTools")}>
            {hasLesson && <button type="button" className="dl-code-toggle dl-icon-btn" onClick={fitAll} aria-label={t("fitDiagram")} data-tip={t("fitDiagram")}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></svg></button>}
            <button type="button" className="dl-zoom-step dl-icon-btn" onClick={() => zoomCanvas(1 / 1.2)} aria-label={t("zoomOut")} data-tip={t("zoomOut")}>−</button>
            <span className="dl-zoom-value">{zoomPercent}%</span>
            <button type="button" className="dl-zoom-step dl-icon-btn" onClick={() => zoomCanvas(1.2)} aria-label={t("zoomIn")} data-tip={t("zoomIn")}>＋</button>
            {embedFs.supported && <button type="button" className="dl-icon-btn dl-fs-toggle" onClick={embedFs.toggle} aria-pressed={embedFs.on} aria-label={t(embedFs.on ? "exitFullscreen" : "enterFullscreen")} data-tip={t(embedFs.on ? "exitFullscreen" : "enterFullscreen")}>
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                {embedFs.on ? <path d="M6.5 2.5v4h-4M9.5 2.5v4h4M6.5 13.5v-4h-4M9.5 13.5v-4h4" /> : <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />}
              </svg>
            </button>}
          </div>}
          {compact && narration}
          {!compact && !overviewStart && popupReader}

          {!hideChrome && compact && <div {...touchPanel} ref={compactToolsRef} className="dl-compact-tools">
            {STREAM_MODE && pageContentForHost(window.location.hostname).kind !== "static" && <div className="dl-stream-slot"><StreamStatusBadge status={streamStatus} hasLesson={hasLesson} onRetry={() => streamViewer.current?.retry()} /></div>}
            <button ref={tocFabRef} type="button" className="dl-toc-fab" onClick={toggleToc} aria-expanded={drawerOpen} aria-controls="dl-toc-panel">{t("contents")} {hasLesson ? `${overviewStart ? 0 : step}/${steps.length}` : "0/0"}</button>
          </div>}
          {!hideChrome && (compact || overviewStart) && drawerOpen && <div className="dl-drawer-mask" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}
          {!hideChrome && (compact || overviewStart) && drawerOpen && (
            <div {...touchPanel} id="dl-toc-panel" ref={tocRef} className="dl-toc" role="dialog" aria-modal={(!openTerm && !searchOpen) || undefined} aria-label={t("contents")}>
              <div className="dl-toc-head">
                <div className="dl-toc-meta">
                  {hasLesson ? (
                    <>
                      <strong className="dl-toc-title" title={lesson!.title}>{lesson!.title}</strong>
                      <span className="dl-toc-count">{overviewStart ? 0 : step}/{steps.length}</span>
                    </>
                  ) : (
                    <span className="dl-toc-empty-label">{t("noExplainer")}</span>
                  )}
                  <button type="button" className="dl-toc-collapse" onClick={toggleToc} title={t("closeContents")} aria-label={t("closeContents")}>—</button>
                </div>
                <div className={`dl-toc-controls controls${compact ? " dl-toc-controls-compact" : ""}`}>
                  {compact ? (
                    <>
                      <div className="dl-toc-controls-row">
                        <div className="dl-toc-language" role="group" aria-labelledby="dl-toc-language-label">
                          <span id="dl-toc-language-label">{t("language")}</span>
                          <div className="dl-seg dl-locale-seg" role="radiogroup" aria-labelledby="dl-toc-language-label">
                            <button type="button" role="radio" aria-checked={locale === "zh"} className="dl-seg-btn"
                              aria-label={translate("zh", "languageChinese")} onClick={() => setLocale("zh")}>{translate("zh", "languageChinese")}</button>
                            <button type="button" role="radio" aria-checked={locale === "en"} className="dl-seg-btn"
                              aria-label={translate("en", "languageEnglish")} onClick={() => setLocale("en")}>{translate("en", "languageEnglish")}</button>
                          </div>
                        </div>
                        <ThemeToggle theme={theme} onToggle={toggleTheme} />
                      </div>
                      <div className="dl-toc-controls-row">
                        <div className="dl-toc-font" role="group" aria-labelledby="dl-toc-font-label">
                          <span id="dl-toc-font-label">{t("fontStyle")}</span>
                          <div className="dl-seg dl-text-seg" role="radiogroup" aria-labelledby="dl-toc-font-label"
                            onKeyDown={event => handleFontRadioKey(event, fontStyle, changeFontStyle, true)}>
                            <button type="button" role="radio" aria-checked={fontStyle === "hand"} className="dl-seg-btn"
                              onClick={() => changeFontStyle("hand")}>{t("fontHandDrawn")}</button>
                            <button type="button" role="radio" aria-checked={fontStyle === "normal"} className="dl-seg-btn"
                              onClick={() => changeFontStyle("normal")}>{t("fontNormal")}</button>
                          </div>
                        </div>
                        {hasLesson && <button type="button" className="dl-toc-search-btn" onClick={() => openSearch(tocFabRef.current)} aria-label={t("searchExplanation")}>{t("searchExplanation")}</button>}
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="dl-toc-controls-gap" aria-hidden />
                      {hasLesson && <button type="button" className="dl-toc-search-btn" onClick={() => openSearch(tocFabRef.current)} aria-label={t("searchExplanation")}>{t("searchExplanation")}</button>}
                      <ThemeToggle theme={theme} onToggle={toggleTheme} />
                    </>
                  )}
                </div>
                {hasLesson && (
                  <div className="progress" aria-hidden>
                    <div style={{ width: `${(step / steps.length) * 100}%` }} />
                  </div>
                )}
              </div>
              {tocList}
            </div>
          )}
        </div>
      </main>
      {openTerm && termEntry && (
        <GlossaryPopover term={openTerm} entry={termEntry} compact={compact} popoverRef={termPopoverRef} markScrollMore={markScrollMore} onClose={closeTerm}>
          <MarkdownBody text={termEntry.md} components={mdComponents} />
        </GlossaryPopover>
      )}
      {searchOpen && lesson && <SearchPalette lesson={lesson} onSelect={handleSearchSelect} onClose={closeSearch} />}
    </div>
  );
}

applyThemeAttr(initialTheme());
if (viewParams.embed) document.documentElement.dataset.embed = "1";
if (viewParams.embed && !viewParams.chrome) document.documentElement.dataset.chrome = "0";
createRoot(document.getElementById("root")!).render(<I18nProvider initialLocale={viewParams.lang ?? undefined}><App /></I18nProvider>);
