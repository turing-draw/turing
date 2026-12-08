import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { toDiskSession } from "./sync-content.mjs";
import { sessionResponse } from "../server/session-response.mjs";

const dir = new URL("../content/sessions/", import.meta.url);
const files = (await readdir(dir)).filter(file => file.endsWith(".json"));
assert.ok(files.length > 0, "仓库必须有课程正文");
for (const file of files) {
  const response = JSON.parse(await readFile(new URL(file, dir), "utf8"));
  const before = JSON.stringify(response);
  const disk = toDiskSession(response, basename(file, ".json"));
  const checked = sessionResponse(disk);
  assert.equal(checked.lessonError, null, file);
  assert.deepEqual(checked.linkErrors, [], file);
  assert.ok(checked.lesson.nodes.length && checked.lesson.steps.length, "正文节点和步骤不能为空");
  assert.deepEqual(disk.lesson, response.lesson, "转换保留正文");
  assert.equal(JSON.stringify(response), before, "校验不修改仓库正文");
}
console.log(`PASS content: ${files.length} session(s), structure / IDs / links / revision / source preservation`);
