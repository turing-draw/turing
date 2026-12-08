import assert from "node:assert/strict";
import worker from "../worker/index.mjs";

const values = new Map(), assets = new Map(), reads = [], kvReads = [];
const session = { ok: true, lessonError: null, linkErrors: [], sessionId: "test-1", title: "课程", lesson: { nodes: [], edges: [], steps: [] }, steps: [], snapshot: null, updatedAt: "2026-11-03T00:00:00Z" };
const env = {
  SESSIONS: { async get(key, type) { assert.equal(type, "json"); kvReads.push(key); return values.get(key) ?? null; } },
  ASSETS: { async fetch(req) { const p = new URL(req.url).pathname; reads.push(p); return assets.has(p) ? Response.json(assets.get(p)) : new Response("<html>SPA</html>", { headers: { "content-type": "text/html" } }); } },
};
const get = (path, opts, e = env) => worker.fetch(new Request("https://turing.example" + path, opts), e);
let res = await get("/api/health");
assert.deepEqual(await res.json(), { ok: true, mode: "cloud" });
values.set("current", { sessionId: session.sessionId, updatedAt: session.updatedAt }); values.set("session:test-1", session); values.set("index", [session]);
const revision = { ok: true, sessionId: session.sessionId, updatedAt: session.updatedAt };
kvReads.length = 0;
res = await get("/api/rev"); assert.deepEqual(await res.json(), revision);
assert.deepEqual(kvReads, ["current"], "跟随 current 时只读取小键");
kvReads.length = 0;
res = await get("/api/rev?session=test-1"); assert.deepEqual(await res.json(), revision);
assert.deepEqual(kvReads, ["index"], "固定会话命中 index 时不读取课程");
assert.equal(res.headers.get("cache-control"), "no-store");
// 漂移时从正文读版本，响应不能带课程或布局。
values.set("current", { sessionId: session.sessionId, updatedAt: "future" });
values.set("index", [{ sessionId: session.sessionId, updatedAt: "future" }]);
for (const path of ["/api/rev?source=body", "/api/rev?session=test-1&source=body"]) {
  kvReads.length = 0;
  res = await get(path);
  assert.deepEqual(await res.json(), { ...revision, source: "body" });
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(kvReads, path.includes("session=") ? ["session:test-1"] : ["current", "session:test-1"]);
}
values.set("current", session); values.set("index", [session]);
values.delete("index"); kvReads.length = 0;
assert.deepEqual(await (await get("/api/rev?session=test-1")).json(), revision);
assert.deepEqual(kvReads, ["index", "session:test-1"], "index 缺失时回退 KV 会话");
values.set("index", [session]);
assert.deepEqual(await (await get("/api/session/current")).json(), session);
assert.deepEqual(await (await get("/api/session/current?session=test-1")).json(), session);
assert.deepEqual(await (await get("/api/sessions")).json(), [session]);
assert.equal(reads.length, 0, "KV 命中不读静态资源");
assets.set("/_data/sessions/test-1.json", session); values.delete("session:test-1");
assert.deepEqual(await (await get("/api/session/current")).json(), session, "KV 指针可回退静态会话");
values.clear(); assets.set("/_data/current.json", session); assets.set("/_data/index.json", [session]);
assert.deepEqual(await (await get("/api/rev")).json(), revision, "无 current 时回退静态指针");
assert.deepEqual(await (await get("/api/rev?session=test-1")).json(), revision, "无 index/会话时回退静态会话");
for (const path of ["/api/rev?source=body", "/api/rev?session=test-1&source=body"])
  assert.deepEqual(await (await get(path)).json(), { ...revision, source: "body" }, "正文探测支持静态回退");
assert.deepEqual(await (await get("/api/session/current")).json(), session);
assert.deepEqual(await (await get("/api/session/current?session=test-1")).json(), session);
assert.deepEqual(await (await get("/api/sessions")).json(), [session]);
for (const id of ["", "../secret", "x".repeat(65), "图灵", "a%2Fb"]) {
  assert.equal((await get("/api/session/current?session=" + encodeURIComponent(id))).status, 400);
  kvReads.length = 0; res = await get("/api/rev?session=" + encodeURIComponent(id));
  assert.equal(res.status, 400); assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(kvReads, [], "坏 id 不读 KV");
}
assert.equal((await get("/api/session/current?session=missing")).status, 404, "SPA HTML 不应冒充 JSON");
assert.equal((await get("/api/rev?session=missing")).status, 404);
assert.equal((await get("/api/rev?session=missing&source=body")).status, 404);
assert.equal((await get("/api/rev?session=..&source=body")).status, 400);
const unavailable = { ...env, SESSIONS: { async get() { throw new Error("KV unavailable"); } } };
assert.equal((await get("/api/rev?source=body", {}, unavailable)).status, 503);
res = await get("/api/rev", {}, unavailable); assert.equal(res.status, 503); assert.equal(res.headers.get("cache-control"), "no-store");
for (const path of ["/api/health", "/api/session/new", "/api/unknown"]) assert.equal((await get(path, { method: "POST" })).status, 405);
assert.equal((await get("/api/unknown")).status, 404);
for (const path of ["/_data/current.json", "/_data/sessions/test-1.json", "/_data", "/_data%2Fcurrent.json"]) assert.equal((await get(path)).status, 404);
res = await get("/api/events"); assert.equal(res.status, 204); assert.equal(await res.text(), "");
for (const path of ["/api/health", "/api/events", "/api/rev", "/api/session/current", "/api/sessions", "/api/unknown"]) {
  res = await get(path);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
}
const guarded = { ...env, REQUIRE_ACCESS: "1", ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com", ACCESS_AUD: "test-aud" };
assert.equal((await get("/api/health", {}, guarded)).status, 401);
assert.equal((await get("/api/health", { headers: { "Cf-Access-Jwt-Assertion": "forged.jwt.token" } }, guarded)).status, 401);
assert.equal((await get("/", {}, guarded)).status, 401);
assert.equal((await get("/index.html", {}, guarded)).status, 401);
assert.equal((await get("/assets/app.js", {}, guarded)).status, 401);
assert.equal((await get("/_data/current.json", {}, guarded)).status, 401);
assert.equal((await get("/api/events", {}, guarded)).headers.get("cache-control"), "no-store");

// 真 RSA 密钥签发的 JWT + 假 JWKS：验证成功路径及各类伪造，无外网请求。
const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...await crypto.subtle.exportKey("jwk", keys.publicKey), kid: "k1", alg: "RS256", use: "sig" };
const encode = x => Buffer.from(JSON.stringify(x)).toString("base64url");
const claims = { aud: ["test-aud"], iss: "https://test.cloudflareaccess.com", exp: Date.now() / 1000 + 3600 };
async function jwt(patch = {}, head = {}) {
  const data = encode({ alg: "RS256", kid: "k1", ...head }) + "." + encode({ ...claims, ...patch });
  return data + "." + Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(data))).toString("base64url");
}
const originalFetch = globalThis.fetch, originalNow = Date.now; let jwksReads = 0;
globalThis.fetch = async url => { assert.equal(url, claims.iss + "/cdn-cgi/access/certs"); jwksReads++; return Response.json({ keys: [jwk] }); };
const auth = token => get("/api/health", { headers: { "Cf-Access-Jwt-Assertion": token } }, guarded);
try {
  const valid = await jwt();
  assert.equal((await auth(valid)).status, 200);
  assert.equal((await auth(await jwt({ aud: "test-aud" }))).status, 200);
  for (const patch of [{ exp: 0 }, { exp: "99999999999" }, { aud: "wrong" }, { iss: "https://evil.example" }, { nbf: Date.now() / 1000 + 600 }]) assert.equal((await auth(await jwt(patch))).status, 401);
  assert.equal((await auth(await jwt({}, { alg: "none" }))).status, 401);
  assert.equal((await auth(await jwt({}, { kid: "unknown" }))).status, 401);
  const parts = valid.split("."); parts[1] = encode({ ...claims, sub: "forged" });
  assert.equal((await auth(parts.join("."))).status, 401);
  assert.equal(jwksReads, 1, "10 分钟内复用 JWKS");
  Date.now = () => originalNow() + 600001;
  assert.equal((await auth(valid)).status, 200); assert.equal(jwksReads, 2);
} finally { globalThis.fetch = originalFetch; Date.now = originalNow; }
console.log("PASS worker: rev small KV keys / session and static fallback / bad id / no-store / Access RS256 / routes / JWKS cache");
