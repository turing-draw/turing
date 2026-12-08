import { checkSessionId, readCloudSession, readCurrentId, indexEntry, isTestSession } from "./cloud-data.mjs";
import { cloudConfig } from "./cloud-config.mjs";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let queue = Promise.resolve();
const timers = new Map();


function sameRevision(actual, expected) {
  return actual?.sessionId === expected.sessionId && actual?.updatedAt === expected.updatedAt;
}

// 私有预览（REQUIRE_ACCESS=1）读回 /api/rev 时用 Access service token；不经日志输出。
function accessHeaders({ accessClientId, accessClientSecret, env = process.env } = {}) {
  const id = accessClientId || env.CF_ACCESS_CLIENT_ID || "";
  const secret = accessClientSecret || env.CF_ACCESS_CLIENT_SECRET || "";
  if (!id && !secret) return {};
  if (!id || !secret) throw new Error("CF_ACCESS_CLIENT_ID 与 CF_ACCESS_CLIENT_SECRET 须成对提供（或传 accessClientId/accessClientSecret）");
  return { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret };
}

async function sync(ids, { current, runDir, env = process.env, fetchImpl = globalThis.fetch, log = console.log, includeTest = false, requireWrite = false, workerUrl, skipPublicRev = false, publicRevAttempts, publicRevDelayMs, accessClientId, accessClientSecret, pause = sleep } = {}) {
  const config = cloudConfig(env);
  if (!config.enabled) {
    if (!config.token) log("[图灵] 云同步未配置");
    if (requireWrite) throw new Error("KV 同步未配置或已关闭");
    return { skipped: true };
  }
  ids = [...new Set([...ids, ...(current ? [current] : [])])].map(checkSessionId);
  // 测试会话默认不上云；当前指针指向测试会话时也不改云端 current。
  const tests = new Set();
  for (const id of ids) if (await isTestSession(id, runDir)) tests.add(id);
  if (current && tests.has(current)) current = undefined;
  if (!includeTest) {
    for (const id of tests) log(`[图灵] 跳过测试会话 ${id}`);
    ids = ids.filter(id => !tests.has(id));
    if (!ids.length) {
      if (requireWrite) throw new Error("没有可写入的会话");
      return { skipped: true, test: true };
    }
  }
  if (!ids.length) throw new Error("至少指定一个 sessionId");
  // 公开面读回所需 Worker URL / Access 凭据须在首写之前校验，避免缺配置仍已发布。
  let publicOrigin = "";
  let revHeaders = {};
  if (!skipPublicRev) {
    publicOrigin = workerUrl || env.TURING_WORKER_URL || "";
    if (!publicOrigin) throw new Error("syncSessions 须提供 workerUrl（或环境变量 TURING_WORKER_URL）以读回 /api/rev；后台调度请显式 skipPublicRev:true");
    revHeaders = accessHeaders({ accessClientId, accessClientSecret, env });
  }
  // 布局可选。无上限等待 ELK 会让 2s 防抖后的同步超过调用方等待窗口（例如 events 测试的 8s）。
  const sessions = await Promise.all(ids.map(id => readCloudSession(id, runDir, { layoutTimeoutMs: 2000 })));
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/storage/kv/namespaces/${encodeURIComponent(config.namespaceId)}/values/`;
  const request = async (key, method, value) => {
    const started = Date.now();
    let status = 0;
    try {
      const res = await fetchImpl(base + encodeURIComponent(key), {
        method, headers: { Authorization: `Bearer ${config.token}`, ...(method === "PUT" ? { "Content-Type": "application/json" } : {}) },
        ...(method === "PUT" ? { body: JSON.stringify(value) } : {}), signal: AbortSignal.timeout(15000),
      });
      status = res.status;
      if (method === "GET" && status === 404) return key === "index" ? [] : null;
      if (!res.ok) throw new Error("KV 请求失败");
      if (method === "GET") return await res.json();
      // 不输出 Cloudflare 响应正文，避免第三方错误回显请求头。
      const result = await res.json();
      if (result.success !== true) throw new Error("KV 写入失败");
      return null;
    } catch (err) {
      if (err?.syncMeta) throw err;
      const fail = new Error("KV 同步失败");
      fail.syncMeta = { key, status, ms: Date.now() - started };
      throw fail;
    }
    finally { log(`[图灵] key=${key} HTTP=${status} ms=${Date.now() - started}`); }
  };
  for (const s of sessions) await request(`session:${s.sessionId}`, "PUT", s);
  const prev = await request("index", "GET");
  if (!Array.isArray(prev)) throw new Error("index 读回无效");
  const merged = new Map(prev.map(s => [s.sessionId, indexEntry(s)]));
  for (const s of sessions) merged.set(s.sessionId, indexEntry(s));
  const nextIndex = [...merged.values()].sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  await request("index", "PUT", nextIndex);
  let currentPayload;
  if (current) {
    const s = sessions.find(s => s.sessionId === current);
    currentPayload = { sessionId: s.sessionId, updatedAt: s.updatedAt };
    await request("current", "PUT", currentPayload);
  }

  // R7：写后读回本体、index，以及本次改动的 current（短重试，兼容 KV 传播延迟）。
  const readbackAttempts = 8;
  let lastError;
  for (let attempt = 0; attempt < readbackAttempts; attempt++) {
    try {
      for (const s of sessions) {
        const body = await request(`session:${s.sessionId}`, "GET");
        if (!sameRevision(body, s)) throw new Error(`会话本体读回不一致：${s.sessionId}`);
        if (body.title !== s.title) throw new Error(`会话标题读回不一致：${s.sessionId}`);
      }
      const indexRead = await request("index", "GET");
      if (!Array.isArray(indexRead)) throw new Error("index 读回无效");
      for (const s of sessions) {
        const entry = indexRead.find(row => row?.sessionId === s.sessionId);
        if (!sameRevision(entry, s) || entry.title !== s.title) throw new Error(`index 读回不一致：${s.sessionId}`);
      }
      if (currentPayload) {
        const cur = await request("current", "GET");
        if (!sameRevision(cur, currentPayload)) throw new Error("current 读回不一致");
      }
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      if (attempt + 1 < readbackAttempts) await pause(1000);
    }
  }
  if (lastError) throw lastError;

  // R7 公开面：直接调用 syncSessions 也必须读回 /api/rev（后台调度可 skipPublicRev）。
  // 内容推送等长传播场景可传 publicRevAttempts / publicRevDelayMs，默认保持短窗。
  if (!skipPublicRev) {
    const baseUrl = publicOrigin.replace(/\/?$/, "");
    const revAttempts = publicRevAttempts ?? readbackAttempts;
    const revDelayMs = publicRevDelayMs ?? 1000;
    const checkRev = async (path, expected) => {
      let revOk = false, revErr;
      for (let attempt = 0; attempt < revAttempts; attempt++) {
        try {
          const revInit = { method: "GET", cache: "no-store", signal: AbortSignal.timeout(15000) };
          if (Object.keys(revHeaders).length) revInit.headers = revHeaders;
          const res = await fetchImpl(`${baseUrl}${path}`, revInit);
          if (res.status === 404) throw new Error("rev 404");
          if (!res.ok) throw new Error(`rev HTTP ${res.status}`);
          const rev = await res.json();
          if (!sameRevision(rev, expected) || rev.ok !== true) throw new Error("rev 读回不一致");
          revOk = true; break;
        } catch (err) {
          revErr = err;
          if (attempt + 1 < revAttempts) await pause(revDelayMs);
        }
      }
      if (!revOk) throw new Error(`/api/rev 读回失败：${expected.sessionId}（${revErr?.message || revErr}）`);
    };
    // 固定会话走 ?session=（读 index/正文）；改 current 时另核无参 /api/rev（读 current 指针）。
    for (const s of sessions) {
      await checkRev(`/api/rev?session=${encodeURIComponent(s.sessionId)}`, s);
    }
    if (currentPayload) await checkRev("/api/rev", currentPayload);
  }
  return { skipped: false, count: sessions.length, readback: true, currentUpdated: !!currentPayload, publicRev: !skipPublicRev };
}

// 进程内串行合并 index；KV 没有 CAS，跨进程仍需单写者。
export function syncSessions(ids, options) {
  const next = queue.then(() => sync(ids, options));
  queue = next.catch(() => {});
  return next;
}

// 每会话防抖；后台失败只记一行固定格式，不阻塞本地响应。
export function scheduleCloudSync(id, { runDir, env = process.env, delay = 2000, fetchImpl, log = console.log } = {}) {
  if (!cloudConfig(env).enabled) return;
  try { checkSessionId(id); } catch { return; }
  clearTimeout(timers.get(id));
  const timer = setTimeout(async () => {
    timers.delete(id);
    const started = Date.now();
    try {
      // 仅当本地 current 本来就是该会话时同步 current，避免把非当前会话推成线上 current。
      const localCurrent = await readCurrentId(runDir).catch(() => undefined);
      const current = localCurrent === id ? id : undefined;
      await syncSessions([id], { current, runDir, env, fetchImpl, log, skipPublicRev: true });
    } catch (err) {
      if (!err.syncMeta) log(`[图灵] key=session:${id} HTTP=0 ms=${Date.now() - started}`);
    }
  }, delay);
  timer.unref?.();
  timers.set(id, timer);
}

// 从 KV 删掉指定会话并从 index 去掉（测试清理用）；不动 current。
export async function removeSessions(ids, { env = process.env, fetchImpl = globalThis.fetch, log = console.log } = {}) {
  const config = cloudConfig(env);
  if (!config.enabled) return { skipped: true };
  ids = ids.map(checkSessionId);
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/storage/kv/namespaces/${encodeURIComponent(config.namespaceId)}/values/`;
  const call = async (key, method, body) => {
    const res = await fetchImpl(base + encodeURIComponent(key), { method, headers: { Authorization: `Bearer ${config.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
    log(`[图灵] key=${key} ${method} HTTP=${res.status}`);
    if (method === "GET") return res.status === 404 ? [] : res.json();
    if (!res.ok && res.status !== 404) throw new Error(`KV ${method} 失败`);
  };
  const run = async () => {
    for (const id of ids) await call(`session:${id}`, "DELETE");
    const prev = await call("index", "GET");
    if (Array.isArray(prev)) await call("index", "PUT", prev.filter(s => !ids.includes(s.sessionId)));
    return { skipped: false, count: ids.length };
  };
  const next = queue.then(run);
  queue = next.catch(() => {});
  return next;
}
