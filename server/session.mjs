import { htmlFields } from "../src/lib/htmlExplanation.mjs";
import { scheduleCloudSync } from "./cloud-sync.mjs";
import { scheduleSessionLayouts } from "./layout-precompute.mjs";

// 会话存储 + SSE：供「学习」bot 边讨论边推讲解
import { mkdir, writeFile, readFile, chmod, readdir } from "node:fs/promises";
import { watch } from "node:fs";
import { resolve, basename, extname } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { homedir } from "node:os";
import { validateLesson, applyOps, checkPoints, checkDemo, checkFrames, checkNoteText, checkNodeLinks, nodeLinkErrors, checkGlossary, checkTermLinks, termLinkErrors, checkStepKind, checkDiagrams } from "../src/lib/lesson.mjs";

const RUN_DIR = process.env.RUN_DIR || resolve(homedir(), "draw-learn/run");
const SESS_DIR = resolve(RUN_DIR, "sessions");
const CURRENT_PTR = resolve(RUN_DIR, "current-session.json");

/** @type {Set<import('node:http').ServerResponse>} */
const sseClients = new Set();

let lastBroadcastKey = "";
let watchTimer = null;
let watching = false;
let watchers = [];

function sessionFingerprint(session) {
  if (!session) return "";
  const lesson = session.lesson || {};
  const body = JSON.stringify({
    sessionId: session.sessionId,
    title: session.title,
    lesson,
  });
  return createHash("sha1").update(body).digest("hex");
}

export function noteSessionWrite(session) {
  if (session) lastBroadcastKey = sessionFingerprint(session);
}


export function emptyLesson(title = "未命名图解") {
  return {
    title,
    layout: "flow",
    direction: "TB",
    nodes: [],
    edges: [],
    groups: [],
    steps: []
  };
}

async function ensureDirs() {
  await mkdir(SESS_DIR, { recursive: true, mode: 0o700 });
  await mkdir(RUN_DIR, { recursive: true, mode: 0o700 });
}

async function writeJson(path, obj) {
  await writeFile(path, JSON.stringify(obj, null, 1), { mode: 0o600 });
  await chmod(path, 0o600);
}

function sessionPath(id) {
  if (!/^[\w-]+$/.test(id)) throw new Error("sessionId 不合法");
  return resolve(SESS_DIR, `${id}.json`);
}

export async function createSession(title, { test = false } = {}) {
  await ensureDirs();
  const sessionId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const session = {
    sessionId,
    title: typeof title === "string" && title.trim() ? title.trim() : "未命名图解",
    createdAt: now,
    updatedAt: now,
    lesson: emptyLesson(typeof title === "string" && title.trim() ? title.trim() : "未命名图解"),
    snapshot: null,
    ...(test ? { test: true } : {})
  };
  await writeJson(sessionPath(sessionId), session);
  await writeJson(CURRENT_PTR, { sessionId, updatedAt: now });
  noteSessionWrite(session);
  scheduleSessionLayouts(session);
  broadcast("lesson-updated", {
    sessionId,
    stepId: null,
    title: session.title,
    stepCount: 0,
    reason: "new"
  });
  return session;
}

/** 只读：按 id 读指定会话（不改 current 指针），供 ?session= 预览/验证 */
export async function getSessionById(id) {
  if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id)) return null;
  await ensureDirs();
  try {
    return JSON.parse(await readFile(sessionPath(id), "utf8"));
  } catch {
    return null;
  }
}

export async function getCurrentSession() {
  await ensureDirs();
  try {
    const ptr = JSON.parse(await readFile(CURRENT_PTR, "utf8"));
    const session = JSON.parse(await readFile(sessionPath(ptr.sessionId), "utf8"));
    return session;
  } catch {
    return null;
  }
}

export async function saveSession(session) {
  await ensureDirs();
  const now = Date.now(), previous = Date.parse(session.updatedAt);
  session.updatedAt = new Date(Number.isFinite(previous) && previous >= now ? previous + 1 : now).toISOString();
  await writeJson(sessionPath(session.sessionId), session);
  await writeJson(CURRENT_PTR, { sessionId: session.sessionId, updatedAt: session.updatedAt });
  noteSessionWrite(session);
  scheduleSessionLayouts(session);
  return session;
}

/** 把新增元素的 step 统一改成 nextStepId，确保「一段讲解 = 一步」 */
export function normalizeOpsForStep(ops, nextStepId) {
  if (!Array.isArray(ops)) throw new Error("ops 必须是数组");
  return ops.map((op) => {
    if (!op || typeof op !== "object") throw new Error("无效操作");
    if (op.op === "add" && op.node) {
      return { ...structuredClone(op), node: { ...structuredClone(op.node), step: nextStepId } };
    }
    if (op.op === "add" && op.edge) {
      return { ...structuredClone(op), edge: { ...structuredClone(op.edge), step: nextStepId } };
    }
    if (op.op === "add" && op.group) {
      return { ...structuredClone(op), group: { ...structuredClone(op.group), step: nextStepId } };
    }
    return structuredClone(op);
  });
}

/**
 * 追加一步讲解。narration.text 原文原样写入，绝不改写。
 * @returns {{ session, stepId, lesson, appliedOps }}
 */
export async function pushStep({ narration, ops, focus, source, points, kind, diagram, glossary, gist, demo, frames, html, html_en }) {
  if (!narration || typeof narration !== "object") throw new Error("narration 必填");
  if (typeof narration.title !== "string" || !narration.title.trim()) throw new Error("narration.title 必填");
  if (typeof narration.text !== "string") throw new Error("narration.text 必填（可为空字符串，但必须是字符串）");
  // 关键：讲解原文不得改写
  if (narration.analysis != null && typeof narration.analysis !== "string") throw new Error("narration.analysis 必须是字符串（Markdown）");
  const narrationText = narration.text;
  const narrationTitle = narration.title;
  // 子要点：narration.points 或顶层 points，严格校验
  const checkedFrames = checkFrames(frames !== undefined ? frames : narration.frames);
  const checkedDemo = checkDemo(demo !== undefined ? demo : narration.demo);
  const checkedPoints = checkPoints(points ?? narration.points);
  const checkedGist = checkNoteText(gist !== undefined ? gist : narration.gist, 20, "gist");
  const stepKindValue = checkStepKind(kind ?? narration.kind);
  const setGlossary = Array.isArray(ops) && ops.some(op => op?.op === "set" && op.lesson && Object.hasOwn(op.lesson, "glossary"));
  if (glossary !== undefined && setGlossary) throw new Error("glossary 只能在请求顶层或 set.lesson 中提供一次");
  const checkedGlossary = glossary === undefined ? undefined : checkGlossary(glossary);
  const glossaryChanged = glossary !== undefined || setGlossary;

  let session = await getCurrentSession();
  if (!session) session = await createSession(narrationTitle);

  const baseLesson = session.lesson?.nodes ? session.lesson : emptyLesson(session.title);
  checkDiagrams(baseLesson);
  // 保留已有 steps 的原文（含 source）
  const prevSteps = Array.isArray(baseLesson.steps) ? baseLesson.steps.map((s) => ({ ...s })) : [];
  const nextStepId = prevSteps.length + 1;

  let lesson = {
    ...baseLesson,
    ...(checkedGlossary !== undefined ? { glossary: checkedGlossary } : {}),
    // 暂时清空 steps，避免 applyOps→validateLesson 用旧 steps 补洞时干扰
    steps: prevSteps
  };

  let appliedOps = [];
  if (Array.isArray(ops) && ops.length > 0) {
    appliedOps = normalizeOpsForStep(ops, nextStepId);
    // 先用空 steps 应用 ops，再手工合并 prevSteps + 新步，避免 validate 改写讲解原文
    lesson = applyOps({ ...lesson, steps: [] }, appliedOps);
  } else {
    lesson = validateLesson({ ...lesson, nodes: lesson.nodes || [], edges: lesson.edges || [], steps: prevSteps });
  }

  const focusIds = Array.isArray(focus) ? focus.filter((id) => typeof id === "string") : [];
  const newStep = {
    id: nextStepId,
    title: narrationTitle,
    narration: narrationText, // 原文，不改写
    ...htmlFields({ html: html !== undefined ? html : narration.html, html_en: html_en !== undefined ? html_en : narration.html_en }),
    ...(narration.analysis != null ? { analysis: narration.analysis } : {}),
    ...(checkedGist ? { gist: checkedGist } : {}),
    focus: focusIds,
    ...(checkedDemo !== undefined ? { demo: checkedDemo } : {}),
    ...(checkedFrames !== undefined ? { frames: checkedFrames } : {}),
    source: typeof source === "string" && source ? source : "学习",
    ...(stepKindValue ? { kind: stepKindValue } : {}),
    ...((diagram ?? narration.diagram) !== undefined ? { diagram: diagram ?? narration.diagram } : {}),
    ...(checkedPoints && checkedPoints.length ? { points: checkedPoints } : {})
  };

  // 合并：保留此前每一步的原文 + 新步
  const mergedSteps = [...prevSteps, newStep];

  checkDiagrams({ ...lesson, steps: mergedSteps });
  lesson = validateLesson({
    ...lesson,
    title: session.title || lesson.title,
    steps: mergedSteps
  });

  // validateLesson 会丢掉 source，再写回去
  lesson.steps = lesson.steps.map((s, i) => {
    const original = mergedSteps[i] || mergedSteps.find((x) => x.id === s.id) || {};
    return {
      ...s,
      // 再次钉死 narration 原文
      narration: typeof original.narration === "string" ? original.narration : s.narration,
      title: typeof original.title === "string" && original.title ? original.title : s.title,
      source: original.source
    };
  });

  // 本次推送的步骤里 [文字](node:id) 链接必须引用存在的节点/组/边（未知 id 拒绝，不写盘）
  checkNodeLinks(lesson, [nextStepId]);
  // 替换术语表可能影响旧讲解和术语解释；否则只检查本次追加的讲解。
  checkTermLinks(lesson, glossaryChanged ? undefined : [nextStepId], glossaryChanged);

  session.lesson = lesson;
  session.title = session.title || lesson.title;
  await saveSession(session);

  broadcast("lesson-updated", {
    sessionId: session.sessionId,
    stepId: nextStepId,
    title: newStep.title,
    stepCount: lesson.steps.length,
    reason: "push"
  });

  return { session, stepId: nextStepId, lesson, appliedOps };
}

export function broadcast(event, payload) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

export function addSseClient(res) {
  sseClients.add(res);
  res.write(`event: ping\ndata: ${JSON.stringify({ t: Date.now() })}\n\n`);
  return () => sseClients.delete(res);
}

export function sseClientCount() {
  return sseClients.size;
}

// 定时 ping，避免代理断开
setInterval(() => {
  if (sseClients.size === 0) return;
  broadcast("ping", { t: Date.now() });
}, 15000).unref?.();


export async function reloadCurrentSessionFromDisk(reason = "disk") {
  const session = await getCurrentSession();
  if (!session) return { ok: false, error: "无当前会话" };
  scheduleSessionLayouts(session);
  // 指针切回同一会话也要同步 current，不能被内容指纹去重。
  scheduleCloudSync(session.sessionId, { runDir: RUN_DIR });
  const key = sessionFingerprint(session);
  if (key && key === lastBroadcastKey && reason !== "reload") {
    return { ok: true, changed: false, session };
  }
  lastBroadcastKey = key;
  try { if (session.lesson) session.lesson = validateLesson(session.lesson); } catch (err) {
    console.warn(`[session-watch] 会话 ${session.sessionId} 校验失败（前端保留上一版）：${err?.message || err}`);
  }
  try { const le = session.lesson ? [...nodeLinkErrors(session.lesson), ...termLinkErrors(session.lesson)] : []; if (le.length) console.warn(`[session-watch] 会话 ${session.sessionId} 讲解链接有未知 id（前端降级为普通文字）：${le.slice(0, 5).join("；")}`); } catch { /* ignore */ }
  broadcastSessionUpdate(session, reason);
  return { ok: true, changed: true, session };
}

function broadcastSessionUpdate(session, reason) {
  const stepCount = session.lesson?.steps?.length || 0;
  broadcast("lesson-updated", {
    sessionId: session.sessionId,
    stepId: stepCount || null,
    title: session.title || session.lesson?.title || "",
    stepCount,
    reason,
  });
}

export async function startSessionWatcher() {
  if (watching) return stopSessionWatcher;
  watching = true;
  await ensureDirs();
  const pendingSessionIds = new Set();
  let unknownSession = false;
  const schedule = (sessionId) => {
    if (sessionId === null) unknownSession = true;
    else if (sessionId) pendingSessionIds.add(sessionId);
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      watchTimer = null;
      const ids = new Set(pendingSessionIds), scanSessions = unknownSession;
      pendingSessionIds.clear(); unknownSession = false;
      void (async () => {
        const current = await reloadCurrentSessionFromDisk("disk");
        // fs.watch may omit the filename; still invalidate pinned viewers.
        if (scanSessions) for (const name of await readdir(SESS_DIR)) {
          if (/^[\w-]{1,80}\.json$/.test(name)) ids.add(name.slice(0, -5));
        }
        // Current's fingerprint cannot deduplicate edits to other sessions.
        // These are snapshot invalidations, not a replay of teaching actions.
        for (const id of ids) {
          if (id === current.session?.sessionId) continue;
          const session = await getSessionById(id);
          if (session) broadcastSessionUpdate(session, "disk");
        }
      })().catch((err) => {
        console.warn("[session-watch]", err?.message || err);
      });
    }, 280);
  };
  const onEvent = (filename) => {
    if (!filename) {
      schedule(null);
      return;
    }
    const name = basename(String(filename));
    if (name.startsWith(".") || name.endsWith("~") || name.endsWith(".tmp") || name.endsWith(".swp")) return;
    if (name === "current-session.json") schedule();
    else if (extname(name) === ".json") {
      const id = name.slice(0, -5);
      schedule(id);
      scheduleCloudSync(id, { runDir: RUN_DIR });
    }
  };
  try {
    watchers.push(watch(SESS_DIR, { persistent: true }, (_event, filename) => onEvent(filename)));
    // 监听目录而非指针 inode，兼容文件首次创建和原子替换。
    watchers.push(watch(RUN_DIR, { persistent: true }, (_event, filename) => {
      if (!filename || String(filename) === "current-session.json") schedule();
    }));
    console.log(`[session-watch] 监听 ${SESS_DIR}`);
    return stopSessionWatcher;
  } catch (err) {
    console.warn("[session-watch] 无法启动", err?.message || err);
    stopSessionWatcher();
  }
}

function stopSessionWatcher() {
  for (const watcher of watchers) watcher.close();
  watchers = []; watching = false;
  if (watchTimer) clearTimeout(watchTimer);
  watchTimer = null;
}
