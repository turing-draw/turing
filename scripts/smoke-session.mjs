#!/usr/bin/env node
// 冒烟：new → push×2 → current → SSE
import http from "node:http";

const B = process.env.BACKEND || "http://127.0.0.1:8787";

async function j(method, path, body) {
  const res = await fetch(`${B}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(`${method} ${path}: ${data.error || res.status}`);
  return data;
}

function waitSse(timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${B}/api/events`);
    const req = http.get({ hostname: url.hostname, port: url.port, path: url.pathname, headers: { Accept: "text/event-stream" } }, (res) => {
      let buf = "";
      const timer = setTimeout(() => { req.destroy(); reject(new Error("SSE 超时")); }, timeoutMs);
      res.on("data", (chunk) => {
        buf += chunk.toString();
        if (buf.includes("event: lesson-updated")) {
          clearTimeout(timer);
          req.destroy();
          resolve(buf);
        }
      });
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

const sseP = waitSse(15000);
await new Promise((r) => setTimeout(r, 300)); // 让 SSE 先连上

const neu = await j("POST", "/api/session/new", { title: "smoke synthetic" });
console.log("new", neu.sessionId);

const p1 = await j("POST", "/api/session/push", {
  narration: {
    title: "1 Entrypoints",
    text: "请求从 OpenAI 兼容 HTTP / 离线入口进来，是整条链路的起点。原文不得改写 CHECK_A。"
  },
  ops: [
    { op: "add", node: { id: "entry", label: "Entrypoints", shape: "rectangle", color: "blue", step: 1 } }
  ],
  focus: ["entry"],
  source: "学习"
});
console.log("push1", p1.stepId, p1.lesson.steps[0].narration.includes("CHECK_A"));

const p2 = await j("POST", "/api/session/push", {
  narration: {
    title: "2 输入处理",
    text: "Tokenizer / 输入处理器把请求变成引擎能调度的内部表示。CHECK_B。"
  },
  ops: [
    { op: "add", node: { id: "input", label: "输入处理", shape: "rectangle", color: "violet", step: 2 } },
    { op: "add", edge: { id: "e_entry_input", from: "entry", to: "input", label: "请求", step: 2 } }
  ],
  focus: ["input", "e_entry_input"],
  source: "学习"
});
console.log("push2", p2.stepId, p2.lesson.nodes.length, p2.lesson.edges.length);

const cur = await j("GET", "/api/session/current");
console.log("current", cur.sessionId, cur.steps.length, cur.steps.map((s) => s.title).join(" > "));
if (cur.steps[0].narration !== p1.lesson.steps[0].narration) throw new Error("narration 被改写了！");
if (!cur.steps[1].narration.includes("CHECK_B")) throw new Error("step2 narration 丢失");

const sse = await sseP;
console.log("sse ok", sse.includes("lesson-updated"));
console.log("SMOKE_OK");
