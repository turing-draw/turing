import { createHash } from "node:crypto";
import { readFile, readdir, writeFile, chmod } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 本次按离线约束未联网查文档；实现题述 Workers static assets direct upload 协议。
// https://developers.cloudflare.com/workers/static-assets/direct-upload/
const rules = new Set(["_headers", "_redirects", "_routes.json", ".assetsignore", ".DS_Store"]);
const mimeTypes = { html: "text/html", js: "text/javascript", mjs: "text/javascript", css: "text/css", json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", txt: "text/plain", map: "application/json", wasm: "application/wasm" };
export const assetHash = (content, filename) => createHash("sha256").update(content.toString("base64") + extname(filename).slice(1)).digest("hex").slice(0, 32);

export async function assetFiles(dir) {
  const files = [];
  async function walk(rel = "") {
    for (const entry of (await readdir(join(dir, rel), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (rules.has(entry.name) || entry.name.startsWith(".env") || entry.name.startsWith("._")) continue;
      const path = join(rel, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const content = await readFile(join(dir, path));
        files.push({ path: "/" + path.split("\\").join("/"), hash: assetHash(content, path), size: content.length, content });
      }
    }
  }
  await walk();
  return files;
}
export async function manifest(dir) {
  return Object.fromEntries((await assetFiles(dir)).map(({ path, hash, size }) => [path, { hash, size }]));
}

export async function upload(dir, input, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!env.CF_ASSETS_JWT || !env.CLOUDFLARE_ACCOUNT_ID) throw new Error("需要 CF_ASSETS_JWT 和 CLOUDFLARE_ACCOUNT_ID");
  const buckets = Array.isArray(input) ? input : input.result?.buckets ?? input.buckets;
  if (!Array.isArray(buckets) || buckets.some(b => !Array.isArray(b) || b.some(h => typeof h !== "string"))) throw new Error("buckets 格式错误");
  const files = new Map((await assetFiles(dir)).map(f => [f.hash, f]));
  // 先验证全部桶，避免中途才发现构建产物与 manifest 不一致。
  for (const bucket of buckets) for (const hash of bucket) if (!files.has(hash)) throw new Error("bucket 包含本地不存在的 hash");
  let completion = buckets.length ? null : env.CF_ASSETS_JWT;
  for (const bucket of buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const file = files.get(hash), type = mimeTypes[extname(file.path).slice(1).toLowerCase()] || "application/octet-stream";
      form.append(hash, new Blob([file.content.toString("base64")], { type }), basename(file.path));
    }
    let res;
    try {
      res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/assets/upload?base64=true`, {
        method: "POST", headers: { Authorization: `Bearer ${env.CF_ASSETS_JWT}` }, body: form, signal: AbortSignal.timeout(120000),
      });
    } catch { throw new Error("资源上传网络失败"); }
    if (!res.ok) throw new Error(`资源上传 HTTP=${res.status}`);
    const data = await res.json();
    if (data.success !== true) throw new Error("资源上传失败");
    completion = data.result?.jwt;
  }
  if (typeof completion !== "string" || !completion) throw new Error("最后一批未返回 completion JWT");
  return completion;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, dir, bucketsFile] = process.argv.slice(2);
  try {
    if (command === "manifest" && dir) console.log(JSON.stringify(await manifest(dir), null, 2));
    else if (command === "upload" && dir && bucketsFile) {
      // 完成 JWT 仅供进程内后续步骤消费：写入 CF_ASSETS_COMPLETION_FILE（权限 600），绝不打印凭据。
      const bucketsRaw = JSON.parse(await readFile(bucketsFile, "utf8"));
      const buckets = Array.isArray(bucketsRaw) ? bucketsRaw : bucketsRaw.result?.buckets ?? bucketsRaw.buckets;
      const completion = await upload(dir, bucketsRaw);
      const out = process.env.CF_ASSETS_COMPLETION_FILE;
      if (!out) throw new Error("需要 CF_ASSETS_COMPLETION_FILE 接收完成凭据（不写 stdout）");
      await writeFile(out, completion, { encoding: "utf8", mode: 0o600 });
      try { await chmod(out, 0o600); } catch { /* ignore */ }
      const files = await assetFiles(dir);
      console.log(JSON.stringify({
        ok: true,
        files: files.length,
        buckets: Array.isArray(buckets) ? buckets.length : 0,
        completionFile: out,
      }));
    }
    else if (command === "bundle") console.log(fileURLToPath(new URL("../worker/index.mjs", import.meta.url)));
    else throw new Error("用法：deploy-assets.mjs manifest <dir> | upload <dir> <buckets.json> | bundle");
  } catch { console.error("[图灵] 静态资源操作失败，请检查参数、环境配置和 upload session"); process.exitCode = 1; }
}
