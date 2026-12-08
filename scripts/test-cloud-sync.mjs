import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncSessions, scheduleCloudSync } from "../server/cloud-sync.mjs";
import { cloudConfig, DEFAULT_ACCOUNT_ID, DEFAULT_KV_ID } from "../server/cloud-config.mjs";
import { sessionResponse } from "../server/session-response.mjs";
import { computeGroupLayout, layoutKey } from "../src/lib/groupLayoutCore.ts";
import { exportCloud } from "./cloud-export.mjs";
import { main as syncCli } from "./cloud-sync.mjs";

const root = await mkdtemp(join(tmpdir(), "turing-sync-")), logs = [], calls = [], kv = new Map();
const secret = "TEST_SECRET_MUST_NOT_LEAK", oldSecret = "OLD_SECRET_MUST_NOT_LEAK";
const env = { CLOUDFLARE_KV_TOKEN: secret };
const log = (...args) => logs.push(args.join(" "));
const originals = Object.fromEntries(["log", "warn", "error"].map(k => [k, console[k]]));
for (const k of Object.keys(originals)) console[k] = log;
const mockFetch = (token = secret, account = DEFAULT_ACCOUNT_ID, namespace = DEFAULT_KV_ID) => async (url, options) => {
  assert.equal(options.headers.Authorization, `Bearer ${token}`);
  assert.ok(!url.includes(token));
  assert.ok(!(options.body || "").includes(token));
  assert.ok(url.startsWith(`https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${namespace}/values/`));
  const key = decodeURIComponent(new URL(url).pathname.split("/").at(-1)); calls.push([key, options.method]);
  if (options.method === "GET") return kv.has(key) ? Response.json(kv.get(key)) : new Response(null, { status: 404 });
  kv.set(key, JSON.parse(options.body)); return Response.json({ success: true });
};
const fetchImpl = mockFetch();
const syncPauses = [];
const opts = { runDir: root, env, fetchImpl, log, skipPublicRev: true, pause: async ms => { syncPauses.push(ms); } };
const pause = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async (predicate) => {
  const until = Date.now() + 5000;
  while (!predicate()) { if (Date.now() > until) throw new Error('后台同步超时'); await pause(20); }
};
try {
  await assert.rejects(syncCli(["--current", "a"]), /须指定 --url/, "current-only CLI reaches URL validation without assigning to a const");
  await mkdir(join(root, "sessions"));
  const raw = { sessionId: "a", title: "测试", updatedAt: "2026-11-03T01:00:00Z", lesson: { nodes: [{ id: "n", label: "N", step: 1 }], edges: [], steps: [{ id: 1, title: "一步", narration: "原文 [坏链接](node:missing)" }] } };
  const before = JSON.stringify(raw), expected = sessionResponse(raw);
  const expectedLayout = await computeGroupLayout(expected.lesson);
  const assertResponse = (actual, plain) => {
    const { layouts, ...rest } = actual;
    assert.deepEqual(rest, plain);
    assert.deepEqual(layouts[layoutKey(plain.lesson)], expectedLayout, "同步/导出携带匹配的完整布局");
  };
  assert.equal(JSON.stringify(raw), before, "共享响应不改输入"); assert.equal(expected.linkErrors.length, 1);
  assert.ok(sessionResponse({ ...raw, lesson: {} }).lessonError);
  await writeFile(join(root, "sessions/a.json"), before);
  await writeFile(join(root, "sessions/b.json"), JSON.stringify({ ...raw, sessionId: "b" }));
  await writeFile(join(root, "current-session.json"), JSON.stringify({ sessionId: "a" }));
  assert.deepEqual(cloudConfig(env), { token: secret, accountId: DEFAULT_ACCOUNT_ID, namespaceId: DEFAULT_KV_ID, enabled: true });
  assert.equal(cloudConfig({ CLOUDFLARE_KV_TOKEN: secret, CLOUDFLARE_API_TOKEN: oldSecret }).token, secret, "新变量优先");
  assert.deepEqual(await syncSessions(["a"], { ...opts, env: {} }), { skipped: true }); assert.equal(calls.length, 0);
  assert.deepEqual(await syncSessions(["a"], { ...opts, env: { ...env, TURING_CLOUD_SYNC: "0" } }), { skipped: true }); assert.equal(calls.length, 0);
  await syncSessions(["a"], { ...opts, current: "a" });
  assertResponse(kv.get("session:a"), expected); assert.deepEqual(kv.get("current"), { sessionId: "a", updatedAt: raw.updatedAt });
  assert.deepEqual(calls.map(c => c.join(" ")), [
    "session:a PUT", "index GET", "index PUT", "current PUT",
    "session:a GET", "index GET", "current GET",
  ]);
  await Promise.all([syncSessions(["b"], opts), syncSessions(["a"], opts)]);
  assert.deepEqual(kv.get("index").map(s => s.sessionId), ["a", "b"], "并发合并保留已有 index");
  const currentBefore = kv.get("current");
  await syncSessions(["b"], opts);
  assert.deepEqual(kv.get("current"), currentBefore, "未传 current 时不改线上 current");
  assert.deepEqual(syncPauses, [], "成功读回不应重试等待");
  await assert.rejects(syncSessions(["a"], { ...opts, fetchImpl: async (url, options) => {
    if (options.method === "GET" && decodeURIComponent(new URL(url).pathname.split("/").at(-1)) === "session:a") {
      return Response.json({ ...kv.get("session:a"), updatedAt: "tampered" });
    }
    return fetchImpl(url, options);
  }}), /读回不一致/);
  assert.deepEqual(syncPauses.splice(0), Array(7).fill(1000), "KV读回仍是8次尝试、7次1000ms等待");
  await syncSessions(["a"], { ...opts, env: { CLOUDFLARE_API_TOKEN: oldSecret, CLOUDFLARE_ACCOUNT_ID: "other-account", TURING_KV_ID: "other-ns" }, fetchImpl: mockFetch(oldSecret, "other-account", "other-ns") });
  const failures = [async () => { throw new Error(secret); }, async () => new Response(secret, { status: 403 }), async () => Response.json({ success: false, error: secret })];
  for (const mock of failures) await assert.rejects(syncSessions(["a"], { ...opts, fetchImpl: mock }), err => !`${err.message}\n${err.stack}\n${JSON.stringify(err.syncMeta)}`.includes(secret));
  calls.length = 0;
  scheduleCloudSync("a", { ...opts, env: { ...env, TURING_CLOUD_SYNC: "0" }, delay: 15 });
  scheduleCloudSync("a", { ...opts, env: {}, delay: 15 });
  await pause(40); assert.equal(calls.length, 0, "强制关闭及缺 token 均不调度");
  const changed = { ...raw, updatedAt: "2026-11-03T01:01:00Z" };
  await writeFile(join(root, "sessions/a.json"), JSON.stringify(changed));
  scheduleCloudSync("a", { ...opts, delay: 15 }); scheduleCloudSync("a", { ...opts, delay: 15 });
  await waitFor(() => calls.some(([key, method]) => key === "current" && method === "PUT"));
  assert.equal(calls.filter(([key, method]) => key === "session:a" && method === "PUT").length, 1, "无开关时自动开启，同一会话防抖");
  assert.equal(kv.get("session:a").updatedAt, changed.updatedAt);
  assert.equal(kv.get("index").find(s => s.sessionId === "a").updatedAt, changed.updatedAt);
  assert.equal(kv.get("current").updatedAt, changed.updatedAt);
  const beforeFailure = logs.length;
  scheduleCloudSync("a", { ...opts, delay: 15, fetchImpl: failures[0] }); await waitFor(() => logs.length > beforeFailure);
  assert.equal(logs.length - beforeFailure, 1, "后台失败仅一行日志");
  // 直接 syncSessions 须 workerUrl 读回 /api/rev；缺 URL 时不得先写 KV
  const putsBefore = calls.filter(([, method]) => method === "PUT").length;
  await assert.rejects(syncSessions(["a"], { runDir: root, env, fetchImpl, log }), /workerUrl|TURING_WORKER_URL|\/api\/rev/);
  assert.equal(calls.filter(([, method]) => method === "PUT").length, putsBefore, "缺 workerUrl 不得先写 KV");
  const worker = "https://preview.example.test";
  const fetchWithRev = async (url, options) => {
    if (String(url).startsWith(worker)) {
      const u = new URL(url);
      assert.equal(u.pathname, "/api/rev");
      const id = u.searchParams.get("session");
      const body = id ? kv.get(`session:${id}`) : kv.get("current");
      assert.ok(body, `rev fixture missing for ${u.pathname}${u.search}`);
      return Response.json({ ok: true, sessionId: body.sessionId, updatedAt: body.updatedAt });
    }
    return fetchImpl(url, options);
  };
  await syncSessions(["a"], { runDir: root, env, fetchImpl: fetchWithRev, log, current: "a", workerUrl: worker });
  // ensure /api/rev was hit via URL in fetchWithRev — count via a flag
  let revHits = 0;
  const fetchCountRev = async (url, options) => {
    if (String(url).startsWith(worker)) { revHits++; return fetchWithRev(url, options); }
    return fetchImpl(url, options);
  };
  await syncSessions(["a"], { runDir: root, env, fetchImpl: fetchCountRev, log, workerUrl: worker });
  assert.ok(revHits >= 1, "public /api/rev readback required");
  // Fake the clock only; retry counts, delay requests and readback assertions remain real.
  for (const recover of [true, false]) {
    let attempts = 0;
    const waits = [];
    const operation = syncSessions(["a"], {
      ...opts, skipPublicRev: false, workerUrl: worker, publicRevAttempts: 3, publicRevDelayMs: 125,
      pause: async ms => { waits.push(ms); },
      fetchImpl: async (url, options) => {
        if (String(url).startsWith(worker)) {
          attempts++;
          if (!recover || attempts < 3) return Response.json({ ok: false });
        }
        return fetchWithRev(url, options);
      },
    });
    if (recover) await operation;
    else await assert.rejects(operation, /api\/rev 读回失败/);
    assert.equal(attempts, 3, "公开读回保留完整重试预算");
    assert.deepEqual(waits, [125, 125], "只注入时钟，不缩短所请求的等待");
  }

  let seenAccess = null;
  const fetchAccess = async (url, options) => {
    if (String(url).startsWith(worker)) {
      seenAccess = options?.headers || {};
      return fetchWithRev(url, options);
    }
    return fetchImpl(url, options);
  };
  await syncSessions(["a"], {
    runDir: root, env: { ...env, CF_ACCESS_CLIENT_ID: "cid-test", CF_ACCESS_CLIENT_SECRET: "csec-test" },
    fetchImpl: fetchAccess, log, workerUrl: worker,
  });
  assert.equal(seenAccess["CF-Access-Client-Id"], "cid-test");
  assert.equal(seenAccess["CF-Access-Client-Secret"], "csec-test");
  const putsAccess = calls.filter(([, method]) => method === "PUT").length;
  await assert.rejects(
    syncSessions(["a"], { runDir: root, env: { ...env, CF_ACCESS_CLIENT_ID: "only-id" }, fetchImpl, log, workerUrl: worker }),
    /成对/,
  );
  assert.equal(calls.filter(([, method]) => method === "PUT").length, putsAccess, "Access 凭据不成对不得先写 KV");
  // 更新 current 时须核无参 /api/rev（指针），不只 ?session=
  const unpinned = [];
  const fetchUnpinned = async (url, options) => {
    if (String(url).startsWith(worker)) {
      const u = new URL(url);
      unpinned.push(u.pathname + u.search);
      return fetchWithRev(url, options);
    }
    return fetchImpl(url, options);
  };
  await syncSessions(["a"], { runDir: root, env, fetchImpl: fetchUnpinned, log, current: "a", workerUrl: worker });
  assert.ok(unpinned.includes("/api/rev"), "current 更新须核无参 /api/rev");
  assert.ok(unpinned.some(p => p.startsWith("/api/rev?session=a")), "会话仍核 ?session=");

  const out = join(root, "export");
  await exportCloud(["--sample"], out);
  const sample = JSON.parse(await readFile(join(out, "current.json"), "utf8"));
  assert.equal(sample.sessionId, "turing-self"); assert.equal(sample.lessonError, null);
  assert.ok(sample.layouts?.[layoutKey(sample.lesson)], "静态样例包含布局");
  assert.deepEqual(JSON.parse(await readFile(join(out, "sessions/turing-self.json"), "utf8")), sample);
  const runDirBefore = process.env.RUN_DIR; process.env.RUN_DIR = root;
  try {
    await exportCloud(["--sessions", "a", "--current", "a"], out);
    assertResponse(JSON.parse(await readFile(join(out, "current.json"), "utf8")), sessionResponse(changed));
    await assert.rejects(readFile(join(out, "sessions/turing-self.json")), /ENOENT/);
    await assert.rejects(exportCloud(["--sessions", "b"], out), /current/);
  } finally { if (runDirBefore === undefined) delete process.env.RUN_DIR; else process.env.RUN_DIR = runDirBefore; }

  for (const token of [secret, oldSecret]) assert.ok(!logs.join("\n").includes(token), "任何日志均不得出现 token");
} finally {
  Object.assign(console, originals); await rm(root, { recursive: true, force: true });
}
console.log("PASS cloud-sync: token / defaults / fallback / auto and forced off / debounce / index and current / readback / public rev / redaction / export");
