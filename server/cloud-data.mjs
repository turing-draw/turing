import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionResponseWithLayouts } from "./session-response.mjs";
import { legacySessionIdOK } from "../shared/constants.ts";

export const defaultRunDir = fileURLToPath(new URL("../../run/", import.meta.url));
export const validSessionId = legacySessionIdOK;
export function checkSessionId(id) {
  if (!validSessionId(id)) throw new Error("session id 必须为 1–64 位字母、数字、下划线或连字符");
  return id;
}
export async function readCloudSession(id, runDir = process.env.RUN_DIR || defaultRunDir, { layoutTimeoutMs } = {}) {
  checkSessionId(id);
  const session = JSON.parse(await readFile(resolve(runDir, "sessions", `${id}.json`), "utf8"));
  if (session.sessionId !== id) throw new Error("会话文件与 sessionId 不一致");
  return sessionResponseWithLayouts(session, { timeoutMs: layoutTimeoutMs });
}
// 测试会话（创建时带 test:true，见 verify-cloud-live）不进云端：自动同步、导出都跳过。
export async function isTestSession(id, runDir = process.env.RUN_DIR || defaultRunDir) {
  try { return JSON.parse(await readFile(resolve(runDir, "sessions", `${checkSessionId(id)}.json`), "utf8")).test === true; }
  catch { return false; }
}
export async function readCurrentId(runDir = process.env.RUN_DIR || defaultRunDir) {
  return checkSessionId(JSON.parse(await readFile(resolve(runDir, "current-session.json"), "utf8")).sessionId);
}
export async function listSessionIds(runDir = process.env.RUN_DIR || defaultRunDir) {
  return (await readdir(resolve(runDir, "sessions"))).filter(n => n.endsWith(".json") && validSessionId(n.slice(0, -5))).map(n => n.slice(0, -5)).sort();
}
export const indexEntry = ({ sessionId, title, updatedAt }) => ({ sessionId, title, updatedAt });
