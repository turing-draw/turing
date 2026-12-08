// Repository API responses are the source; all writes require an explicit target.
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { checkSessionId } from "../server/cloud-data.mjs";
import { cloudConfig, DEFAULT_KV_ID } from "../server/cloud-config.mjs";
import { syncSessions } from "../server/cloud-sync.mjs";
import { sessionResponse, sessionResponseWithLayouts } from "../server/session-response.mjs";
import { checkDiagrams } from "../src/lib/lesson.mjs";

export const PUBLIC_URL = "https://turing.your-subdomain.workers.dev";
export const DEFAULT_SESSION = "turing-self";
const CONTENT_DIR = fileURLToPath(new URL("../content/sessions/", import.meta.url));
const BACKUP_ROOT = "<workdir>/lesson-prep";

export function parseArgs(args) {
  const options = { mode: "dry-run", url: PUBLIC_URL };
  let mode;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (["--dry-run", "--export", "--push"].includes(flag)) {
      if (mode) throw new Error("只能选择一种模式");
      options.mode = mode = flag.slice(2);
    } else if (flag === "--production") options.production = true;
    else if (["--url", "--namespace", "--session"].includes(flag) && args[i + 1] && !args[i + 1].startsWith("--")) {
      options[flag.slice(2)] = args[++i];
      if (flag === "--url") options.explicitUrl = true;
    } else throw new Error("用法：sync-content.mjs [--dry-run|--export|--push] [--session id] [--url https://host] [--namespace id] [--production]");
  }
  const url = new URL(options.url);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) throw new Error("--url 必须为不含凭据和路径的 HTTPS origin");
  options.url = url.origin;
  if (options.session) checkSessionId(options.session);
  if (options.namespace && !/^[a-fA-F0-9]{32}$/.test(options.namespace)) throw new Error("--namespace 必须为 32 位十六进制 KV ID");
  if (options.mode === "push") {
    if (!options.explicitUrl || !options.namespace) throw new Error("--push 必须显式指定 --url 和 --namespace");
    const production = options.url === PUBLIC_URL || options.namespace === DEFAULT_KV_ID;
    if (production && (!options.production || options.url !== PUBLIC_URL || options.namespace !== DEFAULT_KV_ID)) throw new Error("生产 URL 和 namespace 必须成对指定，并加 --production");
    if (!production && options.production) throw new Error("独立预览不能加 --production");
  } else if (options.production || options.namespace) throw new Error("--namespace 和 --production 仅用于 --push");
  return options;
}

// The API repeats lesson.steps and includes derived layouts. Never treat the
// whole API envelope as lesson, and never reuse stale derived fields on push.
export function toDiskSession(response, expectedId) {
  if (!response || response.ok !== true || response.test === true || response.lessonError || !response.lesson) throw new Error("课程响应无效或为测试会话");
  const sessionId = checkSessionId(response.sessionId);
  if (expectedId && sessionId !== expectedId) throw new Error("文件名与 sessionId 不一致");
  if (typeof response.title !== "string" || !response.title.trim() || typeof response.updatedAt !== "string" || !Number.isFinite(Date.parse(response.updatedAt))) throw new Error("课程 title 或 updatedAt 无效");
  const session = { sessionId, title: response.title, lesson: structuredClone(response.lesson), snapshot: response.snapshot ?? null, updatedAt: response.updatedAt };
  checkDiagrams(session.lesson);
  const checked = sessionResponse(session);
  if (checked.lessonError || checked.linkErrors.length) throw new Error("课程结构或正文链接校验失败");
  return session;
}

async function getJson(url, fetchImpl) {
  try {
    const response = await fetchImpl(url, { method: "GET", signal: AbortSignal.timeout(15000), redirect: "error" });
    if (!response.ok) throw new Error();
    return await response.json();
  } catch { throw new Error("公开课程接口读取失败"); }
}

function endpoint(origin, path, id) {
  return `${origin}${path}${id ? `?session=${encodeURIComponent(id)}` : ""}`;
}

function projection(response) {
  // Match the normalised body actually emitted by syncSessions, without layouts.
  return sessionResponse(toDiskSession(response));
}

async function backupTarget(config, id, fetchImpl, root) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/storage/kv/namespaces/${encodeURIComponent(config.namespaceId)}/values/`;
  const entries = [];
  for (const key of [`session:${id}`, "index", "current"]) {
    try {
      const response = await fetchImpl(base + encodeURIComponent(key), { method: "GET", headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(15000), redirect: "error" });
      if (response.status === 404) entries.push({ key, exists: false });
      else {
        if (!response.ok) throw new Error();
        const raw = await response.text();
        const value = JSON.parse(raw);
        if (key === "index" && !Array.isArray(value)) throw new Error();
        entries.push({ key, exists: true, raw });
      }
    } catch { throw new Error("目标 KV 备份读取失败，未开始写入"); }
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(root, `content-${id}-`));
  // Preserve exact value bytes and absence, rather than a lossy parsed copy.
  const backup = { version: 1, accountId: config.accountId, namespaceId: config.namespaceId, createdAt: new Date().toISOString(), entries };
  await writeFile(join(dir, "kv-backup.json"), JSON.stringify(backup, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  if (!isDeepStrictEqual(JSON.parse(await readFile(join(dir, "kv-backup.json"), "utf8")), backup)) throw new Error("KV 备份落盘核对失败");
  return { dir, entries };
}

async function verifyPublic(origin, expected, config, fetchImpl, { attempts, delayMs, pause }) {
  const indexUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/storage/kv/namespaces/${encodeURIComponent(config.namespaceId)}/values/index`;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      // /api/rev can fall back to the body when index is missing. Verify the
      // actual target namespace too; a valid public revision alone is insufficient.
      const indexResponse = await fetchImpl(indexUrl, { method: "GET", headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(15000), redirect: "error" });
      if (!indexResponse.ok) throw new Error();
      const index = await indexResponse.json();
      const entries = Array.isArray(index) ? index.filter(s => s?.sessionId === expected.sessionId) : [];
      if (entries.length !== 1 || entries[0].title !== expected.title || entries[0].updatedAt !== expected.updatedAt) throw new Error();
      const actual = await Promise.all([
        getJson(endpoint(origin, "/api/session/current"), fetchImpl),
        getJson(endpoint(origin, "/api/session/current", expected.sessionId), fetchImpl),
        getJson(endpoint(origin, "/api/rev"), fetchImpl),
        getJson(endpoint(origin, "/api/rev", expected.sessionId), fetchImpl),
      ]);
      if (actual.every(s => s.sessionId === expected.sessionId && s.updatedAt === expected.updatedAt)
        && actual.slice(2).every(s => s.ok === true)
        && actual.slice(0, 2).every(s => isDeepStrictEqual(s, expected))) return;
    } catch { /* KV may propagate its three keys at different times. */ }
    if (attempt + 1 < attempts) await pause(delayMs);
  }
  throw new Error("已写入，但目标 KV index、默认/固定课程或 /api/rev 读回不一致；保留备份，检查目标绑定及 KV 传播");
}

async function backupLocal(file, id, root) {
  let original;
  try { original = await readFile(file); }
  catch (err) { if (err.code === "ENOENT") return; throw err; }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(root, `import-${id}-`));
  const backupFile = join(dir, `${id}.json`);
  await writeFile(backupFile, original, { mode: 0o600, flag: "wx" });
  if (!(await readFile(backupFile)).equals(original)) throw new Error("课程本地备份落盘核对失败，未覆盖原文件");
  return backupFile;
}

export async function main(args, { env = process.env, fetchImpl = globalThis.fetch, contentDir = CONTENT_DIR, backupRoot = BACKUP_ROOT, log = console.log, attempts = 13, delayMs = 5000, pause = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const options = parseArgs(args);
  if (options.mode === "export") {
    const response = await getJson(endpoint(options.url, "/api/session/current", options.session), fetchImpl);
    toDiskSession(response, options.session);
    await mkdir(contentDir, { recursive: true });
    const file = join(contentDir, `${response.sessionId}.json`), temp = `${file}.${process.pid}.tmp`;
    const backupFile = await backupLocal(file, response.sessionId, backupRoot);
    if (backupFile) log(`[图灵] 本地正文备份已核对：${backupFile}`);
    try {
      await writeFile(temp, JSON.stringify(response, null, 2) + "\n", { flag: "wx" });
      await rename(temp, file);
    } finally { await rm(temp, { force: true }); }
    log(`[图灵] 已从公开接口导入 ${response.sessionId}`);
    return { mode: options.mode, file, backupFile };
  }
  const id = options.session || DEFAULT_SESSION;
  const source = JSON.parse(await readFile(join(contentDir, `${id}.json`), "utf8"));
  const session = toDiskSession(source, id);
  if (options.mode === "dry-run") {
    const [remote, current, fixed] = await Promise.all([
      getJson(endpoint(options.url, "/api/session/current", id), fetchImpl),
      getJson(endpoint(options.url, "/api/rev"), fetchImpl),
      getJson(endpoint(options.url, "/api/rev", id), fetchImpl),
    ]);
    const local = projection(source), online = projection(remote);
    const changedFields = Object.keys(local).filter(key => !isDeepStrictEqual(local[key], online[key]));
    const currentMatches = current.sessionId === id && current.updatedAt === session.updatedAt;
    const fixedRevMatches = fixed.sessionId === id && fixed.updatedAt === session.updatedAt;
    log(`[图灵] dry-run session=${id} 正文字段差异=${changedFields.join(",") || "无"} current=${currentMatches ? "一致" : "不同"} fixed-rev=${fixedRevMatches ? "一致" : "不同"}；未写入`);
    return { mode: options.mode, changedFields, currentMatches, fixedRevMatches };
  }
  const targetEnv = { ...env, TURING_KV_ID: options.namespace };
  const config = cloudConfig(targetEnv);
  if (!config.enabled) throw new Error("KV 同步未配置或已关闭，未开始写入");
  // Build and validate before making any external changes.
  const expected = await sessionResponseWithLayouts(session);
  const backup = await backupTarget(config, id, fetchImpl, backupRoot);
  log(`[图灵] KV 备份已核对：${join(backup.dir, "kv-backup.json")}`);
  const previous = backup.entries.find(entry => entry.key === `session:${id}`);
  if (previous.exists) {
    const old = JSON.parse(previous.raw);
    const changed = !isDeepStrictEqual(projection(old), projection(source));
    if (changed && Date.parse(session.updatedAt) <= Date.parse(old.updatedAt)) throw new Error("课程已修改但 updatedAt 未递增，未开始写入");
  }
  const runDir = join(backup.dir, "staged-run");
  await mkdir(join(runDir, "sessions"), { recursive: true, mode: 0o700 });
  await writeFile(join(runDir, "sessions", `${id}.json`), JSON.stringify(session), { mode: 0o600 });
  try {
    // One shared sync call writes body, index and current (R7), not a KV transaction.
    const result = await syncSessions([id], { current: id, runDir, env: targetEnv, fetchImpl, log, workerUrl: options.url, publicRevAttempts: attempts, publicRevDelayMs: delayMs, pause });
    if (result.skipped) throw new Error("KV 同步被跳过");
    await verifyPublic(options.url, expected, config, fetchImpl, { attempts, delayMs, pause });
  } finally { await rm(runDir, { recursive: true, force: true }); }
  log(`[图灵] 已核对默认及固定会话正文与 /api/rev：${id} ${session.updatedAt}`);
  return { mode: options.mode, backupDir: backup.dir, sessionId: id, updatedAt: session.updatedAt };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (err) {
    // No response bodies, headers, environment dumps or arbitrary network errors.
    const safe = /^(用法：|只能选择|--|生产 URL|独立预览|课程|文件名|公开课程|目标 KV|KV |已写入)/.test(err.message);
    console.error(`[图灵] ${safe ? err.message : "内容同步失败，请检查文件、目标配置与网络"}`);
    process.exitCode = 1;
  }
}
