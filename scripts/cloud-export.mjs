import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionResponseWithLayouts } from "../server/session-response.mjs";
import { checkSessionId, readCloudSession, readCurrentId, listSessionIds, indexEntry, isTestSession } from "../server/cloud-data.mjs";

export async function exportCloud(args, outDir = fileURLToPath(new URL("../dist/_data/", import.meta.url))) {
  let ids, current, sample = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--sample") sample = true;
    else if (args[i] === "--sessions" && args[i + 1]) ids = args[++i].split(",").map(checkSessionId);
    else if (args[i] === "--current" && args[i + 1]) current = checkSessionId(args[++i]);
    else throw new Error("用法：cloud-export.mjs [--sessions id1,id2] [--current id] [--sample]");
  }
  if (sample && (ids || (current && current !== "turing-self"))) throw new Error("--sample 不能与真实会话混用");
  let sessions;
  if (sample) {
    const raw = JSON.parse(await readFile(new URL("../src/static/turing-self.json", import.meta.url), "utf8"));
    current = "turing-self";
    sessions = [await sessionResponseWithLayouts({ sessionId: current, title: raw.title, lesson: raw.lesson, updatedAt: raw.updatedAt || "2026-11-16T00:00:00.000Z" })];
  } else {
    current ||= await readCurrentId();
    if (!ids) { ids = []; for (const id of await listSessionIds()) if (!(await isTestSession(id))) ids.push(id); }
    // 显式选择时只导出所选会话；current 若不在其中必须明确指定。
    if (!ids.includes(current)) throw new Error("current 不在 --sessions 中，请同时指定 --current");
    sessions = await Promise.all([...new Set(ids)].map(id => readCloudSession(id)));
  }
  // 先完整读取，再清理旧导出，避免遗留未选择的私有会话。
  await rm(outDir, { recursive: true, force: true });
  await mkdir(resolve(outDir, "sessions"), { recursive: true });
  const write = (name, data) => writeFile(resolve(outDir, name), JSON.stringify(data, null, 2) + "\n");
  for (const s of sessions) await write(`sessions/${s.sessionId}.json`, s);
  await write("current.json", sessions.find(s => s.sessionId === current));
  await write("index.json", sessions.map(indexEntry));
  return sessions.length;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(`[图灵] 已导出 ${await exportCloud(process.argv.slice(2))} 个会话`); }
  catch (err) { console.error(`[图灵] 导出失败：${err.message}`); process.exitCode = 1; }
}
