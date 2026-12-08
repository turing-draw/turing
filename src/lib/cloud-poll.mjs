export const sessionRevision = data => typeof data?.sessionId === "string" && data.sessionId
  && (typeof data.updatedAt === "string" || data.updatedAt == null) ? `${data.sessionId}|${data.updatedAt ?? ""}` : null;

// 首次完整加载；此后只查修订号，串行执行并在切回页面时补一次检查。
export function startCloudPolling(applySession, { doc = document, fetchImpl = fetch, interval = 4000, session = null,
  live = { rev: "", checks: 0, applied: 0, lastApplyMs: 0 }, setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval, now = () => performance.now() } = {}) {
  let timer, stopped = false, pending = false, again = false, pointer = null;
  const url = session === null ? "/api/rev" : `/api/rev?session=${encodeURIComponent(session)}`;
  const bodyUrl = `${url}${session === null ? "?" : "&"}source=body`;
  const apply = async (trigger = null) => {
    const started = now();
    live.applied++;
    try {
      const revision = sessionRevision(await applySession());
      if (!stopped && revision !== null) { live.rev = revision; pointer = trigger; }
    } finally { if (!stopped) live.lastApplyMs = Math.max(0, Math.round(now() - started)); }
  };
  const finish = () => {
    pending = false;
    if (again && !stopped && !doc.hidden) { again = false; void check(); }
  };
  const readRevision = async (target, body = false) => {
    const res = await fetchImpl(target, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.ok || (body && data.source !== "body") || (session !== null && data.sessionId !== session)) return null;
    return sessionRevision(data);
  };
  const check = async (resume = false) => {
    if (stopped || doc.hidden) return;
    if (pending) { if (resume) again = true; return; }
    pending = true;
    try {
      live.checks++;
      const revision = await readRevision(url);
      if (!stopped && !doc.hidden && revision !== null) {
        if (revision === live.rev) pointer = revision;
        else if (revision !== pointer) await apply(revision);
        else {
          // 同一漂移指针不重复下载课程；正文传播后由正文版本触发读取。
          const body = await readRevision(bodyUrl, true);
          if (!stopped && !doc.hidden && body !== null && body !== live.rev) await apply(revision);
        }
      }
    } catch { /* 网络错误留给下次检查 */ }
    finally { finish(); }
  };
  const visibility = () => {
    clearIntervalImpl(timer);
    if (doc.hidden || stopped) { again = false; return; }
    void check(true);
    timer = setIntervalImpl(() => void check(), interval);
  };
  doc.addEventListener("visibilitychange", visibility);
  pending = true;
  void (async () => { try { await apply(); } catch { /* 首次失败后照常重试 */ } finally { finish(); } })();
  if (!doc.hidden) timer = setIntervalImpl(() => void check(), interval);
  return () => { stopped = true; again = false; clearIntervalImpl(timer); doc.removeEventListener("visibilitychange", visibility); };
}
