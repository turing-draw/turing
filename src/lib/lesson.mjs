import { htmlFields } from "./htmlExplanation.mjs";
// content-zh marks author/API diagnostics and unchanged content matching, outside product UI.
import { t } from "./i18n.mjs";
import { checkSourceFields, normalizeSourceFields, checkSourceRepo } from "./sourceLinks.mjs";
import { fromMarkdown } from "mdast-util-from-markdown";

const stepNumber = (value) => Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
const validId = (id) => typeof id === "string" && id.trim().length > 0;
const DIRECTIONS = ["TB", "LR", "BT", "RL"];
/** 不把隐式 main 写回旧数据，保持旧课程结构。 */
export const lessonDiagrams = (lesson, locale = "zh") => lesson.diagrams?.length ? lesson.diagrams : [{ id: "main", title: t(locale, "diagram") }];
// 手机宽度有限；同类图即使使用自定义短名，也带序号以便区分。
export function compactDiagramLabels(diagrams, locale = "zh") {
  const totals = new Map(), seen = new Map();
  for (const d of diagrams) if (d.kind) totals.set(d.kind, (totals.get(d.kind) || 0) + 1);
  return diagrams.map((d, index) => {
    const short = typeof d.short === "string" ? d.short.replace(/\s+/g, " ").trim() : "";
    const kindLabel = d.kind === "module" ? t(locale, "moduleMap") : d.kind === "detail" ? t(locale, "flowMap") : "";
    const ordinal = d.kind ? (seen.get(d.kind) || 0) + 1 : 0;
    if (d.kind) seen.set(d.kind, ordinal);
    const label = short || kindLabel || t(locale, "numberedDiagram", { number: index + 1 });
    return d.kind && totals.get(d.kind) > 1 && (short || kindLabel) ? `${label} ${ordinal}` : label;
  });
}
export function elementDiagrams(lesson) {
  const first = lessonDiagrams(lesson)[0].id;
  const out = new Map((lesson.nodes || []).map((n) => [n.id, n.diagram ?? first]));
  const groups = new Map((lesson.groups || []).map((g) => [g.id, g]));
  const visiting = new Set();
  const resolve = (id) => {
    if (out.has(id)) return out.get(id);
    const g = groups.get(id);
    if (!g || visiting.has(id)) return first; // 成环由原有 groups 校验报告
    visiting.add(id);
    const d = g.diagram ?? (g.children?.length ? resolve(g.children[0]) : first);
    visiting.delete(id); out.set(id, d); return d;
  };
  for (const id of groups.keys()) resolve(id);
  for (const e of lesson.edges || []) out.set(e.id, e.diagram ?? out.get(e.from) ?? first);
  return out;
}
/** 点自己的 diagram/focus 优先；没有目标时继承整步推断。新增元素按图声明顺序取第一张。 */
export function stepDiagram(lesson, step, point, elementIndex) {
  const diagrams = lessonDiagrams(lesson), ids = elementIndex ?? elementDiagrams(lesson);
  const focusDiagram = (focus) => (focus || []).map((id) => ids.get(id)).find(Boolean);
  if (point) { const d = point.diagram ?? focusDiagram(point.focus); if (d) return d; }
  if (step?.diagram) return step.diagram;
  const focused = focusDiagram(step?.focus); if (focused) return focused;
  const fresh = new Set([...(lesson.nodes || []), ...(lesson.groups || []), ...(lesson.edges || [])].filter((e) => e.step === step?.id).map((e) => ids.get(e.id)));
  return diagrams.find((d) => fresh.has(d.id))?.id ?? diagrams[0].id;
}
/** 每图子课程；图上显式指定的方向覆盖课程方向。 */
export function diagramLesson(lesson, diagramId = lessonDiagrams(lesson)[0].id) {
  const diagrams = lessonDiagrams(lesson);
  const diagram = diagrams.find((d) => d.id === diagramId);
  if (!diagram) throw new Error(`不存在的 diagram：${diagramId}`); // content-zh
  const direction = diagram.direction ?? lesson.direction ?? "TB";
  let sub = lesson;
  if (diagrams.length > 1) {
    const ids = elementDiagrams(lesson), belongs = (e) => ids.get(e.id) === diagramId;
    sub = { ...lesson, diagrams: [diagram], nodes: lesson.nodes.filter(belongs), edges: lesson.edges.filter(belongs),
      ...(lesson.groups ? { groups: lesson.groups.filter(belongs) } : {}), legend: lesson.legend?.filter((it) => it.diagram == null || it.diagram === diagramId) };
  }
  let rootDirection = sub.rootDirection;
  if (diagram.direction !== undefined && rootDirection === "right") {
    const groups = sub.groups || [];
    const nested = new Set(groups.flatMap((group) => group.children));
    // 零个或一个顶层组时，图方向已决定根布局。反映这一有效方向，
    // 让场景缓存能区分旧课的隐式横排与显式图方向。
    if (groups.filter((group) => !nested.has(group.id)).length <= 1) rootDirection = "down";
  }
  if (sub.direction === direction && sub.rootDirection === rootDirection) return sub;
  return { ...sub, direction, ...(rootDirection !== sub.rootDirection ? { rootDirection } : {}) };
}
function checkDiagramList(lesson) {
  if (lesson.diagrams !== undefined && !Array.isArray(lesson.diagrams)) throw new Error("diagrams 必须是数组"); // content-zh
  if ((lesson.diagrams || []).length > 12) throw new Error("diagrams 最多 12 张"); // content-zh
  const seen = new Set();
  for (const d of lesson.diagrams || []) {
    if (!d || typeof d.id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(d.id)) throw new Error("diagram.id 必须是字母数字下划线连字符（1–32）"); // content-zh
    if (seen.has(d.id)) throw new Error(`diagram.id 重复：${d.id}`); // content-zh
    seen.add(d.id);
    if (typeof d.title !== "string" || !d.title.trim() || Array.from(d.title).length > 40) throw new Error(`diagram ${d.id} 的 title 必填且 ≤40 字`); // content-zh
    checkStepKind(d.kind, `diagram ${d.id} 的 kind`); // content-zh
    checkDirection(d.direction, `diagram ${d.id} 的 direction`); // content-zh
  }
}
function diagramRefs(lesson, visit) {
  for (const [kind, items] of [["节点", lesson.nodes], ["组", lesson.groups], ["边", lesson.edges]]) for (const e of items || []) visit(e, `${kind} ${e.id}`); // content-zh
  for (const s of Array.isArray(lesson.steps) ? lesson.steps : []) {
    if (!s) continue;
    visit(s, `第 ${s.id} 步`); // content-zh
    for (const [i, p] of (Array.isArray(s.points) ? s.points : []).entries()) if (p) visit(p, `第 ${s.id} 步子点 ${i + 1}（${p.id}）`); // content-zh
  }
  for (const [i, it] of (Array.isArray(lesson.legend) ? lesson.legend : []).entries()) if (it) visit(it, `legend[${i}]`);
}
/** push 严格入口：必须在 sanitize 前调用，避免未知引用被悄悄修复。 */
export function checkDiagrams(lesson) {
  checkDiagramList(lesson);
  const known = new Set(lessonDiagrams(lesson).map((d) => d.id));
  diagramRefs(lesson, (e, at) => { if (e.diagram !== undefined && !known.has(e.diagram)) throw new Error(`${at} 引用了不存在的 diagram：${String(e.diagram)}`); }); // content-zh
  const ids = elementDiagrams(lesson);
  const bad = (lesson.edges || []).filter((e) => ids.has(e.from) && ids.has(e.to) && (ids.get(e.from) !== ids.get(e.to) || ids.get(e.id) !== ids.get(e.from)));
  if (bad.length) throw new Error(`跨图边或 diagram 与端点不一致：${bad.map((e) => `${e.id}（${e.from}→${e.to}，diagram=${ids.get(e.id)}）`).join("、")}`); // content-zh
  for (const g of lesson.groups || []) for (const c of g.children || []) if (ids.has(c) && ids.get(c) !== ids.get(g.id)) throw new Error(`组 ${g.id}（${ids.get(g.id)}）的子元素 ${c}（${ids.get(c)}）必须同图`); // content-zh
  // sequence 的注释 lane 也是几何引用，不能指向另一张图。
  for (const n of lesson.nodes || []) if (n.lane && ids.has(n.lane) && ids.get(n.id) !== ids.get(n.lane)) throw new Error(`节点 ${n.id} 的 lane ${n.lane} 必须同图`); // content-zh
}
function sanitizeDiagrams(lesson) {
  // 读取旧数据时未知图类型按缺省处理；push 的 checkDiagrams 仍严格校验。
  if (Array.isArray(lesson.diagrams)) for (const d of lesson.diagrams) {
    if (d && typeof d === "object" && d.kind != null && !STEP_KINDS.includes(d.kind)) delete d.kind;
  }
  checkDiagramList(lesson);
  const known = new Set(lessonDiagrams(lesson).map((d) => d.id)), first = lessonDiagrams(lesson)[0].id;
  diagramRefs(lesson, (e, at) => {
    if (e.diagram !== undefined && !known.has(e.diagram)) { console.warn(`[图灵] ${at} 的未知 diagram ${String(e.diagram)} 回落到 ${first}`); e.diagram = first; } // content-zh
  });
}
// 模块归属引用另一张图的节点或组。push 等整批操作结束后检查；磁盘读取丢弃非法值。
function moduleProblem(item, kind, targets, diagrams) {
  const ref = item.module;
  if (ref == null) return undefined;
  const at = `${kind} ${item.id} 的 module`; // content-zh
  if (typeof ref !== "string") return `${at} 必须是字符串（收到 ${show(ref)}）`; // content-zh
  if (ref === item.id) return `${at} 不能指向自己`; // content-zh
  if (!targets.has(ref)) return `${at} 指向不存在的 ${show(ref)}`; // content-zh
  if (diagrams.get(ref) === diagrams.get(item.id)) return `${at} 不能指向同一张图的 ${show(ref)}`; // content-zh
  return undefined;
}
function modulesByKind(lesson, visit) {
  const targets = new Set([...(lesson.nodes || []), ...(lesson.groups || [])].map((item) => item.id));
  const diagrams = elementDiagrams(lesson);
  for (const [kind, items] of [["节点", lesson.nodes], ["分组", lesson.groups]]) { // content-zh
    for (const item of items || []) visit(item, moduleProblem(item, kind, targets, diagrams));
  }
}
function checkModules(lesson) {
  modulesByKind(lesson, (_item, problem) => { if (problem) throw new Error(problem); });
}
function sanitizeModules(lesson) {
  modulesByKind(lesson, (item, problem) => {
    if (problem || item.module == null) delete item.module;
  });
}
// Push rejects malformed notes; old disk data is read permissively.
export function checkNoteText(value, limit, at) {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string" || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(value)) throw new Error(`${at} 必须是单行字符串`); // content-zh
  const text = value.trim();
  if (!text) return undefined;
  if (Array.from(text).length > limit) throw new Error(`${at} 最多 ${limit} 字`); // content-zh
  return text;
}
function sanitizeNoteText(value, limit) {
  try { return checkNoteText(value, limit, "笔记"); } catch { return undefined; } // content-zh
}
function sanitizeTakeaway(item) {
  const takeaway = sanitizeNoteText(item.takeaway, 12);
  if (takeaway) item.takeaway = takeaway;
  else delete item.takeaway;
}
/** 边的交接序号：push 严格校验；null 清除。 */
export function checkEdgeSeq(value, at = "seq") {
  if (value == null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`${at} 必须是包含 n、dir、label 的对象`); // content-zh
  if (Object.keys(value).some(key => !["n", "dir", "label"].includes(key))) throw new Error(`${at} 只允许 n、dir、label`); // content-zh
  if (!Number.isSafeInteger(value.n) || value.n < 1) throw new Error(`${at}.n 必须是正安全整数`); // content-zh
  if (value.dir !== "去程" && value.dir !== "回程") throw new Error(`${at}.dir 只能是去程或回程`); // content-zh
  const label = checkNoteText(value.label, 120, `${at}.label`);
  if (!label) throw new Error(`${at}.label 必须是非空单行字符串`); // content-zh
  return { n: value.n, dir: value.dir, label };
}
function sanitizeEdgeSeq(edge) {
  // 旧课程可能存数字序号，读取时保留；只有新对象格式用于主线展示。
  if (typeof edge.seq === "number") return;
  try {
    const seq = checkEdgeSeq(edge.seq, `边 ${edge.id} 的 seq`); // content-zh
    if (seq) edge.seq = seq;
    else delete edge.seq;
  } catch { delete edge.seq; }
}
// Normalize omissions, but reject ambiguous IDs and broken references.
/** 有序演示路径；格式错误不能降级为自动推导。 */
export function checkDemo(demo, at = "demo", edgeIds) {
  if (demo === undefined) return undefined;
  if (!Array.isArray(demo)) throw new Error(`${at} 必须是数组（空数组禁播）`); // content-zh
  return demo.map((hop, i) => {
    if (!hop || typeof hop !== "object" || typeof hop.edge !== "string" || !hop.edge.trim()) throw new Error(`${at}[${i}].edge 必须是边 ID`); // content-zh
    if (edgeIds && !edgeIds.has(hop.edge)) throw new Error(`${at}[${i}] 引用了不存在的边：${hop.edge}`); // content-zh
    if (hop.reverse !== undefined && typeof hop.reverse !== "boolean") throw new Error(`${at}[${i}].reverse 必须是布尔值`); // content-zh
    if (hop.direction !== undefined && !["outbound", "return", "both", "unknown"].includes(hop.direction)) throw new Error(`${at}[${i}].direction 无效`); // content-zh
    return { edge: hop.edge, ...(hop.reverse !== undefined ? { reverse: hop.reverse } : {}), ...(hop.direction !== undefined ? { direction: hop.direction } : {}) };
  });
}

/** Semantic beats are authored, never inferred from arrow order or geometry. */
export function checkFrames(frames, at = "frames", ids) {
  if (frames === undefined) return undefined;
  if (!Array.isArray(frames) || !frames.length || frames.length > 12) throw new Error(`${at} 必须是 1–12 个语义分镜`); // content-zh
  const seen = new Set();
  return frames.map((frame, i) => {
    const path = `${at}[${i}]`;
    if (!frame || typeof frame !== "object" || typeof frame.id !== "string" || !/^[\w-]{1,40}$/.test(frame.id) || seen.has(frame.id)) throw new Error(`${path}.id 必须有效且唯一`); // content-zh
    seen.add(frame.id);
    for (const key of ["title", "text"]) if (typeof frame[key] !== "string" || !frame[key].trim()) throw new Error(`${path}.${key} 必填`); // content-zh
    if (!Array.isArray(frame.focus) || !frame.focus.length || frame.focus.some(id => typeof id !== "string" || (ids && !ids.has(id)))) throw new Error(`${path}.focus 必须点名存在的对象`); // content-zh
    if (frame.anchor !== undefined && (typeof frame.anchor !== "string" || !frame.focus.includes(frame.anchor))) throw new Error(`${path}.anchor 必须在本景 focus 内`); // content-zh
    return { id: frame.id, title: frame.title, text: frame.text, focus: [...frame.focus], ...(frame.anchor !== undefined ? { anchor: frame.anchor } : {}) };
  });
}

/** Match the canvas projection, including legacy scope/legend notes. */
function validateSelectionFrames(lesson, step) {
  const selections = [step, ...(step.points ?? [])];
  if (!selections.some(selection => selection.frames)) return;
  const visibleNodes = lesson.nodes.filter(node => {
    if (node.kind !== 'note') return true;
    if (node.role) return node.role === 'note';
    const first = node.label.split(/\r\n|\n|\r/, 1)[0];
    return first !== '图例' && !first.endsWith('范围'); // content-zh
  });
  const nodeIds = new Set(visibleNodes.map(node => node.id));
  const visibleIds = new Set([...visibleNodes, ...lesson.edges.filter(edge => nodeIds.has(edge.from) && nodeIds.has(edge.to))].map(item => item.id));
  // A group with no remaining canvas descendants is not a camera subject.
  for (let pass = 0; pass < 5; pass++) for (const group of lesson.groups ?? []) {
    if (group.children.some(id => visibleIds.has(id))) visibleIds.add(group.id);
  }
  const diagrams = elementDiagrams(lesson);
  for (const selection of selections) {
    const expected = selection.diagram ?? (selection.focus ?? []).map(id => diagrams.get(id)).find(Boolean) ?? step.diagram ?? (step.focus ?? []).map(id => diagrams.get(id)).find(Boolean);
    for (const frame of selection.frames ?? []) {
      const at = `${selection.id}.${frame.id}`;
      if (frame.focus.some(id => !visibleIds.has(id))) throw new Error(`${at}.focus 必须在可视投影内，不可使用范围或图例`); // content-zh
      if (frame.anchor && !nodeIds.has(frame.anchor)) throw new Error(`${at}.anchor 必须是节点且可见`); // content-zh
      if (new Set(frame.focus.map(id => diagrams.get(id))).size > 1 || expected && frame.focus.some(id => diagrams.get(id) !== expected)) throw new Error(`${at} 分镜不可跨图`); // content-zh
    }
  }
}

/** 子要点：宽松清洗（磁盘直写/前端用）。非法项丢弃，focus 只留存在的 id。 */
export function sanitizePoints(points, ids) {
  if (!Array.isArray(points)) return undefined;
  const seen = new Set();
  const out = [];
  points.slice(0, 30).forEach((p, i) => {
    if (!p || typeof p !== "object") return;
    let id = typeof p.id === "string" && /^[\w-]{1,40}$/.test(p.id) ? p.id : `p${i + 1}`;
    while (seen.has(id)) id = `${id}_${i + 1}`;
    seen.add(id);
    out.push({
      id,
      ...htmlFields(p),
      ...(p.demo !== undefined ? { demo: checkDemo(p.demo) } : {}),
      ...(p.frames !== undefined ? { frames: checkFrames(p.frames, `${id}.frames`, ids) } : {}),
      title: typeof p.title === "string" && p.title.trim() ? p.title : `第 ${out.length + 1} 点`, // content-zh
      text: typeof p.text === "string" ? p.text : "",
      ...(typeof p.more === "string" ? { more: p.more } : {}),
      ...(typeof p.gist === "string" ? { gist: p.gist } : {}),
      focus: Array.isArray(p.focus) ? p.focus.filter((f) => typeof f === "string" && (!ids || ids.has(f))) : [],
      ...(p.role === "overview" ? { role: "overview" } : {}),
      ...(p.diagram !== undefined ? { diagram: p.diagram } : {}),
    });
  });
  return out.length ? out : undefined;
}

/** 子要点：严格校验（push API 用），出错直接抛中文错误。 */
export function checkPoints(points) {
  if (points == null) return undefined;
  if (!Array.isArray(points)) throw new Error("points 必须是数组"); // content-zh
  if (points.length > 30) throw new Error("points 最多 30 个"); // content-zh
  const seen = new Set();
  points.forEach((p, i) => {
    const at = `points[${i}]`;
    if (!p || typeof p !== "object") throw new Error(`${at} 必须是对象`); // content-zh
    if (typeof p.id !== "string" || !/^[\w-]{1,40}$/.test(p.id)) throw new Error(`${at}.id 必填，只能是字母数字下划线连字符（≤40）`); // content-zh
    if (seen.has(p.id)) throw new Error(`${at}.id 重复：${p.id}`); // content-zh
    seen.add(p.id);
    if (typeof p.title !== "string" || !p.title.trim()) throw new Error(`${at}.title 必填`); // content-zh
    if (p.text != null && typeof p.text !== "string") throw new Error(`${at}.text 必须是字符串（Markdown）`); // content-zh
    if (p.more != null && typeof p.more !== "string") throw new Error(`${at}.more 必须是字符串（Markdown）`); // content-zh
    checkNoteText(p.gist, 20, `${at}.gist`);
    checkDemo(p.demo, `${at}.demo`);
    checkFrames(p.frames, `${at}.frames`);
    if (p.focus != null && (!Array.isArray(p.focus) || p.focus.some((f) => typeof f !== "string"))) throw new Error(`${at}.focus 必须是字符串数组`); // content-zh
    if (p.role != null && !POINT_ROLES.includes(p.role)) throw new Error(`${at}.role 只能是 ${POINT_ROLES.join(" / ")} 或不填（收到 ${JSON.stringify(p.role)}）`); // content-zh
  });
  return points.map((p) => {
    const gist = checkNoteText(p.gist, 20, "gist");
    return { id: p.id, ...htmlFields(p), ...(p.demo !== undefined ? { demo: checkDemo(p.demo) } : {}), ...(p.frames !== undefined ? { frames: checkFrames(p.frames) } : {}), title: p.title, text: p.text ?? "", ...(p.more != null ? { more: p.more } : {}), focus: p.focus ?? [],
      ...(gist ? { gist } : {}), ...(p.role ? { role: p.role } : {}), ...(p.diagram !== undefined ? { diagram: p.diagram } : {}) };
  });
}

/** 兼容旧分隔线；显式 more 优先，输入数据始终保持原样。 */
export function pointContent(point) {
  const text = typeof point?.text === "string" ? point.text : "";
  const marker = /^[\t ]*---补充---[\t ]*(?:\r?\n|$)/m.exec(text); // content-zh
  const main = marker ? text.slice(0, marker.index).replace(/\r?\n$/, "") : text;
  const fallback = marker ? text.slice(marker.index + marker[0].length) : undefined;
  const more = typeof point?.more === "string" ? point.more : fallback;
  return { text: main, more: more?.trim() ? more : undefined };
}

const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * 正文开头重复标题时去掉重复部分（2026-11-10，桌面阅读列标题已经单独显示）。
 * 覆盖两种写法：正文以整句标题开头；标题是「标签：说明」且正文以「**标签**：」开头。
 * 只在标题后面紧跟冒号、句号、换行或加粗结束时才算重复，避免把「代价很高」里的「代价」截掉。
 */
export function stripTitleEcho(title, text) {
  if (typeof text !== "string" || typeof title !== "string" || !title.trim()) return text;
  const full = title.trim(), label = full.split(/[：:]/)[0].trim();
  for (const cand of [full, label].filter((c, i, all) => c && c.length <= 40 && all.indexOf(c) === i)) {
    const re = new RegExp(`^\\s*(?:\\*\\*\\s*${escapeRe(cand)}\\s*\\*\\*\\s*[：:。.]?|${escapeRe(cand)}\\s*(?:[：:。.]|\\r?\\n|$))[\\t ]*(?:\\r?\\n)?`);
    const m = re.exec(text);
    if (m) return text.slice(m[0].length);
  }
  return text;
}
/** 阅读列里的子点正文：去掉开头重复的标题或标题标签。 */
export function readerPointContent(point) {
  const content = pointContent(point);
  return { ...content, text: stripTitleEcho(point?.title, content.text) };
}

export const STEP_KINDS = ["module", "detail"];
export const POINT_ROLES = ["overview"];
/** 步骤 kind：显式值优先；缺省按标题启发式（含「总图」或「模块图」→module，否则 detail）。界面上 module 叫「模块图」、detail 叫「链路图」 */
export function stepKind(step) {
  if (STEP_KINDS.includes(step?.kind)) return step.kind;
  return /总图|模块图/.test(step?.title || "") ? "module" : "detail"; // content-zh
}
/** 子点是否为「在总图里的位置」类：显式 role=overview，或旧数据标题启发式 */
export function isOverviewPoint(p) {
  return p?.role === "overview" || (!p?.role && /在(总图|模块图)(里|中)?的位置|(总图|模块图)位置/.test(p?.title || "")); // content-zh
}
/** 去掉标题中的行内反引号（线性扫描，支持单/多反引号定界，用于目录/圆点/无障碍纯文本展示，不改课程原文）。 */
export function plainTitle(title) {
  const text = String(title || "");
  if (!text.includes("`")) return text;
  const runs = [];
  for (let i = 0; i < text.length;) {
    if (text[i] !== "`") { i++; continue; }
    let n = 0;
    while (text[i + n] === "`") n++;
    runs.push({ start: i, len: n });
    i += n;
  }
  const byLen = new Map();
  for (let idx = 0; idx < runs.length; idx++) {
    const len = runs[idx].len;
    let list = byLen.get(len);
    if (!list) { list = []; byLen.set(len, list); }
    list.push(idx);
  }
  const cursor = new Map();
  let out = "", pos = 0;
  for (let idx = 0; idx < runs.length;) {
    const run = runs[idx];
    if (run.start < pos) { idx++; continue; }
    const list = byLen.get(run.len);
    let c = cursor.get(run.len) ?? 0;
    while (c < list.length && list[c] <= idx) c++;
    cursor.set(run.len, c);
    if (c >= list.length) { idx++; continue; }
    const closeIdx = list[c];
    const close = runs[closeIdx];
    out += text.slice(pos, run.start);
    let inner = text.slice(run.start + run.len, close.start);
    if (inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim().length > 0) inner = inner.slice(1, -1);
    out += inner;
    pos = close.start + close.len;
    cursor.set(run.len, c + 1);
    idx = closeIdx + 1;
  }
  return out + text.slice(pos);
}
/** 展示用短标题：先按带边界的旧前缀规则去前缀（「总图 ① 」「细节 3 · 」「模块 2：」「Module 2. 」等），再去掉行内反引号（原文不改） */
export function displayTitle(title) {
  const raw = String(title || "");
  const stripped = raw.replace(
    /^\s*(?:(?:模块图|链路图|总图|细节|模块)\s*[0-9０-９①-⑳一二三四五六七八九十]*\s*[·・.:：、\-—|]?\s*|(?:module|detail)(?:\s*[0-9０-９]+\s*[·・.:：、\-—|]\s*|\s*[0-9０-９]+\s+|\s*[·・:：、\-—|]\s*|\s+))/i, // content-zh
    "",
  );
  return plainTitle(stripped).trim() || plainTitle(raw).trim();
}
export function checkStepKind(kind, at = "kind") {
  if (kind != null && !STEP_KINDS.includes(kind)) throw new Error(`${at} 只能是 ${STEP_KINDS.join(" / ")} 或不填（收到 ${JSON.stringify(kind)}）`); // content-zh
  return kind ?? undefined;
}
export const PALETTE = ["blue", "violet", "green", "yellow", "red", "gray"];
export const LINE_STYLES = ["solid", "dashed", "dotted"];
export const ROOT_DIRECTIONS = ["right", "down"];
export const NOTE_ROLES = ["legend", "scope", "note"];
const show = (v) => (typeof v === "string" ? `"${v}"` : JSON.stringify(v));
function checkNodeRole(node) {
  if (node.role !== undefined && !NOTE_ROLES.includes(node.role)) throw new Error(`节点 ${node.id} 的 role 只能是 ${NOTE_ROLES.join(" / ")}（收到 ${show(node.role)}）`); // content-zh
}
function checkDirection(direction, at) {
  if (direction !== undefined && !DIRECTIONS.includes(direction)) throw new Error(`${at} 只能是 ${DIRECTIONS.join(" / ")} 或不填（收到 ${show(direction)}）`); // content-zh
}
function checkStyle(kind, item) {
  if (item.style !== undefined && !LINE_STYLES.includes(item.style)) throw new Error(`${kind} ${item.id} 的 style 只能是 ${LINE_STYLES.join(" / ")}（收到 ${show(item.style)}）`); // content-zh
  if (item.color !== undefined && !PALETTE.includes(item.color)) throw new Error(`${kind} ${item.id} 的 color 只能是 ${PALETTE.join(" / ")}（收到 ${show(item.color)}）`); // content-zh
}
function checkParallel(kind, item) {
  const p = item.parallel;
  if (p === undefined) return;
  if (!p || typeof p !== "object" || Array.isArray(p) || !["pool", "loop", "thread"].includes(p.kind)) {
    throw new Error(`${kind} ${item.id} 的 parallel.kind 只能是 pool / loop / thread`); // content-zh
  }
  if (p.n !== undefined && (!Number.isSafeInteger(p.n) || p.n < 1)) throw new Error(`${kind} ${item.id} 的 parallel.n 必须是正整数`); // content-zh
  if (p.label !== undefined && (typeof p.label !== "string" || !p.label.trim() || Array.from(p.label).length > 80)) {
    throw new Error(`${kind} ${item.id} 的 parallel.label 必须是 1–80 字的非空字符串`); // content-zh
  }
}
// Like other optional metadata, invalid old disk data is ignored on read.
function sanitizeParallel(kind, item) {
  try { checkParallel(kind, item); } catch { delete item.parallel; }
}
/** 线型图例 legend=[{style,color?,label}]：严格校验（set op 用） */
export function checkLegend(legend) {
  if (legend === null) return null;
  if (!Array.isArray(legend)) throw new Error("legend 必须是数组，例如 [{\"style\":\"dashed\",\"color\":\"red\",\"label\":\"跨进程 ZMQ\"}]"); // content-zh
  if (legend.length > 20) throw new Error("legend 最多 20 条"); // content-zh
  return legend.map((it, i) => {
    const at = `legend[${i}]`;
    if (!it || typeof it !== "object") throw new Error(`${at} 必须是对象`); // content-zh
    const style = it.style ?? "solid";
    if (!LINE_STYLES.includes(style)) throw new Error(`${at}.style 只能是 ${LINE_STYLES.join(" / ")}（收到 ${show(it.style)}）`); // content-zh
    if (it.color != null && !PALETTE.includes(it.color)) throw new Error(`${at}.color 只能是 ${PALETTE.join(" / ")} 或不填（不填=默认灰蓝）（收到 ${show(it.color)}）`); // content-zh
    if (typeof it.label !== "string" || !it.label.trim()) throw new Error(`${at}.label 必填（这类线的含义）`); // content-zh
    return { style, ...(it.color ? { color: it.color } : {}), label: it.label.slice(0, 80), ...(it.diagram !== undefined ? { diagram: it.diagram } : {}) };
  });
}
/** 宽松清洗（磁盘数据）：非法条目丢弃 */
export function sanitizeLegend(legend) {
  if (!Array.isArray(legend)) return undefined;
  const out = [];
  for (const it of legend.slice(0, 20)) { try { out.push(...checkLegend([it])); } catch { /* drop */ } }
  return out.length ? out : undefined;
}
/** 术语表整体替换，保留标题和 Markdown 的原文。 */
export function checkGlossary(glossary) {
  if (!glossary || typeof glossary !== "object" || Array.isArray(glossary)) throw new Error("glossary 必须是对象"); // content-zh
  for (const [id, entry] of Object.entries(glossary)) {
    if (!/^[a-z0-9_-]+$/.test(id)) throw new Error(`glossary 的术语 id 不合法：${id}（只允许小写字母、数字、-、_）`); // content-zh
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`glossary.${id} 必须是对象`); // content-zh
    for (const field of ["title", "md"]) {
      if (typeof entry[field] !== "string" || !entry[field].trim()) throw new Error(`glossary.${id}.${field} 必须是非空字符串`); // content-zh
    }
  }
  return structuredClone(glossary);
}
export function validateLesson(input) {
  if (!input || typeof input !== "object" || !Array.isArray(input.nodes) || !Array.isArray(input.edges)) throw new Error("图解必须包含 nodes 和 edges 数组"); // content-zh
  const lesson = structuredClone(input);
  delete lesson.__showCodeNames;
  sanitizeDiagrams(lesson);
  lesson.title = typeof lesson.title === "string" && lesson.title.trim() ? lesson.title : "未命名图解"; // content-zh
  lesson.direction = DIRECTIONS.includes(lesson.direction) ? lesson.direction : "TB";
  if (lesson.layout !== undefined && !["flow", "sequence"].includes(lesson.layout)) throw new Error("layout 必须是 flow 或 sequence"); // content-zh
  lesson.layout ||= "flow";
  if (lesson.rootDirection !== undefined && !ROOT_DIRECTIONS.includes(lesson.rootDirection)) throw new Error(`rootDirection 只能是 ${ROOT_DIRECTIONS.join(" / ")}（收到 ${show(lesson.rootDirection)}）`); // content-zh
  if (lesson.legend !== undefined) { const lg = sanitizeLegend(lesson.legend); if (lg) lesson.legend = lg; else delete lesson.legend; }
  if (lesson.sourceRepo !== undefined) lesson.sourceRepo = checkSourceRepo(lesson.sourceRepo);
  if (lesson.glossary !== undefined) lesson.glossary = checkGlossary(lesson.glossary);
  const ids = new Set();
  const reserve = (item) => {
    if (!item || !validId(item.id)) throw new Error("元素缺少 id"); // content-zh
    if (ids.has(item.id)) throw new Error(`重复的 id：${item.id}`); // content-zh
    ids.add(item.id);
    item.step = stepNumber(item.step);
  };
  lesson.nodes.forEach((node) => {
    reserve(node);
    normalizeSourceFields("节点", node); // content-zh
    sanitizeTakeaway(node);
    sanitizeParallel("节点", node); // content-zh
    try { checkNodeRole(node); } catch { delete node.role; }
    if (typeof node.label !== "string") node.label = node.id;
    if (![
      "rectangle",
      "ellipse",
      "diamond"
    ].includes(node.shape)) node.shape = "rectangle";
  });
  const nodes = new Map(lesson.nodes.map((node) => [node.id, node]));
  lesson.nodes.forEach((node) => {
    if (node.kind !== undefined && node.kind !== "note") throw new Error("node.kind 只能是 note"); // content-zh
    if (node.lane !== undefined && (!nodes.has(node.lane) || nodes.get(node.lane).kind === "note")) throw new Error("lane 必须引用参与者"); // content-zh
    if (node.at !== undefined && (!Number.isInteger(node.at) || node.at < 0)) throw new Error("at 必须是非负行号"); // content-zh
  });
  lesson.edges.forEach((edge) => {
    reserve(edge);
    normalizeSourceFields("边", edge); // content-zh
    sanitizeTakeaway(edge);
    sanitizeEdgeSeq(edge);
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) throw new Error(`边 ${edge.id} 的端点不存在`); // content-zh
    checkStyle("边", edge); // content-zh
    // back：回程边，只影响布局层次（不参与上下顺序），箭头方向不变。false 等同缺省。
    if (edge.back !== undefined && edge.back !== null && typeof edge.back !== "boolean") throw new Error(`边 ${edge.id} 的 back 必须是 true/false（收到 ${show(edge.back)}）`); // content-zh
    if (edge.back !== true) delete edge.back;
    edge.step = Math.max(edge.step, nodes.get(edge.from).step, nodes.get(edge.to).step);
  });
  if (lesson.groups !== undefined) {
    if (!Array.isArray(lesson.groups)) throw new Error("groups 必须是数组"); // content-zh
    // 先登记全部组 id，再校验 children（可引用节点或组，支持嵌套）
    lesson.groups.forEach((group) => { reserve(group); });
    const groupIds = new Set(lesson.groups.map((g) => g.id));
    const MAX_GROUP_DEPTH = 5; // 至少 3 层；留一点余量
    const childMap = new Map();
    lesson.groups.forEach((group) => {
      sanitizeTakeaway(group);
      if (!Array.isArray(group.children)) throw new Error(`分组 ${group.id} 的 children 必须是数组`); // content-zh
      checkStyle("分组", group); // content-zh
      sanitizeParallel("分组", group); // content-zh
      checkDirection(group.direction, `分组 ${group.id} 的 direction`); // content-zh
      if (group.band !== undefined && (!Number.isInteger(group.band) || group.band < 0 || group.band > 99)) throw new Error(`分组 ${group.id} 的 band 必须是 0–99 的整数（收到 ${show(group.band)}）`); // content-zh
      const seenChild = new Set();
      group.children.forEach((id) => {
        if (typeof id !== "string" || !id) throw new Error(`分组 ${group.id} 的 children 含非法 id`); // content-zh
        if (seenChild.has(id)) throw new Error(`分组 ${group.id} 的 children 重复：${id}`); // content-zh
        seenChild.add(id);
        if (id === group.id) throw new Error(`分组 ${group.id} 不能包含自己`); // content-zh
        if (!nodes.has(id) && !groupIds.has(id)) throw new Error(`分组 ${group.id} 的子项不存在：${id}`); // content-zh
      });
      childMap.set(group.id, group.children.filter((id) => groupIds.has(id)));
    });
    // 成环检测 + 深度
    const visiting = new Set();
    const visited = new Set();
    const depthOf = new Map();
    const dfs = (id, stack) => {
      if (visiting.has(id)) {
        const i = stack.indexOf(id);
        const cycle = [...stack.slice(i), id].join(" → ");
        throw new Error(`分组成环：${cycle}`); // content-zh
      }
      if (visited.has(id)) return depthOf.get(id);
      visiting.add(id);
      stack.push(id);
      let depth = 1;
      for (const child of childMap.get(id) || []) {
        depth = Math.max(depth, 1 + dfs(child, stack));
      }
      stack.pop();
      visiting.delete(id);
      visited.add(id);
      depthOf.set(id, depth);
      return depth;
    };
    for (const id of groupIds) {
      const depth = dfs(id, []);
      if (depth > MAX_GROUP_DEPTH) throw new Error(`分组嵌套过深：${id} 深度 ${depth}（最多 ${MAX_GROUP_DEPTH} 层）`); // content-zh
    }
  }
  const supplied = Array.isArray(lesson.steps) ? lesson.steps : [];
  checkDiagrams(lesson);
  sanitizeModules(lesson);
  const hasContent = lesson.nodes.length > 0 || lesson.edges.length > 0 || (lesson.groups || []).length > 0;
  if (!hasContent && supplied.length === 0) {
    lesson.steps = [];
    return lesson;
  }
  const max = Math.max(
    hasContent ? 1 : 0,
    ...lesson.nodes.map((n) => n.step),
    ...lesson.edges.map((e) => e.step),
    ...(lesson.groups || []).map((g) => g.step),
    ...supplied.map((s, i) => stepNumber(s?.id ?? i + 1))
  );
  if (max > 100) throw new Error("步骤数量不能超过 100"); // content-zh
  if (max === 0) {
    lesson.steps = [];
    return lesson;
  }
  lesson.steps = Array.from({ length: max }, (_, i) => {
    const original = supplied.find((s, j) => stepNumber(s?.id ?? j + 1) === i + 1) || {};
    const step = {
      id: i + 1,
      ...htmlFields(original),
      title: typeof original.title === "string" && original.title ? original.title : `第 ${i + 1} 步`, // content-zh
      narration: typeof original.narration === "string" ? original.narration : "",
      focus: Array.isArray(original.focus) ? original.focus.filter((id) => ids.has(id)) : []
    };
    if (original.frames !== undefined) step.frames = checkFrames(original.frames, `第 ${i + 1} 步 frames`, ids); // content-zh
    if (original.demo !== undefined) step.demo = checkDemo(original.demo, `第 ${i + 1} 步 demo`, new Set(lesson.edges.map(e => e.id))); // content-zh
    if (typeof original.analysis === "string") step.analysis = original.analysis;
    if (typeof original.source === "string" && original.source) step.source = original.source;
    if (typeof original.gist === "string") step.gist = original.gist;
    if (STEP_KINDS.includes(original.kind)) step.kind = original.kind;
    if (original.diagram !== undefined) step.diagram = original.diagram;
    const points = sanitizePoints(original.points, ids);
    if (points) {
      const edgeIds = new Set(lesson.edges.map(e => e.id));
      for (const point of points) if (point.demo !== undefined) point.demo = checkDemo(point.demo, `${point.id}.demo`, edgeIds);
      step.points = points;
    }
    validateSelectionFrames(lesson, step);
    return step;
  });
  return lesson;
}
export function applyOps(input, ops) {
  if (!Array.isArray(ops)) throw new Error("ops 必须是数组"); // content-zh
  if (input && Array.isArray(input.nodes) && Array.isArray(input.edges)) checkDiagrams(input);
  const lesson = validateLesson(input);
  for (const op of ops) {
    if (!op || typeof op !== "object") throw new Error("无效操作"); // content-zh
    if (op.op === "add") {
      if ([op.node, op.edge, op.group, op.diagram].filter((v) => v !== undefined).length !== 1) throw new Error("add 必须包含一个 node、edge、group 或 diagram"); // content-zh
      for (const item of [op.node, op.edge, op.group]) if (item) checkNoteText(item.takeaway, 12, `元素 ${item.id} 的 takeaway`); // content-zh
      for (const item of [op.node, op.group]) if (item && Object.hasOwn(item, "seq")) throw new Error(`元素 ${item.id} 的 seq 只能填写在边上`); // content-zh
      if (op.edge) checkEdgeSeq(op.edge.seq, `边 ${op.edge.id} 的 seq`); // content-zh
      if (op.diagram !== undefined) {
        if (!lesson.diagrams?.length) lesson.diagrams = [...lesson.nodes, ...lesson.edges, ...(lesson.groups || []), ...lesson.steps].length ? lessonDiagrams(lesson) : [];
        lesson.diagrams.push(structuredClone(op.diagram));
        checkDiagramList(lesson);
      } else if (op.group) {
        checkParallel("分组", op.group); // content-zh
        lesson.groups = lesson.groups || [];
        lesson.groups.push(structuredClone(op.group));
      } else if (!!op.node === !!op.edge) {
        throw new Error("add 必须包含一个 node、edge 或 group"); // content-zh
      } else {
        if (op.node) {
          checkParallel("节点", op.node); // content-zh
          checkNodeRole(op.node);
          checkSourceFields("节点", op.node); // content-zh
        } else checkSourceFields("边", op.edge); // content-zh
        (op.node ? lesson.nodes : lesson.edges).push(structuredClone(op.node || op.edge));
      }
    } else if (op.op === "update") {
      if (op.diagram !== undefined) {
        if (op.id !== undefined) throw new Error("update.diagram 与 update.id 不能同时填写"); // content-zh
        const target = lessonDiagrams(lesson).find((d) => d.id === op.diagram);
        if (!target || !op.patch || typeof op.patch !== "object" || Array.isArray(op.patch)) throw new Error(`无法更新 diagram：${op.diagram}`); // content-zh
        if (Object.keys(op.patch).some((k) => !["title", "kind", "direction"].includes(k))) throw new Error("update.diagram.patch 只允许 title / kind / direction"); // content-zh
        lesson.diagrams = lessonDiagrams(lesson).map((d) => d.id === op.diagram ? { ...d, ...structuredClone(op.patch) } : d);
        checkDiagramList(lesson); continue;
      }
      const target = [...lesson.nodes, ...lesson.edges, ...(lesson.groups || [])].find((x) => x.id === op.id);
      if (!target || !op.patch || typeof op.patch !== "object" || Array.isArray(op.patch)) throw new Error(`无法更新元素：${op.id}`); // content-zh
      if ("id" in op.patch && op.patch.id !== op.id) throw new Error("不允许修改元素 id"); // content-zh
      if (Object.hasOwn(op.patch, "takeaway")) checkNoteText(op.patch.takeaway, 12, `元素 ${op.id} 的 takeaway`); // content-zh
      if (Object.hasOwn(op.patch, "seq")) {
        if (!lesson.edges.includes(target)) throw new Error(`元素 ${op.id} 的 seq 只能填写在边上`); // content-zh
        checkEdgeSeq(op.patch.seq, `边 ${op.id} 的 seq`); // content-zh
      }
      if (Object.hasOwn(op.patch, "parallel")) {
        if (lesson.nodes.includes(target)) checkParallel("节点", { id: target.id, parallel: op.patch.parallel }); // content-zh
        else if ((lesson.groups || []).includes(target)) checkParallel("分组", { id: target.id, parallel: op.patch.parallel }); // content-zh
      }
      if (lesson.nodes.includes(target)) checkSourceFields("节点", { id: target.id, ...op.patch }); // content-zh
      else if (lesson.edges.includes(target)) checkSourceFields("边", { id: target.id, ...op.patch }); // content-zh
      if (lesson.nodes.includes(target) && Object.hasOwn(op.patch, "role")) checkNodeRole({ id: target.id, role: op.patch.role });
      // 老客户端继续写 code/src 时，重新生成 refs，避免显示旧值。
      if ((Object.hasOwn(op.patch, "code") || Object.hasOwn(op.patch, "src")) && !Object.hasOwn(op.patch, "refs")) delete target.refs;
      Object.assign(target, structuredClone(op.patch));
    } else if (op.op === "set") {
      // 课程级设置：rootDirection、legend、sourceRepo（null 表示恢复默认/删除）、glossary。
      if (!op.lesson || typeof op.lesson !== "object" || Array.isArray(op.lesson)) throw new Error("set 必须带 lesson 对象，例如 {\"op\":\"set\",\"lesson\":{\"rootDirection\":\"down\"}}"); // content-zh
      const bad = Object.keys(op.lesson).filter((k) => !["rootDirection", "legend", "sourceRepo", "glossary"].includes(k));
      if (bad.length) throw new Error(`set.lesson 只允许 rootDirection / legend / sourceRepo / glossary（收到 ${bad.join(", ")}）`); // content-zh
      if ("rootDirection" in op.lesson) {
        if (op.lesson.rootDirection === null) delete lesson.rootDirection;
        else lesson.rootDirection = op.lesson.rootDirection;
      }
      if ("legend" in op.lesson) {
        const lg = checkLegend(op.lesson.legend);
        if (lg && lg.length) lesson.legend = lg; else delete lesson.legend;
      }
      if ("sourceRepo" in op.lesson) {
        if (op.lesson.sourceRepo === null) delete lesson.sourceRepo;
        else lesson.sourceRepo = checkSourceRepo(op.lesson.sourceRepo);
      }
      if ("glossary" in op.lesson) lesson.glossary = checkGlossary(op.lesson.glossary);
    } else if (op.op === "remove") {
      if (op.diagram !== undefined) {
        if (op.id !== undefined) throw new Error("remove.diagram 与 remove.id 不能同时填写"); // content-zh
        if (!lessonDiagrams(lesson).some((d) => d.id === op.diagram)) throw new Error(`无法删除 diagram：${op.diagram}`); // content-zh
        const ids = elementDiagrams(lesson);
        const remaining = [...lesson.nodes, ...(lesson.groups || []), ...lesson.edges].filter((e) => ids.get(e.id) === op.diagram);
        if (remaining.length) throw new Error(`图 ${op.diagram} 非空，仍有元素：${remaining.map((e) => e.id).join(", ")}`); // content-zh
        lesson.diagrams = lessonDiagrams(lesson).filter((d) => d.id !== op.diagram); continue;
      }
      const isNode = lesson.nodes.some((n) => n.id === op.id);
      const isGroup = (lesson.groups || []).some((g) => g.id === op.id);
      if (!isNode && !lesson.edges.some((e) => e.id === op.id) && !isGroup) throw new Error(`无法删除元素：${op.id}`); // content-zh
      lesson.nodes = lesson.nodes.filter((n) => n.id !== op.id);
      lesson.edges = lesson.edges.filter((e) => e.id !== op.id && (!isNode || e.from !== op.id && e.to !== op.id));
      if (lesson.groups) {
        if (isGroup) lesson.groups = lesson.groups.filter((g) => g.id !== op.id);
        // 节点或组被删时，从其余组的 children 里清掉引用
        if (isGroup || isNode) lesson.groups.forEach((g) => {
          g.children = g.children.filter((id) => id !== op.id);
        });
      }
    } else if (op.op === "move") {
      if (!lessonDiagrams(lesson).some((d) => d.id === op.diagram)) throw new Error(`move 引用了不存在的 diagram：${op.diagram}`); // content-zh
      if (!Array.isArray(op.ids) || !op.ids.length || op.ids.some((id) => typeof id !== "string")) throw new Error("move.ids 必须是非空字符串数组"); // content-zh
      const items = new Map([...lesson.nodes, ...(lesson.groups || [])].map((e) => [e.id, e]));
      const moved = new Set();
      const collect = (id) => { if (moved.has(id)) return; const e = items.get(id); if (!e) throw new Error(`move 的节点/组不存在：${id}`); moved.add(id); for (const c of e.children || []) collect(c); }; // content-zh
      op.ids.forEach(collect);
      const before = elementDiagrams(lesson);
      const after = (id) => moved.has(id) ? op.diagram : before.get(id);
      const bad = lesson.edges.filter((e) => after(e.from) !== after(e.to));
      if (bad.length) throw new Error(`move 会造成跨图边：${bad.map((e) => `${e.id}（${e.from}→${e.to}）`).join("、")}`); // content-zh
      // 固定未移动组的归属；只挪某个子元素时须先从原组 children 移除。
      for (const g of lesson.groups || []) g.diagram = before.get(g.id);
      for (const id of moved) items.get(id).diagram = op.diagram;
      for (const e of lesson.edges) if (moved.has(e.from) && moved.has(e.to)) e.diagram = op.diagram;
    } else throw new Error(`未知操作：${op.op}`); // content-zh
  }
  checkDiagrams(lesson);
  checkModules(lesson);
  return validateLesson(lesson);
}

// —— 讲解内链接：[显示文字](node:<id>) 或 node:a,b（id 可为节点/组/边）——
export const NODE_LINK_RE = /\[([^\]]*)\]\(\s*node:([^)\s]*)\s*\)/g;
/** 从 Markdown 里取出所有 node: 链接 → [{ text, ids }] */
export function parseNodeLinks(md) {
  const out = [];
  if (typeof md !== "string") return out;
  for (const m of md.matchAll(NODE_LINK_RE)) out.push({ text: m[1], ids: m[2].split(",").map((x) => decodeURIComponent(x.trim())).filter(Boolean) });
  return out;
}
/** 校验 node: 链接引用的 id 都存在；返回错误列表（空=通过）。steps 可限定只查某几步。 */
export function nodeLinkErrors(lesson, stepIds) {
  const ids = new Set([...(lesson.nodes || []), ...(lesson.edges || []), ...(lesson.groups || [])].map((x) => x.id));
  const errs = [];
  for (const st of lesson.steps || []) {
    if (stepIds && !stepIds.includes(st.id)) continue;
    const check = (md, where) => {
      for (const l of parseNodeLinks(md)) {
        if (!l.ids.length) { errs.push(`${where} 的链接「${l.text}」node: 后没有 id`); continue; } // content-zh
        const bad = l.ids.filter((id) => !ids.has(id));
        if (bad.length) errs.push(`${where} 的链接「${l.text}」引用了不存在的 id：${bad.join(", ")}`); // content-zh
      }
    };
    check(st.narration, `第 ${st.id} 步 narration`); // content-zh
    check(st.analysis, `第 ${st.id} 步 analysis`); // content-zh
    for (const frame of st.frames ?? []) check(frame.text, `第 ${st.id} 步分镜 ${frame.id} text`); // content-zh
    (st.points || []).forEach((p, i) => {
      check(p.text, `第 ${st.id} 步子点 ${i + 1}（${p.id}）text`); // content-zh
      check(p.more, `第 ${st.id} 步子点 ${i + 1}（${p.id}）more`); // content-zh
      for (const frame of p.frames ?? []) check(frame.text, `第 ${st.id} 步子点 ${p.id} 分镜 ${frame.id} text`); // content-zh
    });
  }
  return errs;
}
export function checkNodeLinks(lesson, stepIds) {
  const errs = nodeLinkErrors(lesson, stepIds);
  if (errs.length) throw new Error(`讲解链接校验失败：${errs.slice(0, 5).join("；")}${errs.length > 5 ? `（共 ${errs.length} 处）` : ""}`); // content-zh
}

// 只收 Markdown 真正渲染为链接的 term:，包括引用式链接；代码块和行内代码不算。
export function parseTermLinks(md) {
  if (typeof md !== "string" || !md) return [];
  const root = fromMarkdown(md), definitions = new Map(), links = [];
  const walk = (node, visit) => { visit(node); for (const child of node.children || []) walk(child, visit); };
  walk(root, node => { if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url); });
  const label = node => node.value ?? (node.children || []).map(label).join("");
  walk(root, node => {
    const url = node.type === "link" ? node.url : node.type === "linkReference" ? definitions.get(node.identifier) : undefined;
    if (typeof url !== "string" || !/^term:/i.test(url)) return;
    const raw = url.slice(5);
    let id; try { id = decodeURIComponent(raw); } catch { id = raw; }
    links.push({ text: label(node), id });
  });
  return links;
}
export function termLinkErrors(lesson, stepIds, includeGlossary = true) {
  const glossary = lesson.glossary && typeof lesson.glossary === "object" ? lesson.glossary : {};
  const errors = [];
  const check = (md, where) => {
    for (const link of parseTermLinks(md)) {
      if (!link.id) errors.push(`${where} 的链接「${link.text}」term: 后没有 id`); // content-zh
      else if (!Object.hasOwn(glossary, link.id)) errors.push(`${where} 的链接「${link.text}」引用了不存在的术语 id：${link.id}`); // content-zh
    }
  };
  for (const st of lesson.steps || []) {
    if (stepIds && !stepIds.includes(st.id)) continue;
    check(st.narration, `第 ${st.id} 步 narration`); // content-zh
    check(st.analysis, `第 ${st.id} 步 analysis`); // content-zh
    for (const frame of st.frames ?? []) check(frame.text, `第 ${st.id} 步分镜 ${frame.id} text`); // content-zh
    (st.points || []).forEach((p, i) => {
      check(p.text, `第 ${st.id} 步子点 ${i + 1}（${p.id}）text`); // content-zh
      check(p.more, `第 ${st.id} 步子点 ${i + 1}（${p.id}）more`); // content-zh
      for (const frame of p.frames ?? []) check(frame.text, `第 ${st.id} 步子点 ${p.id} 分镜 ${frame.id} text`); // content-zh
    });
  }
  if (includeGlossary) for (const [id, entry] of Object.entries(glossary)) check(entry?.md, `术语 ${id} 的 md`); // content-zh
  return errors;
}
export function checkTermLinks(lesson, stepIds, includeGlossary = true) {
  const errors = termLinkErrors(lesson, stepIds, includeGlossary);
  if (errors.length) throw new Error(`术语链接校验失败：${errors.slice(0, 5).join("；")}${errors.length > 5 ? `（共 ${errors.length} 处）` : ""}`); // content-zh
}
