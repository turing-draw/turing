import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSessionId } from "../server/cloud-data.mjs";
import { syncSessions } from "../server/cloud-sync.mjs";
export { syncSessions } from "../server/cloud-sync.mjs";

export async function main(args) {
  const ids = []; let current, workerUrl;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--current" && args[i + 1]) current = checkSessionId(args[++i]);
    else if (args[i] === "--url" && args[i + 1]) workerUrl = args[++i];
    else ids.push(checkSessionId(args[i]));
  }
  if (!ids.length && !current) throw new Error("至少指定一个 sessionId 或 --current");
  if (!ids.length && current) ids.push(current);
  if (!workerUrl) throw new Error("须指定 --url <Worker 入口> 以便读回 /api/rev");
  const result = await syncSessions(ids, { current, requireWrite: true, workerUrl });
  if (result.skipped) throw new Error("KV 同步被跳过");
  return result;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(JSON.stringify({ ok: true, count: result.count, readback: result.readback, currentUpdated: result.currentUpdated, publicRev: result.publicRev }));
  }
  catch { console.error("[图灵] 云同步失败（检查会话、网络、Worker URL、KV；私有预览另需 CF_ACCESS_CLIENT_ID/SECRET）"); process.exitCode = 1; }
}
