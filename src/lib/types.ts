export type NodeShape = 'rectangle' | 'ellipse' | 'diamond';
export type LayoutDirection = 'TB' | 'LR' | 'BT' | 'RL';

export interface ParallelSpec {
  kind: 'pool' | 'loop' | 'thread';
  n?: number;
  label?: string;
}

/** Legacy authored route metadata. Playback still uses step/point demo. */
export interface LessonFlowHop { edge: string; step: number; label: string; code?: string; reverse?: boolean }
export interface LessonFlow { id: string; title: string; hops: LessonFlowHop[] }
export interface LessonDiagram { id: string; title: string; short?: string; kind?: "module" | "detail"; direction?: LayoutDirection; flows?: LessonFlow[] }

export interface SourceRef { code: string; src?: string; side?: '发送' | '接收' } // content-zh

export interface LessonNode {
  diagram?: string;
  /** 另一张图的节点或分组 id，缺省时继承最近祖先分组 */
  module?: string;
  id: string;
  label: string;
  refs?: SourceRef[];
  /** 源码中的名称，可包含多个 */
  code?: string | string[];
  /** 仓库根目录起的路径和行号 */
  src?: string;
  /** 图上保留的一句话结论，最多 12 字 */
  takeaway?: string;
  parallel?: ParallelSpec;
  shape: NodeShape;
  color?: PaletteColor;
  step: number;
  kind?: 'note';
  /** note 节点用途；缺省时兼容旧课的图例、范围标题 */
  role?: 'legend' | 'scope' | 'note';
  lane?: string;
  /** Zero-based message row in sequence layout. */
  at?: number;
}

export interface LessonEdge {
  diagram?: string;
  id: string;
  from: string;
  to: string;
  label?: string;
  refs?: SourceRef[];
  code?: string | string[];
  src?: string;
  takeaway?: string;
  /** 本图路径的交接序号，与课程步骤号无关 */
  seq?: { n: number; dir: '去程' | '回程'; label: string } | number; // content-zh
  step: number;
  /** 回程边保留箭头方向，但不决定前向层次顺序 */
  back?: boolean;
  /** 线型，默认 solid */
  style?: LineStyle;
  /** 色板名，默认灰蓝 */
  color?: PaletteColor;
}

export type LineStyle = 'solid' | 'dashed' | 'dotted';
export type PaletteColor = 'blue' | 'violet' | 'green' | 'yellow' | 'red' | 'gray';
export interface LessonGroup {
  /** Legacy group sources share the node/edge source card. */
  refs?: SourceRef[];
  diagram?: string;
  /** 另一张图的节点或分组 id，缺省时继承最近祖先分组 */
  module?: string;
  id: string;
  label?: string;
  /** 显示在组标题下方 */
  takeaway?: string;
  parallel?: ParallelSpec;
  children: string[];
  step: number;
  /** 组内部布局方向，缺省跟当前图 */
  direction?: LayoutDirection;
  /** 组框色（同节点色板），默认中性灰 */
  color?: PaletteColor;
  /** 组框线型，默认 solid（如进程=solid、线程=dashed） */
  style?: LineStyle;
  /** 仅 rootDirection 缺省或为 'down' 的顶层组生效：行号，小的在上；无依赖的同号组同行 */
  band?: number;
}

export interface DemoHop {
  edge: string;
  /** 相对箭头几何方向，与业务去程/回程无关。 */
  reverse?: boolean;
  direction?: 'outbound' | 'return' | 'both' | 'unknown';
}

/** Author-owned teaching beats, separate from route geometry and animation. */
export interface LessonFrame {
  id: string;
  title: string;
  /** Markdown explaining this beat's inputs, action and result (or non-temporal relation). */
  text: string;
  focus: string[];
  /** A node in focus to frame locally when the relation spans distant regions. */
  anchor?: string;
}

export interface LessonPoint {
  /** 自包含 HTML；每份最多 200 KiB UTF-8，Markdown 保留为文字版。 */
  html?: string;
  html_en?: string;
  frames?: LessonFrame[];
  /** 有序路径；空数组禁播；缺省兼容 focus 推导。 */
  demo?: DemoHop[];
  diagram?: string;
  id: string;
  title: string;
  /** Markdown */
  text: string;
  /** 默认展开的分析说明（Markdown） */
  more?: string;
  /** 新写入限 20 字单行；读取旧数据时原样保留。 */
  gist?: string;
  focus: string[];
  /** overview=「在总图里的位置」类子点：不进目录普通行，显示为「总图」chip */
  role?: "overview";
}

export interface LessonStep {
  /** 自包含 HTML；英文缺省沿用 html。 */
  html?: string;
  html_en?: string;
  frames?: LessonFrame[];
  demo?: DemoHop[];
  diagram?: string;
  id: number;
  title: string;
  narration: string;
  /** 步骤级分析（Markdown） */
  analysis?: string;
  focus?: string[];
  /** 讲解来源，如「学习」；由 session/push 写入，GPT 聊天不要填 */
  source?: string;
  /** 新写入限 20 字单行；读取旧数据时原样保留。 */
  gist?: string;
  /** 子要点（可选）；点子要点时只高亮其 focus */
  points?: LessonPoint[];
  /** 步骤类型：module=总图/模块，detail=细节；缺省按标题启发式 */
  kind?: "module" | "detail";
}

export interface LessonLegendItem { diagram?: string; style: LineStyle; color?: PaletteColor; label: string }
export interface GlossaryEntry { title: string; md: string }

export interface SourceRepo { owner: string; repo: string; commit: string }

export interface Lesson {
  /** 仅前端绘制时使用，不写入课程数据 */
  __showCodeNames?: boolean;
  diagrams?: LessonDiagram[];
  /** 术语 id → 标题与 Markdown 解释 */
  glossary?: Record<string, GlossaryEntry>;
  /** 线型图例（可选）：每类线的含义 */
  legend?: LessonLegendItem[];
  /** 整个会话使用的 GitHub 仓库和固定提交 */
  sourceRepo?: SourceRepo;
  title: string;
  layout?: 'flow' | 'sequence';
  /** 图的默认布局方向；数据未填写时为 TB */
  direction: LayoutDirection;
  nodes: LessonNode[];
  edges: LessonEdge[];
  /** children 可引用节点 id 或组 id（嵌套，最多 5 层，禁成环） */
  groups?: LessonGroup[];
  /** 顶层组排列：down=纵向（默认）；right=横向 */
  rootDirection?: 'right' | 'down';
  steps: LessonStep[];
}

export type EntityPatch =
  | Partial<Omit<LessonNode, 'id'>>
  | Partial<Omit<LessonEdge, 'id'>>
  | Partial<Omit<LessonGroup, 'id'>>;

export type Op =
  | { op: 'add'; node: LessonNode }
  | { op: 'add'; edge: LessonEdge }
  | { op: 'add'; group: LessonGroup } // children 可含组 id
  | { op: 'add'; diagram: LessonDiagram }
  | { op: 'update'; diagram: string; patch: Partial<Pick<LessonDiagram, 'title' | 'kind' | 'direction'>> }
  | { op: 'remove'; diagram: string }
  | { op: 'move'; ids: string[]; diagram: string }
  | { op: 'set'; lesson: { rootDirection?: 'right' | 'down' | null; legend?: LessonLegendItem[] | null; glossary?: Record<string, GlossaryEntry>; sourceRepo?: SourceRepo | null } }
  | { op: 'update'; id: string; patch: EntityPatch }
  | { op: 'remove'; id: string };
