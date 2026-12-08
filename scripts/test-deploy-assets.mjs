import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetHash, manifest, upload } from "./deploy-assets.mjs";

const root = await mkdtemp(join(tmpdir(), "turing-assets-"));
try {
  // 固定样例：sha256("aGVsbG8=" + "txt")，独立固定预期值。
  const hash = assetHash(Buffer.from("hello"), "hello.txt");
  assert.equal(hash, "129d0bf9c674d4cc340cf5f8feeb9f36");
  await writeFile(join(root, "hello.txt"), "hello"); await writeFile(join(root, "_headers"), "/*\n  X-Test: true"); await writeFile(join(root, "_redirects"), "/a /b");
  assert.deepEqual(await manifest(root), { "/hello.txt": { hash, size: 5 } });
  const jwt = await upload(root, { buckets: [[hash]] }, {
    env: { CF_ASSETS_JWT: "UPLOAD_SECRET", CLOUDFLARE_ACCOUNT_ID: "account" },
    fetchImpl: async (url, opts) => {
      assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/account/workers/assets/upload?base64=true");
      assert.equal(opts.headers.Authorization, "Bearer UPLOAD_SECRET"); assert.equal(opts.method, "POST");
      assert.deepEqual([...opts.body.keys()], [hash]);
      const file = opts.body.get(hash); assert.equal(file.type, "text/plain"); assert.equal(await file.text(), "aGVsbG8=");
      return Response.json({ success: true, result: { jwt: "COMPLETION_JWT" } });
    },
  });
  assert.equal(jwt, "COMPLETION_JWT");
  assert.equal(await upload(root, [], { env: { CF_ASSETS_JWT: "ALREADY_COMPLETE", CLOUDFLARE_ACCOUNT_ID: "account" } }), "ALREADY_COMPLETE");
  await assert.rejects(upload(root, [["missing"]], { env: { CF_ASSETS_JWT: "x", CLOUDFLARE_ACCOUNT_ID: "a" } }), /hash/);
} finally { await rm(root, { recursive: true, force: true }); }
// CLI 不得把完成凭据打到 stdout；完成文件路径由环境变量指定。
import { readFile as readSource } from "node:fs/promises";
const source = await readSource(new URL("./deploy-assets.mjs", import.meta.url), "utf8");
assert.equal(source.includes("console.log(await upload"), false);
assert.equal(source.includes("CF_ASSETS_COMPLETION_FILE"), true);
console.log("PASS deploy-assets: fixed SHA-256 / manifest / rule exclusions / multipart base64 / completion JWT / no CLI credential stdout");
