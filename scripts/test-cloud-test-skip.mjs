// 测试会话（test:true）不会被自动同步上云，也不会改云端 current；显式 includeTest 才同步；removeSessions 清 KV + index。
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncSessions, removeSessions } from "../server/cloud-sync.mjs";
const root = await mkdtemp(join(tmpdir(), "turing-testskip-")), kv = new Map(), logs = [];
const env = { CLOUDFLARE_KV_TOKEN: "T_MUST_NOT_LEAK" }, log = m => logs.push(m);
const fetchImpl = async (url, o) => {
  const key = decodeURIComponent(new URL(url).pathname.split("/").at(-1));
  if (o.method === "GET") return kv.has(key) ? Response.json(kv.get(key)) : new Response(null, { status: 404 });
  if (o.method === "DELETE") { kv.delete(key); return Response.json({ success: true }); }
  kv.set(key, JSON.parse(o.body)); return Response.json({ success: true });
};
const lesson = { nodes: [{ id: "n", label: "N", step: 1 }], edges: [], steps: [{ id: 1, title: "一步", narration: "x" }] };
try {
  await mkdir(join(root, "sessions"));
  await writeFile(join(root, "sessions", "real.json"), JSON.stringify({ sessionId: "real", title: "真", updatedAt: "2026-11-03T01:00:00Z", lesson }));
  await writeFile(join(root, "sessions", "tmp.json"), JSON.stringify({ sessionId: "tmp", title: "测", test: true, updatedAt: "2026-11-03T02:00:00Z", lesson }));
  const o = { runDir: root, env, fetchImpl, log, skipPublicRev: true };
  await syncSessions(["real"], { ...o, current: "real" });
  assert.deepEqual(kv.get("current").sessionId, "real");
  assert.deepEqual(await syncSessions(["tmp"], { ...o, current: "tmp" }), { skipped: true, test: true });
  assert.ok(!kv.has("session:tmp") && kv.get("current").sessionId === "real");
  await syncSessions(["real"], { ...o, current: "tmp" }); // 本地 current 指向测试会话：云端 current 不动
  assert.equal(kv.get("current").sessionId, "real");
  await syncSessions(["tmp"], { ...o, includeTest: true, current: "tmp" });
  assert.ok(kv.has("session:tmp") && kv.get("current").sessionId === "real");
  assert.equal(kv.get("index").length, 2);
  await removeSessions(["tmp"], { env, fetchImpl, log });
  assert.ok(!kv.has("session:tmp"));
  assert.deepEqual(kv.get("index").map(s => s.sessionId), ["real"]);
  assert.ok(logs.every(l => !l.includes("T_MUST_NOT_LEAK")));
  console.log("PASS cloud test-session skip / explicit include / remove");
} finally { await rm(root, { recursive: true, force: true }); }
