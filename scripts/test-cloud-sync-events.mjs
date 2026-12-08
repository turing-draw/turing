// 临时目录 + 假 KV；真实 watcher 和会话路径，不启动浏览器或监听端口。
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import worker from "../worker/index.mjs";
import { startCloudPolling } from "../src/lib/cloud-poll.mjs";
import { layoutKey } from "../src/lib/groupLayoutCore.ts";

const root = await mkdtemp(join(tmpdir(), "turing-events-")), kv = new Map(), calls = [];
const secret = "TEST_EVENT_TOKEN_MUST_NOT_LEAK";
process.env.RUN_DIR = root; process.env.LLM_PROVIDER = "mock"; process.env.CLOUDFLARE_KV_TOKEN = secret;
delete process.env.TURING_CLOUD_SYNC;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  assert.ok(url.startsWith("https://api.cloudflare.com/client/v4/accounts/"));
  assert.equal(options.headers.Authorization, `Bearer ${secret}`);
  assert.ok(!url.includes(secret)); assert.ok(!(options.body || "").includes(secret));
  const key = decodeURIComponent(new URL(url).pathname.split("/").at(-1)); calls.push([key, options.method]);
  if (options.method === "GET") return kv.has(key) ? Response.json(kv.get(key)) : new Response(null, { status: 404 });
  kv.set(key, JSON.parse(options.body)); return Response.json({ success: true });
};
const { server } = await import("../server/index.mjs");
const { startSessionWatcher, pushStep, saveSession, getCurrentSession } = await import("../server/session.mjs");
const request = (path, body = {}) => new Promise(resolve => {
  const req = Readable.from([JSON.stringify(body)]); req.method = "POST"; req.url = path;
  const res = { status: 200, setHeader() {}, writeHead(code) { this.status = code; }, end(raw) { resolve({ status: this.status, body: JSON.parse(raw) }); } };
  server.emit("request", req, res);
});
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 8000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error(`等待同步超时：${label}`); await new Promise(r => setTimeout(r, 30)); }
};
let stop, stopLive;
try {
  stop = await startSessionWatcher(); // 指针尚不存在，验证后续创建和原子替换。
  const a = await request("/api/session/new", { title: "第一课" }); assert.equal(a.status, 200);
  const idA = a.body.sessionId;
  await waitFor(() => kv.get("current")?.sessionId === idA, "new");
  const initial = kv.get("current").updatedAt;
  // 将真实同步写入的假 KV 接到 Worker，再用假计时器驱动真实云端轮询。
  const workerEnv = { SESSIONS: { async get(key) { return kv.get(key) ?? null; } },
    ASSETS: { async fetch() { return new Response(null, { status: 404 }); } } };
  const cloudFetch = (path, options) => worker.fetch(new Request("https://turing.example" + path, options), workerEnv);
  const doc = new EventTarget(); doc.hidden = false;
  const live = { rev: "", checks: 0, applied: 0, lastApplyMs: 0 }; let tick;
  stopLive = startCloudPolling(async () => (await cloudFetch("/api/session/current")).json(), {
    doc, live, fetchImpl: cloudFetch, setIntervalImpl(fn, ms) { assert.equal(ms, 4000); tick = fn; return 1; }, clearIntervalImpl() {},
  });
  await waitFor(() => live.rev === `${idA}|${initial}`, "云端首屏");
  await pushStep({ narration: { title: "一步", text: "讲解" }, ops: [] });
  await waitFor(() => kv.get("current")?.sessionId === idA && kv.get("current")?.updatedAt !== initial, "push");
  assert.equal(kv.get("current").updatedAt, kv.get("session:" + idA).updatedAt);
  assert.ok(kv.get("session:" + idA).layouts?.[layoutKey(kv.get("session:" + idA).lesson)], "push 后 KV 载荷包含布局");
  assert.equal(kv.get("current").updatedAt, kv.get("index").find(s => s.sessionId === idA).updatedAt);
  tick(); await waitFor(() => live.rev === `${idA}|${kv.get("current").updatedAt}`, "push 到云端轮询");
  assert.equal(live.applied, 2, "push 后修订改变，完整课程更新一次");

  // 同一毫秒内保存也必须产生新修订号。
  const saved = await getCurrentSession(), last = saved.updatedAt, actualNow = Date.now;
  try { Date.now = () => Date.parse(last); await saveSession(saved); assert.notEqual(saved.updatedAt, last); }
  finally { Date.now = actualNow; }
  await waitFor(() => kv.get("current")?.updatedAt === saved.updatedAt, "同毫秒保存");

  const beforeReload = calls.filter(([key, method]) => key === "current" && method === "PUT").length;
  assert.equal((await request("/api/session/reload")).status, 200);
  await waitFor(() => calls.filter(([key, method]) => key === "current" && method === "PUT").length > beforeReload, "reload");

  const b = await request("/api/session/new", { title: "第二课" }); assert.equal(b.status, 200);
  const idB = b.body.sessionId;
  await waitFor(() => kv.get("current")?.sessionId === idB, "第二个 new");
  const pointer = join(root, "current-session.json"), tempPointer = join(root, "pointer.tmp");
  await writeFile(tempPointer, JSON.stringify({ sessionId: idA })); await rename(tempPointer, pointer);
  await waitFor(() => kv.get("current")?.sessionId === idA, "原子切换 current");
  assert.equal(kv.get("current").updatedAt, kv.get("session:" + idA).updatedAt);
  kv.set("current", { sessionId: idB, updatedAt: kv.get("session:" + idB).updatedAt });
  await writeFile(tempPointer, JSON.stringify({ sessionId: idA })); await rename(tempPointer, pointer);
  await waitFor(() => kv.get("current")?.sessionId === idA, "相同指针事件也应重新同步");

  const pathB = join(root, "sessions", `${idB}.json`), changed = JSON.parse(await readFile(pathB, "utf8"));
  changed.title = "磁盘热更"; changed.updatedAt = "2099-01-01T00:00:00.000Z";
  await writeFile(pathB, JSON.stringify(changed));
  await waitFor(() => kv.get("index")?.find(s => s.sessionId === idB)?.updatedAt === changed.updatedAt, "非当前会话磁盘热更");
  assert.equal(kv.get("session:" + idB).title, changed.title); assert.equal(kv.get("current").sessionId, idA);
  assert.equal(kv.get("current").updatedAt, kv.get("session:" + idA).updatedAt);
} finally {
  stopLive?.(); stop?.(); process.env.TURING_CLOUD_SYNC = "0"; globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
console.log("PASS cloud-sync-events: push → KV → rev → polling / new / reload / pointer rename / disk change");
