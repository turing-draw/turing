import { legacySessionIdOK } from "../shared/constants.ts";
// 云端仅提供只读数据和静态资源，无 Node 后端、AI 调用或密钥。
const security = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY" };
const idOK = legacySessionIdOK;
const jwksCache = new Map();
const json = (data, status = 200, extra = {}) => new Response(status === 204 ? null : JSON.stringify(data), {
  status, headers: { ...security, "cache-control": "no-store", "content-type": "application/json; charset=utf-8", ...extra },
});
const error = (status, message) => json({ ok: false, error: message }, status);
const bytes = s => {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error("JWT 编码错误");
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
};
const decode = s => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes(s)));

async function accessAllowed(request, env) {
  try {
    const token = request.headers.get("Cf-Access-Jwt-Assertion");
    if (!token || token.length > 16384 || !env.ACCESS_AUD || !/^[A-Za-z0-9.-]+$/.test(env.ACCESS_TEAM_DOMAIN || "")) return false;
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const header = decode(parts[0]), claims = decode(parts[1]);
    const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`, now = Date.now();
    if (header.alg !== "RS256" || typeof header.kid !== "string") return false;
    if (claims.iss !== issuer || typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp <= now / 1000) return false;
    if (!(claims.aud === env.ACCESS_AUD || (Array.isArray(claims.aud) && claims.aud.includes(env.ACCESS_AUD)))) return false;
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > now / 1000)) return false;
    let cached = jwksCache.get(issuer);
    if (!cached || cached.expires <= now) {
      const res = await fetch(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) return false;
      const data = await res.json();
      if (!Array.isArray(data.keys)) return false;
      cached = { keys: data.keys, expires: now + 600000 };
      jwksCache.set(issuer, cached);
    }
    const jwk = cached.keys.find(k => k.kid === header.kid && k.kty === "RSA" && (!k.alg || k.alg === "RS256") && (!k.use || k.use === "sig"));
    if (!jwk) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  } catch { return false; }
}

async function assetJSON(request, env, path) {
  // 只通过绑定内部读取；拒绝 SPA 的 HTML 回退。
  const res = await env.ASSETS.fetch(new Request(new URL(path, request.url), { method: "GET" }));
  if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
  try { return await res.json(); } catch { return null; }
}
async function sessionById(request, env, id) {
  return await env.SESSIONS?.get(`session:${id}`, "json") ?? await assetJSON(request, env, `/_data/sessions/${id}.json`);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { return error(400, "路径无效"); }
    // REQUIRE_ACCESS=1 时整站（页面、API、静态资源）均验 Access JWT；缺配置也 fail-closed。
    if (env.REQUIRE_ACCESS === "1" && !await accessAllowed(request, env)) return error(401, "未授权");
    if (path === "/_data" || path.startsWith("/_data/")) return error(404, "不存在");
    if (path === "/api" || path.startsWith("/api/")) {
      if (request.method !== "GET") return json({ ok: false, error: "只读接口" }, 405, { Allow: "GET" });
      try {
        if (path === "/api/health") return json({ ok: true, mode: "cloud" });
        if (path === "/api/events") return json(null, 204);
        if (path === "/api/rev") {
          const pinned = url.searchParams.get("session");
          if (pinned !== null && !idOK(pinned)) return error(400, "session id 无效");
          const body = url.searchParams.get("source") === "body";
          let revision;
          if (body && pinned !== null) revision = await sessionById(request, env, pinned);
          else if (pinned !== null) {
            const index = await env.SESSIONS?.get("index", "json");
            revision = Array.isArray(index) ? index.find(s => s?.sessionId === pinned && s.updatedAt != null) : null;
            revision ??= await sessionById(request, env, pinned);
          } else {
            const current = await env.SESSIONS?.get("current", "json");
            if (body && current != null) {
              if (!idOK(current.sessionId)) return error(400, "session id 无效");
              revision = await sessionById(request, env, current.sessionId);
            } else revision = current ?? await assetJSON(request, env, "/_data/current.json");
          }
          if (!revision) return error(404, "会话不存在");
          const sessionId = pinned ?? revision.sessionId;
          if (!idOK(sessionId)) return error(400, "session id 无效");
          return json({ ok: true, sessionId, updatedAt: revision.updatedAt ?? null, ...(body ? { source: "body" } : {}) });
        }
        if (path === "/api/sessions") {
          const index = await env.SESSIONS?.get("index", "json") ?? await assetJSON(request, env, "/_data/index.json");
          return json(index ?? []);
        }
        if (path === "/api/session/current") {
          const pinned = url.searchParams.get("session");
          if (pinned !== null && !idOK(pinned)) return error(400, "session id 无效");
          let session;
          if (pinned !== null) session = await sessionById(request, env, pinned);
          else {
            const current = await env.SESSIONS?.get("current", "json");
            if (current != null) {
              if (!idOK(current.sessionId)) return error(400, "session id 无效");
              session = await sessionById(request, env, current.sessionId);
            } else session = await assetJSON(request, env, "/_data/current.json");
          }
          return session ? json(session) : error(404, "会话不存在");
        }
        return error(404, "接口不存在");
      } catch { return error(503, "数据暂不可用"); }
    }
    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(security)) headers.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },
};
