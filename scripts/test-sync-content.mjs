import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, parseArgs, PUBLIC_URL, toDiskSession } from "./sync-content.mjs";
import { exportPreview } from "./content-preview.mjs";
import { DEFAULT_KV_ID } from "../server/cloud-config.mjs";
import { sessionResponse } from "../server/session-response.mjs";

const root = await mkdtemp(join(tmpdir(), "content-test-"));
const contentDir = join(root, "content"), backupRoot = join(root, "backup");
const id = "lesson-a", preview = "https://preview.example.test", namespace = "0123456789abcdef0123456789abcdef";
const secret = "MOCK_ONLY_SECRET", logs = [], calls = [], kv = new Map();
const raw = { sessionId: id, title: "测试", updatedAt: "2026-11-05T01:00:00.000Z", lesson: { nodes: [{ id: "n", label: "N", step: 1 }], edges: [], steps: [{ id: 1, title: "一步", narration: "原文" }] } };
const source = { ...sessionResponse(raw), steps: [{ title: "旧的派生数据" }], layouts: { stale: true } };
let exportResponse = source, failBackup = false, staleRev = false, wrongBody = false, transient = 0;
let badIndex = "", putFailure = "", indexTransient = 0, verifyIndexReads = 0;
const mockFetch = async (input, options) => {
  const url = new URL(input);
  calls.push([url.href, options.method]);
  if (url.hostname === "api.cloudflare.com") {
    assert.equal(options.headers.Authorization, `Bearer ${secret}`);
    assert.ok(url.pathname.includes(`/namespaces/${namespace}/`), "never use production namespace");
    const key = decodeURIComponent(url.pathname.split("/").at(-1));
    if (options.method === "GET") {
      if (failBackup) return new Response(secret, { status: 403 });
      if (key === "index" && indexTransient > 0 && calls.some(([url, method]) => method === "PUT" && url.endsWith("/current"))) {
        indexTransient--; verifyIndexReads++;
        return Response.json([]);
      }
      return kv.has(key) ? new Response(kv.get(key)) : new Response(null, { status: 404 });
    }
    assert.equal(options.method, "PUT");
    const dirs = (await readdir(backupRoot)).filter(dir => dir.startsWith("content-"));
    const backupFile = join(backupRoot, dirs.at(-1), "kv-backup.json");
    const backup = JSON.parse(await readFile(backupFile, "utf8"));
    assert.equal(backup.entries.length, 3, "all keys backed up before first write");
    assert.equal((await stat(backupFile)).mode & 0o777, 0o600);
    if (key === putFailure) return new Response(secret, { status: 503 });
    kv.set(key, options.body);
    if (key === "index" && badIndex) {
      const entries = JSON.parse(options.body), entry = entries.find(s => s.sessionId === id);
      if (badIndex === "missing") kv.set(key, JSON.stringify(entries.filter(s => s.sessionId !== id)));
      else if (badIndex === "absent") kv.delete(key);
      else if (badIndex === "duplicate") kv.set(key, JSON.stringify([...entries, entry]));
      else kv.set(key, JSON.stringify(entries.map(s => s.sessionId === id ? { ...s, [badIndex]: "wrong" } : s)));
    }
    return Response.json({ success: true });
  }
  assert.ok([preview, PUBLIC_URL].includes(url.origin));
  assert.equal(options.method, "GET");
  const pubHeaders = options.headers || {};
  assert.equal(pubHeaders.Authorization, undefined, "public fetch gets no token");
  assert.ok(!Object.keys(pubHeaders).some(k => /authorization|api[_-]?key|token|secret/i.test(k)), "public fetch leaks creds");
  const body = kv.has(`session:${id}`) ? JSON.parse(kv.get(`session:${id}`)) : exportResponse;
  if (url.pathname === "/api/rev") {
    const stored = url.searchParams.has("session") ? JSON.parse(kv.get("index") || "[]").find(s => s.sessionId === id) : JSON.parse(kv.get("current") || "null");
    const rev = stored || body;
    if (transient > 0) { transient--; return Response.json({ ok: true, ...rev, updatedAt: "old" }); }
    const stale = staleRev === "fixed" ? url.searchParams.has("session") : staleRev;
    return Response.json({ ok: true, sessionId: rev.sessionId, updatedAt: stale ? "old" : rev.updatedAt });
  }
  assert.equal(url.pathname, "/api/session/current");
  return Response.json(wrongBody ? { ...body, title: "wrong" } : body);
};
const syncPauses = [];
const opts = { contentDir, backupRoot, fetchImpl: mockFetch, env: { CLOUDFLARE_KV_TOKEN: secret }, log: s => logs.push(s), attempts: 2, delayMs: 0, pause: async ms => { syncPauses.push(ms); } };
const push = ["--push", "--session", id, "--url", preview, "--namespace", namespace];
try {
  await mkdir(contentDir);
  await writeFile(join(contentDir, `${id}.json`), JSON.stringify(source));
  assert.equal(parseArgs([]).mode, "dry-run");
  for (const args of [["--push"], ["--push", "--url", preview], [...push, "--production"], ["--dry-run", "--export"], ["--url", "https://user:password@example.test"], ["--session", "../bad"], ["--wat"], ["--push", "--url", PUBLIC_URL, "--namespace", namespace], ["--push", "--url", preview, "--namespace", DEFAULT_KV_ID, "--production"], ["--push", "--url", PUBLIC_URL, "--namespace", DEFAULT_KV_ID]]) assert.throws(() => parseArgs(args));
  assert.equal(parseArgs(["--push", "--url", PUBLIC_URL, "--namespace", DEFAULT_KV_ID, "--production"]).mode, "push");
  assert.deepEqual(toDiskSession(source).lesson, source.lesson);
  assert.equal(toDiskSession(source).steps, undefined);
  assert.equal(toDiskSession(source).layouts, undefined);
  assert.throws(() => toDiskSession({ ...source, test: true }));
  assert.throws(() => toDiskSession(source, "wrong"));
  assert.throws(() => toDiskSession({ ...source, updatedAt: "invalid" }));

  const dry = await main(["--session", id], opts);
  assert.deepEqual(dry.changedFields, []);
  assert.equal(dry.currentMatches, true);
  assert.equal(dry.fixedRevMatches, true);
  assert.ok(calls.every(([url, method]) => !url.includes("api.cloudflare.com") && method === "GET"));
  assert.deepEqual(await readdir(root), ["content"], "dry-run creates no backups or output");
  exportResponse = { ...source, title: "线上导入" };
  const originalBytes = Buffer.from(JSON.stringify(source, null, 3) + "\r\n");
  await writeFile(join(contentDir, `${id}.json`), originalBytes);
  const imported = await main(["--export", "--url", preview], opts);
  assert.deepEqual(await readFile(imported.backupFile), originalBytes, "import backup preserves original bytes");
  assert.equal((await stat(imported.backupFile)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(join(contentDir, `${id}.json`), "utf8")), exportResponse);
  const importedBytes = await readFile(imported.file);
  exportResponse = { ...source, lesson: null };
  await assert.rejects(main(["--export", "--url", preview], opts), /课程响应无效/);
  assert.deepEqual(await readFile(imported.file), importedBytes, "invalid import cannot overwrite local content");
  exportResponse = source;
  const blockedImportRoot = join(root, "blocked-import-backup");
  await writeFile(blockedImportRoot, "blocked");
  await assert.rejects(main(["--export", "--url", preview], { ...opts, backupRoot: blockedImportRoot }));
  assert.deepEqual(await readFile(imported.file), importedBytes, "failed local backup cannot overwrite content");
  await writeFile(join(contentDir, `${id}.json`), JSON.stringify(source));
  exportResponse = source;
  const previewBody = await exportPreview(["--session", id], { contentDir, outDir: join(root, "dist") });
  assert.deepEqual(previewBody.steps, source.lesson.steps, "preview regenerates duplicate fields");
  assert.ok(!previewBody.layouts.stale);
  assert.deepEqual(JSON.parse(await readFile(join(root, "dist/current.json"), "utf8")), previewBody);
  assert.deepEqual(JSON.parse(await readFile(join(root, "dist/index.json"), "utf8")), [{ sessionId: id, title: source.title, updatedAt: source.updatedAt }]);

  calls.length = 0;
  await assert.rejects(main(push, { ...opts, env: {} }), /未配置/);
  assert.equal(calls.length, 0);
  failBackup = true;
  await assert.rejects(main(push, opts), /备份读取失败/);
  assert.ok(calls.every(([, method]) => method === "GET"));
  failBackup = false;
  const blockedRoot = join(root, "not-a-directory");
  await writeFile(blockedRoot, "blocked");
  await assert.rejects(main(push, { ...opts, backupRoot: blockedRoot }));
  assert.ok(calls.every(([, method]) => method === "GET"), "failed backup persistence prevents writes");
  // Preserve whitespace and unrelated index entries in a byte-for-byte backup.
  const oldBody = JSON.stringify({ ...source, updatedAt: "2026-11-04T00:00:00.000Z" }, null, 3);
  kv.set(`session:${id}`, oldBody);
  const oldIndex = '[ {"sessionId":"other","title":"其他","updatedAt":"2026-11-04T00:00:00Z"} ]';
  kv.set("index", oldIndex);
  const oldCurrent = '{ "sessionId": "other", "updatedAt": "2026-11-04T00:00:00Z" }';
  kv.set("current", oldCurrent);
  calls.length = 0; transient = 1;
  const result = await main(push, opts);
  const backup = JSON.parse(await readFile(join(result.backupDir, "kv-backup.json"), "utf8"));
  assert.deepEqual(backup.entries.map(s => s.raw), [oldBody, oldIndex, oldCurrent]);
  assert.deepEqual(calls.filter(([, method]) => method === "PUT").map(([url]) => decodeURIComponent(new URL(url).pathname.split("/").at(-1))), [`session:${id}`, "index", "current"]);
  assert.deepEqual(JSON.parse(kv.get(`session:${id}`)), previewBody);
  assert.equal(JSON.parse(kv.get("current")).updatedAt, raw.updatedAt);
  assert.equal(JSON.parse(kv.get("index")).find(s => s.sessionId === id).updatedAt, raw.updatedAt);
  assert.equal(JSON.parse(kv.get("index")).length, 2);
  assert.ok(calls.some(([url]) => url.endsWith(`/api/rev?session=${id}`)));
  assert.ok(calls.some(([url]) => url.endsWith("/api/rev")));

  calls.length = 0;
  await writeFile(join(contentDir, `${id}.json`), JSON.stringify({ ...source, title: "正文已改但版本未改" }));
  await assert.rejects(main(push, opts), /updatedAt 未递增/);
  assert.ok(calls.every(([, method]) => method === "GET"));
  await writeFile(join(contentDir, `${id}.json`), JSON.stringify(source));
  staleRev = true;
  await assert.rejects(main(push, opts), /读回不一致/);
  staleRev = "fixed";
  await assert.rejects(main(push, opts), /读回不一致/);
  staleRev = false; wrongBody = true;
  await assert.rejects(main(push, opts), /读回不一致/);
  wrongBody = false; kv.clear();
  const empty = await main(push, opts);
  const absent = JSON.parse(await readFile(join(empty.backupDir, "kv-backup.json"), "utf8"));
  assert.ok(absent.entries.every(entry => entry.exists === false), "missing target keys are recorded for restore");
  for (badIndex of ["missing", "absent", "title", "updatedAt", "duplicate"]) {
    calls.length = 0;
    syncPauses.length = 0;
    await assert.rejects(main(push, opts), /index.*读回不一致/);
    if (["missing", "absent", "title", "updatedAt"].includes(badIndex)) {
      assert.deepEqual(syncPauses, Array(7).fill(1000), "错误index仍完整重试8次，测试只跳过实等");
    }
    if (badIndex === "missing" || badIndex === "absent") {
      const fallback = await mockFetch(`${preview}/api/rev?session=${id}`, { method: "GET" });
      assert.equal((await fallback.json()).updatedAt, source.updatedAt, "public rev still succeeds by falling back to body");
    }
    kv.set("index", JSON.stringify([{ sessionId: id, title: source.title, updatedAt: source.updatedAt }]));
  }
  badIndex = ""; calls.length = 0; indexTransient = 1;
  await main(push, opts);
  assert.equal(verifyIndexReads, 1, "target index propagation retries can recover");
  for (putFailure of ["index", "current"]) {
    const before = new Set(await readdir(backupRoot));
    calls.length = 0;
    await assert.rejects(main(push, opts), /KV 同步失败/);
    const created = (await readdir(backupRoot)).filter(dir => !before.has(dir));
    assert.equal(created.length, 1);
    const saved = JSON.parse(await readFile(join(backupRoot, created[0], "kv-backup.json"), "utf8"));
    assert.equal(saved.entries.length, 3, "partial writes retain the complete backup");
    assert.deepEqual(calls.filter(([, method]) => method === "PUT").map(([url]) => decodeURIComponent(new URL(url).pathname.split("/").at(-1))), putFailure === "index" ? [`session:${id}`, "index"] : [`session:${id}`, "index", "current"]);
    assert.equal(JSON.parse(kv.get(`session:${id}`)).updatedAt, source.updatedAt, "body write may have succeeded before later failure");
  }
  assert.ok(!logs.join("\n").includes(secret));
} finally { await rm(root, { recursive: true, force: true }); }
console.log("PASS sync-content: read-only defaults / import backup / API conversion / preview / target guards / backup before writes / revision guard / default+fixed readback / direct index validation / propagation retry / partial PUT failures retain backup / redaction (mock only)");
