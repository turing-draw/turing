import http from "node:http";
import { createLocalStreamRouter } from "./stream-local.mjs";
import { sessionResponseWithLayouts } from "./session-response.mjs";
import { teachingCourseRevision } from "./teaching-revision.mjs";
import { scheduleCloudSync } from "./cloud-sync.mjs";
import { cloudConfig } from "./cloud-config.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { makePrompt, makeDrawOpsPrompt } from "./prompt.mjs";
import { validateLesson, applyOps, diagramLesson, lessonDiagrams } from "../src/lib/lesson.mjs";
import { parseTeachingAction, validateTeachingFrame } from "../src/lib/teaching-actions.mjs";
import * as codex from "./providers/codex.mjs";
import * as mock from "./providers/mock.mjs";
import * as openai from "./providers/openai.mjs";
import * as codexExec from "./providers/codex-exec.mjs";
import { makeSnapshot } from "./snapshot.mjs";
import { mkdir, writeFile, readFile, chmod } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import {
  createSession,
  getCurrentSession, getSessionById,
  saveSession,
  pushStep,
  addSseClient,
  broadcast,
  emptyLesson,
  startSessionWatcher,
  reloadCurrentSessionFromDisk,
} from "./session.mjs";

const providers = {
  codex,
  mock,
  openai,
  "codex-exec": codexExec
};
const providerName = process.env.LLM_PROVIDER || "codex";
const provider = providers[providerName];
if (!provider) throw new Error(`未知 LLM_PROVIDER：${providerName}`);

// Scan for balanced objects while respecting strings; status lines and fences are ignored.
export function extractJson(text) {
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{") continue;
    let depth = 0, quoted = false, escaped = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === "\"") quoted = false;
        continue;
      }
      if (c === "\"") quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  throw new Error("模型没有返回完整的 JSON 对象");
}

export async function chat(body) {
  if (!body || typeof body.message !== "string" || !body.message.trim()) throw new Error("请输入问题");
  if (body.history !== undefined && !Array.isArray(body.history)) throw new Error("history 必须是数组");
  const lesson = body.lesson == null ? null : validateLesson(body.lesson);
  const request = {
    ...body,
    lesson
  };
  let reason = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await provider.generate(makePrompt(request, reason), request);
      const result = extractJson(raw);
      if (typeof result.reply !== "string") throw new Error("缺少 reply");
      if (!lesson) {
        if (!result.lesson) throw new Error("缺少 lesson");
        result.lesson = validateLesson(result.lesson);
      } else {
        if (!Array.isArray(result.ops)) throw new Error("缺少 ops");
        let next = applyOps(lesson, result.ops);
        if (result.steps !== undefined) {
          if (!Array.isArray(result.steps)) throw new Error("steps 必须是数组");
          next = validateLesson({
            ...next,
            steps: result.steps
          });
          result.steps = next.steps;
        }
      }
      return result;
    } catch (error) {
      reason = error instanceof Error ? error.message : "未知错误";
    }
  }
  throw new Error(reason);
}

/** 仅生成 ops（session/push 的 draw 路径） */
async function generateOpsOnly(draw, lesson) {
  let reason = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await provider.generate(makeDrawOpsPrompt({ draw, lesson }, reason), { message: draw, lesson });
      const result = extractJson(raw);
      if (!Array.isArray(result.ops)) throw new Error("缺少 ops");
      // 干跑一次校验
      applyOps(lesson && Array.isArray(lesson.nodes) ? lesson : emptyLesson(), result.ops);
      return result.ops;
    } catch (error) {
      reason = error instanceof Error ? error.message : "未知错误";
    }
  }
  throw new Error(reason || "画图指令未能生成有效 ops");
}

const RUN_DIR = process.env.RUN_DIR || resolve(homedir(), "draw-learn/run");
const SNAP_DIR = resolve(RUN_DIR, "snapshots");
const LATEST = resolve(RUN_DIR, "latest-lesson.json");

// 给结果补上：完整 lesson（edit 时由 ops 合成）+ snapshot，并记为 latest
async function finish(result, baseLesson, started, source) {
  let lesson = result.lesson;
  if (!lesson && baseLesson) {
    lesson = applyOps(validateLesson(baseLesson), result.ops || []);
    if (result.steps) lesson = validateLesson({ ...lesson, steps: result.steps });
  }
  const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const snapshot = lesson ? await makeSnapshot(lesson, SNAP_DIR, id) : null;
  const out = { ok: true, id, reply: result.reply, lesson, ...(result.ops ? { ops: result.ops } : {}), ...(result.steps ? { steps: result.steps } : {}), snapshot, ms: Date.now() - started };
  if (lesson) {
    try {
      await mkdir(RUN_DIR, { recursive: true });
      await writeFile(LATEST, JSON.stringify({ id, source, savedAt: new Date().toISOString(), reply: out.reply, lesson, snapshot }, null, 1), { mode: 0o600 });
      await chmod(LATEST, 0o600);
    } catch (e) { console.error("[latest] 写入失败", e.message); }
  }
  return out;
}

const send = (res, code, obj) => { res.writeHead(code); res.end(JSON.stringify(obj)); };
async function readBody(req) {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 1e6) throw new Error("请求过大"); }
  return raw ? JSON.parse(raw) : {};
}

const localStreams = createLocalStreamRouter();
export const server = http.createServer(async (req, res) => {
  if (await localStreams(req, res)) return;
  const url = (req.url || "").split("?")[0];

  // SSE：必须在设 JSON content-type 之前处理
  if (req.method === "GET" && url === "/api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    res.write(":\n\n"); // 打开流
    const remove = addSseClient(res);
    req.on("close", remove);
    return;
  }

  res.setHeader("Content-Type", "application/json; charset=utf-8");

  // Transient local presentation only. No course/KV write, journal or replay claim.
  if (req.method === "POST" && url === "/api/teaching-action") {
    try {
      const event = parseTeachingAction(await readBody(req));
      const session = await getSessionById(event.sessionId);
      if (!session || teachingCourseRevision(session.lesson) !== event.courseRevision) return send(res, 409, { ok: false, error: "图解版本不匹配" });
      const lesson = validateLesson(session.lesson);
      if (!lessonDiagrams(lesson).some(diagram => diagram.id === event.diagramId)) return send(res, 400, { ok: false, error: "图不存在" });
      const selected = diagramLesson(lesson, event.diagramId);
      for (const frame of event.frames) validateTeachingFrame(frame, selected);
      broadcast("teaching-action", event);
      return send(res, 202, { ok: true, eventId: event.eventId, delivery: "transient", replay: false });
    } catch (error) {
      return send(res, 400, { ok: false, error: error instanceof Error ? error.message : "无效讲解事件" });
    }
  }

  if (req.method === "GET" && (url === "/api/health" || url === "/health")) {
    return send(res, 200, { ok: true, provider: providerName, ...(provider.describe ? provider.describe() : {}) });
  }
  if (req.method === "GET" && url.startsWith("/api/snapshot/")) {
    const id = url.slice("/api/snapshot/".length);
    if (!/^[\w-]+$/.test(id)) return send(res, 400, { ok: false, error: "id 不合法" });
    try {
      const png = await readFile(resolve(SNAP_DIR, `${id}.png`));
      res.setHeader("Content-Type", "image/png"); res.writeHead(200); return res.end(png);
    } catch { return send(res, 404, { ok: false, error: "快照不存在" }); }
  }
  if (req.method === "GET" && url === "/api/lesson/latest") {
    try { return send(res, 200, { ok: true, ...JSON.parse(await readFile(LATEST, "utf8")) }); }
    catch { return send(res, 404, { ok: false, error: "还没有 lesson" }); }
  }

  // —— 会话 API（方案 A）——
  if (req.method === "GET" && url === "/api/session/current") {
    // ?session=<id>：只读预览指定会话，不切换 current 指针
    const pinned = new URL(req.url || "/", "http://x").searchParams.get("session");
    const session = pinned ? await getSessionById(pinned) : await getCurrentSession();
    if (!session) return send(res, 404, { ok: false, error: "还没有会话，先 POST /api/session/new" });
    const response = await sessionResponseWithLayouts(session);
    return send(res, 200, { ...response, courseRevision: response.lessonError || !response.lesson ? null : teachingCourseRevision(session.lesson) });
  }

  if (req.method === "POST" && url === "/api/session/new") {
    const started = Date.now();
    try {
      const body = await readBody(req);
      const session = await createSession(body.title, { test: body.test === true });
      scheduleCloudSync(session.sessionId, { runDir: RUN_DIR });
      return send(res, 200, { ok: true, sessionId: session.sessionId, title: session.title, ms: Date.now() - started });
    } catch (error) {
      return send(res, 400, { ok: false, error: error instanceof Error ? error.message : "请求失败", ms: Date.now() - started });
    }
  }

  if (req.method === "POST" && url === "/api/session/push") {
    const started = Date.now();
    try {
      const body = await readBody(req);
      if (!body.narration) throw new Error("narration 必填：{title, text}");

      let ops = Array.isArray(body.ops) ? body.ops : null;
      const hasOps = ops && ops.length > 0;
      const hasDraw = typeof body.draw === "string" && body.draw.trim();

      if (!hasOps && hasDraw) {
        const current = await getCurrentSession();
        const base = current?.lesson || emptyLesson(body.narration?.title);
        ops = await generateOpsOnly(body.draw.trim(), base);
      }

      const { session, stepId, lesson } = await pushStep({
        narration: body.narration,
        html: body.html,
        html_en: body.html_en,
        ops: hasOps || hasDraw ? ops : null,
        focus: body.focus,
        demo: body.demo !== undefined ? body.demo : body.narration?.demo,
        frames: body.frames !== undefined ? body.frames : body.narration?.frames,
        source: body.source || "学习",
        points: body.points ?? body.narration?.points,
        gist: body.gist !== undefined ? body.gist : body.narration?.gist,
        kind: body.kind ?? body.narration?.kind,
        diagram: body.diagram ?? body.narration?.diagram,
        glossary: body.glossary
      });

      const snapId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
      const snapshot = lesson ? await makeSnapshot(lesson, SNAP_DIR, snapId) : null;
      session.snapshot = snapshot;
      await saveSession(session);

      // 同步最新到 latest-lesson，方便旧接口读
      try {
        await mkdir(RUN_DIR, { recursive: true });
        await writeFile(LATEST, JSON.stringify({
          id: snapId,
          source: "/api/session/push",
          savedAt: new Date().toISOString(),
          reply: body.narration?.title || "",
          lesson,
          snapshot
        }, null, 1), { mode: 0o600 });
        await chmod(LATEST, 0o600);
      } catch (e) { console.error("[latest] 写入失败", e.message); }

      scheduleCloudSync(session.sessionId, { runDir: RUN_DIR });
      return send(res, 200, {
        ok: true,
        sessionId: session.sessionId,
        stepId,
        lesson,
        snapshot,
        ms: Date.now() - started
      });
    } catch (error) {
      return send(res, 400, { ok: false, error: error instanceof Error ? error.message : "请求失败", ms: Date.now() - started });
    }
  }

  if (req.method === "POST" && url === "/api/session/reload") {
    const started = Date.now();
    try {
      const result = await reloadCurrentSessionFromDisk("reload");
      if (!result.ok) return send(res, 404, { ok: false, error: result.error || "无当前会话", ms: Date.now() - started });
      const session = result.session;
      return send(res, 200, {
        ok: true,
        changed: result.changed,
        sessionId: session.sessionId,
        title: session.title,
        lesson: session.lesson,
        steps: session.lesson?.steps || [],
        updatedAt: session.updatedAt,
        ms: Date.now() - started,
      });
    } catch (error) {
      return send(res, 400, { ok: false, error: error instanceof Error ? error.message : "请求失败", ms: Date.now() - started });
    }
  }

  if (req.method !== "POST" || !["/api/chat", "/api/lesson", "/api/lesson/edit"].includes(url)) {
    return send(res, 404, { ok: false, error: "接口不存在" });
  }
  const started = Date.now();
  try {
    const body = await readBody(req);
    let result, base;
    if (url === "/api/chat") {
      base = body.lesson ?? null;
      result = await chat(body);
    } else {
      if (typeof body.prompt !== "string" || !body.prompt.trim()) throw new Error("prompt 必填");
      if (url === "/api/lesson/edit" && body.lesson == null) throw new Error("edit 需要 lesson（可用 /api/lesson/latest 里的 lesson）");
      base = url === "/api/lesson" ? null : body.lesson;
      let message = body.prompt;
      if (url === "/api/lesson" && body.layout) message += `\n（请使用 layout: "${body.layout === "sequence" ? "sequence" : "flow"}"）`;
      if (body.language && body.language !== "zh") message += `\n（标签语言：${body.language}）`;
      result = await chat({ message, lesson: base, history: Array.isArray(body.history) ? body.history : [] });
    }
    send(res, 200, await finish(result, base, started, url));
  } catch (error) {
    send(res, 400, { ok: false, error: error instanceof Error ? error.message : "请求失败", ms: Date.now() - started });
  }
});

server.on("close", () => localStreams.dispose());

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const shutdown = () => {
    localStreams.dispose();
    server.close(() => process.exit(0));
    // Existing legacy SSE or incomplete uploads must not keep a terminating process alive.
    setTimeout(() => { server.closeAllConnections(); process.exit(0); }, 1000).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "127.0.0.1";
  server.listen(port, host, () => {
    console.log(`图灵后端已启动：${host}:${port}（provider: ${providerName}${provider.describe ? `, model: ${provider.describe().model}` : ""}）`);
    if (!cloudConfig().token) console.log("[图灵] 云同步未配置");
    void startSessionWatcher();
  });
}
