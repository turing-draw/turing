// 复现：布局预计算卡住时，旧逻辑会在写 KV 之前一直等，test-cloud-sync-events 的「new」8 秒超时。
// 同步 current 必须在布局超时后仍能写入。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setBeforeLayoutComputeForTest } from "../server/layout-precompute.mjs";

const root = await mkdtemp(join(tmpdir(), "turing-sync-layout-"));
const kv = new Map();
const secret = "TEST_EVENT_TOKEN_MUST_NOT_LEAK";
process.env.RUN_DIR = root;
process.env.LLM_PROVIDER = "mock";
process.env.CLOUDFLARE_KV_TOKEN = secret;
delete process.env.TURING_CLOUD_SYNC;

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  assert.ok(url.startsWith("https://api.cloudflare.com/client/v4/accounts/"));
  const key = decodeURIComponent(new URL(url).pathname.split("/").at(-1));
  if (options.method === "GET") return kv.has(key) ? Response.json(kv.get(key)) : new Response(null, { status: 404 });
  kv.set(key, JSON.parse(options.body));
  return Response.json({ success: true });
};

const { server } = await import("../server/index.mjs");
const { startSessionWatcher } = await import("../server/session.mjs");

const request = (path, body = {}) => new Promise(resolve => {
  const req = Readable.from([JSON.stringify(body)]); req.method = "POST"; req.url = path;
  const res = { status: 200, setHeader() {}, writeHead(code) { this.status = code; }, end(raw) { resolve({ status: this.status, body: JSON.parse(raw) }); } };
  server.emit("request", req, res);
});
const waitFor = async (predicate, label, ms = 8000) => {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) {
      const keys = [...kv.keys()];
      const current = kv.get("current");
      throw new Error(`等待同步超时：${label}（elapsed=${Date.now() - started}ms current=${JSON.stringify(current) ?? "无"} keys=${keys.join(",") || "空"}）`);
    }
    await new Promise(r => setTimeout(r, 30));
  }
};

// 10s hook 必须 unref：否则断言已结束后进程还要再等 hook 走完，失败时墙钟会被拖到几十秒。
const started = Date.now();
setBeforeLayoutComputeForTest(() => new Promise(r => { const t = setTimeout(r, 10000); t.unref?.(); }));
let stop;
try {
  stop = await startSessionWatcher();
  const a = await request("/api/session/new", { title: "第一课" });
  assert.equal(a.status, 200);
  await waitFor(() => kv.get("current")?.sessionId === a.body.sessionId, "new");
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 8000, `布局卡住时 current 应在 8 秒内写入，实际 ${elapsed}ms`);
  console.log(`PASS cloud-sync-layout-timeout: 布局卡住 10s 时 new 仍在 ${elapsed}ms 内写入 current`);
} finally {
  setBeforeLayoutComputeForTest(null);
  stop?.();
  process.env.TURING_CLOUD_SYNC = "0";
  globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
