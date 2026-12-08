import { applyOps, validateLesson } from "../src/lib/lesson.mjs";
const endpoint = process.env.SMOKE_URL || "http://127.0.0.1:8787/api/chat";
async function ask(body) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}
const first = await ask({
  message: "用图讲解 DNS 解析过程",
  lesson: null,
  history: []
});
const lesson = validateLesson(first.lesson);
console.log(`首轮 lesson 合法：${lesson.title}，${lesson.nodes.length} 个节点，${lesson.edges.length} 条边，${lesson.steps.length} 步`);
const follow = await ask({
  message: "加上本地缓存命中的分支",
  lesson,
  history: [{
    role: "user",
    content: "用图讲解 DNS 解析过程"
  }, {
    role: "assistant",
    content: first.reply
  }]
});
let updated = applyOps(lesson, follow.ops);
if (follow.steps) updated = validateLesson({
  ...updated,
  steps: follow.steps
});
console.log(`追问 ops 合法：${follow.ops.length} 个操作；合并后 ${updated.nodes.length} 个节点，${updated.edges.length} 条边，${updated.steps.length} 步`);
