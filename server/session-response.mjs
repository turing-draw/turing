import { validateLesson, nodeLinkErrors, termLinkErrors } from "../src/lib/lesson.mjs";
import { precomputeLayouts } from "./layout-precompute.mjs";

// 本地接口、云端导出和 KV 同步共用；不修改磁盘对象或讲解原文。
export function sessionResponse(session) {
  let lesson = session.lesson, lessonError = null, linkErrors = [];
  try { if (lesson) lesson = validateLesson(lesson); }
  catch (err) { lessonError = err instanceof Error ? err.message : String(err); }
  try { if (lesson) linkErrors = [...nodeLinkErrors(lesson), ...termLinkErrors(lesson)]; } catch { /* 未知链接不挡画面 */ }
  return {
    ok: true, lessonError, linkErrors, sessionId: session.sessionId, title: session.title,
    lesson, steps: lesson?.steps || [], snapshot: session.snapshot || null, updatedAt: session.updatedAt,
  };
}

// HTTP and cloud export can wait for an already scheduled background job without
// blocking push or the Node event loop. An unavailable layout is optional.
export async function sessionResponseWithLayouts(session, { timeoutMs } = {}) {
  const response = sessionResponse(session);
  if (response.lessonError || !response.lesson) return response;
  try {
    const work = precomputeLayouts(response.lesson);
    let layouts;
    if (timeoutMs == null) layouts = await work;
    else {
      let timer;
      try {
        layouts = await Promise.race([
          work,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("layout-timeout")), timeoutMs);
          }),
        ]);
      } finally { clearTimeout(timer); }
    }
    if (layouts) response.layouts = layouts;
  } catch { /* The client falls back to its layout worker; sync still writes current. */ }
  return response;
}
