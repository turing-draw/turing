// Run after build:cloud: export repository content into the preview assets.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSessionId, indexEntry } from "../server/cloud-data.mjs";
import { sessionResponseWithLayouts } from "../server/session-response.mjs";
import { DEFAULT_SESSION, toDiskSession } from "./sync-content.mjs";

export async function exportPreview(args, { contentDir = fileURLToPath(new URL("../content/sessions/", import.meta.url)), outDir = fileURLToPath(new URL("../dist/_data/", import.meta.url)) } = {}) {
  if (args.length && (args.length !== 2 || args[0] !== "--session")) throw new Error("用法：content-preview.mjs [--session id]");
  const id = checkSessionId(args[1] || DEFAULT_SESSION);
  const raw = JSON.parse(await readFile(join(contentDir, `${id}.json`), "utf8"));
  const response = await sessionResponseWithLayouts(toDiskSession(raw, id));
  // Complete validation/layout computation before replacing any old asset data.
  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, "sessions"), { recursive: true });
  const write = (path, data) => writeFile(join(outDir, path), JSON.stringify(data, null, 2) + "\n");
  await write(`sessions/${id}.json`, response);
  await write("current.json", response);
  await write("index.json", [indexEntry(response)]);
  return response;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const response = await exportPreview(process.argv.slice(2)); console.log(`[图灵] 已导出仓库预览 ${response.sessionId}`); }
  catch { console.error("[图灵] 仓库预览导出失败，请检查课程结构和输出目录"); process.exitCode = 1; }
}
