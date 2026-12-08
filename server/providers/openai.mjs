// OpenAI / OpenAI 兼容 Chat Completions provider。
// 配置（优先 LLM_*，兼容旧的 OPENAI_*）：LLM_BASE_URL、LLM_API_KEY、LLM_MODEL、LLM_REASONING_EFFORT（可选）、LLM_TIMEOUT_MS（可选）
// 安全：错误信息只包含 HTTP 状态和 error.code，绝不包含 key 或服务端原文（OpenAI 401 原文会带部分 key）。
import { systemPrompt } from "../prompt.mjs";
function cfg() {
  const e = process.env;
  return {
    baseUrl: (e.LLM_BASE_URL || e.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    apiKey: e.LLM_API_KEY || e.OPENAI_API_KEY || "",
    model: e.LLM_MODEL || e.OPENAI_MODEL || "gpt-4.1",
    effort: e.LLM_REASONING_EFFORT || "",
    timeout: Number(e.LLM_TIMEOUT_MS || 12e4)
  };
}
export function describe() {
  const c = cfg();
  return { model: c.model, baseUrl: c.baseUrl, reasoningEffort: c.effort || null };
}
// 把固定的 system prompt 拆成 system 消息，便于服务端前缀缓存
function toMessages(prompt) {
  if (prompt.startsWith(systemPrompt)) {
    return [
      { role: "system", content: systemPrompt },
      { role: "user", content: prompt.slice(systemPrompt.length).trimStart() }
    ];
  }
  return [{ role: "user", content: prompt }];
}
export async function generate(prompt) {
  const c = cfg();
  if (!c.apiKey) throw new Error("openai provider 未配置 LLM_API_KEY（见 ~/draw-learn/.env.local）");
  const body = { model: c.model, messages: toMessages(prompt), response_format: { type: "json_object" } };
  if (c.effort) body.reasoning_effort = c.effort;
  const started = Date.now();
  const response = await fetch(`${c.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${c.apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(c.timeout)
  });
  if (!response.ok) {
    let code = "";
    try { const d = await response.json(); code = String(d?.error?.code || d?.error?.type || "").slice(0, 60); } catch {}
    throw new Error(`LLM 接口请求失败（HTTP ${response.status}${code ? `，${code}` : ""}）`);
  }
  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content) throw new Error("LLM 接口返回内容为空");
  const u = data.usage || {};
  console.log(`[llm] model=${data.model || c.model} ms=${Date.now() - started} in=${u.prompt_tokens ?? "?"} cached=${u.prompt_tokens_details?.cached_tokens ?? 0} out=${u.completion_tokens ?? "?"}`);
  return content;
}
