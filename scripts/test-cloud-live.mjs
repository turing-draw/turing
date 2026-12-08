import assert from "node:assert/strict";
import { startCloudPolling } from "../src/lib/cloud-poll.mjs";
import { livePosition } from "../src/lib/live-session.mjs";

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
class Clock {
  time = 0; next = 0; timers = new Map();
  set = (fn, interval) => { const id = ++this.next; this.timers.set(id, { fn, interval, at: this.time + interval }); return id; };
  clear = id => this.timers.delete(id);
  async advance(ms) {
    const end = this.time + ms;
    while (true) {
      const next = [...this.timers.values()].sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      this.time = next.at; next.at += next.interval; next.fn(); await flush();
    }
    this.time = end; await flush();
  }
}
class FakeDocument extends EventTarget {
  hidden = false;
  visible(value) { this.hidden = !value; this.dispatchEvent(new Event("visibilitychange")); }
}
const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
const clock = new Clock(), doc = new FakeDocument(), calls = [];
const live = { rev: "", checks: 0, applied: 0, lastApplyMs: 0 };
let rev = "1", full = "1", active = 0, maximum = 0, gate = null, failRev = false, failFull = false;
const data = version => ({ ok: true, sessionId: "lesson-1", updatedAt: version });
async function fetchImpl(url, options = {}) {
  const isRev = url.startsWith("/api/rev"), isBody = url.includes("source=body");
  assert.equal(url, isRev ? `/api/rev?session=lesson-1${isBody ? "&source=body" : ""}` : "/api/session/current?session=lesson-1");
  if (isRev) assert.equal(options.cache, "no-store");
  calls.push(url); active++; maximum = Math.max(maximum, active);
  try {
    if (gate?.kind === (isRev ? "rev" : "full")) { const held = gate; gate = null; await held.promise; }
    if (isRev && failRev) { failRev = false; throw new Error("offline"); }
    if (!isRev && failFull) { failFull = false; throw new Error("offline"); }
    return { ok: true, json: async () => ({ ...data(isRev && !isBody ? rev : full), ...(isBody ? { source: "body" } : {}) }) };
  } finally { active--; }
}
const apply = async () => (await fetchImpl("/api/session/current?session=lesson-1")).json();
const stop = startCloudPolling(apply, { doc, fetchImpl, session: "lesson-1", live,
  setIntervalImpl: clock.set, clearIntervalImpl: clock.clear, now: () => clock.time });
await flush();
assert.deepEqual(live, { rev: "lesson-1|1", checks: 0, applied: 1, lastApplyMs: 0 });
await clock.advance(3999); assert.equal(calls.length, 1, "首屏只拉完整课程");
await clock.advance(1); assert.equal(live.checks, 1); assert.equal(live.applied, 1, "未变化不拉完整课程");
rev = full = "2"; await clock.advance(4000);
assert.equal(live.applied, 2, "变化只拉一次"); assert.equal(live.rev, "lesson-1|2");
await clock.advance(4000); assert.equal(live.applied, 2);
doc.visible(false); rev = full = "3"; const beforeHidden = calls.length;
await clock.advance(20000); assert.equal(calls.length, beforeHidden, "隐藏时暂停");
doc.visible(true); await flush();
assert.equal(calls.length, beforeHidden + 2, "恢复立即检查并按需拉取"); assert.equal(live.rev, "lesson-1|3");

// 慢请求期间不叠加；切回时只补一次检查。
const slowRev = deferred(); gate = { kind: "rev", ...slowRev };
await clock.advance(4000); const duringRev = calls.length;
await clock.advance(12000); assert.equal(calls.length, duringRev);
doc.visible(false); doc.visible(true); assert.equal(calls.length, duringRev);
slowRev.release(); await flush(); assert.equal(calls.length, duringRev + 1);
assert.equal(maximum, 1, "修订检查和全量请求串行");

// 隐藏期间完成的修订检查不触发全量，恢复后立即重查。
rev = full = "4"; const hiddenRev = deferred(); gate = { kind: "rev", ...hiddenRev };
await clock.advance(4000); const appliedBeforeHidden = live.applied;
doc.visible(false); hiddenRev.release(); await flush(); assert.equal(live.applied, appliedBeforeHidden);
doc.visible(true); await flush(); assert.equal(live.rev, "lesson-1|4");

rev = full = "5"; const slowFull = deferred(); gate = { kind: "full", ...slowFull };
await clock.advance(4000); const duringFull = calls.length;
await clock.advance(12000); doc.visible(false); doc.visible(true); assert.equal(calls.length, duringFull);
slowFull.release(); await flush(); assert.equal(calls.length, duringFull + 1);
assert.equal(live.rev, "lesson-1|5"); assert.equal(live.lastApplyMs, 12000); assert.equal(maximum, 1);

// 指针与会话版本不一致时，同一个指针只触发一次完整读取。
rev = "6"; await clock.advance(4000); assert.equal(live.rev, "lesson-1|5");
const staleApplied = live.applied; await clock.advance(12000);
assert.equal(live.applied, staleApplied, "同一指针与正文不变时不重复拉取");
full = "6"; await clock.advance(4000);
assert.equal(live.rev, "lesson-1|6", "正文晚到后收敛");
assert.equal(live.applied, staleApplied + 1);
rev = "7"; full = "7"; await clock.advance(4000);
assert.equal(live.applied, staleApplied + 2); assert.equal(live.rev, "lesson-1|7");
failRev = true; const beforeFailure = live.applied; await clock.advance(4000); await clock.advance(4000);
assert.equal(live.applied, beforeFailure, "断网静默，下一轮继续检查");
rev = full = "8"; failFull = true; await clock.advance(4000);
assert.equal(live.rev, "lesson-1|7", "完整读取失败不能确认新版本");
await clock.advance(4000); assert.equal(live.rev, "lesson-1|8", "完整读取失败后重试");
stop(); const stoppedAt = calls.length; await clock.advance(12000); doc.visible(false); doc.visible(true);
assert.equal(calls.length, stoppedAt, "清理后不再请求");

// 隐藏首屏仍完整加载；首次失败后通过修订检查恢复。
const clock2 = new Clock(), doc2 = new FakeDocument(); doc2.hidden = true;
const live2 = { rev: "", checks: 0, applied: 0, lastApplyMs: 0 }; let attempts = 0, checks = 0;
const stop2 = startCloudPolling(async () => { if (++attempts === 1) throw new Error("offline"); return data("7"); }, {
  doc: doc2, live: live2, setIntervalImpl: clock2.set, clearIntervalImpl: clock2.clear, now: () => clock2.time,
  fetchImpl: async url => { assert.equal(url, "/api/rev"); checks++; return { ok: true, json: async () => data("7") }; },
});
await flush(); await clock2.advance(8000); assert.equal(attempts, 1); assert.equal(checks, 0);
doc2.visible(true); await flush(); assert.equal(checks, 1); assert.equal(attempts, 2); assert.equal(live2.rev, "lesson-1|7"); stop2();

// 首次加载的会话与指针不一致时，也只补拉一次。
const clock3 = new Clock(), doc3 = new FakeDocument(); let initialReads = 0, pointerVersion = "pointer-a";
const stop3 = startCloudPolling(async () => { initialReads++; return data("body"); }, {
  doc: doc3, setIntervalImpl: clock3.set, clearIntervalImpl: clock3.clear,
  fetchImpl: async url => ({ ok: true, json: async () => url.includes("source=body")
    ? { ...data("body"), source: "body" } : data(pointerVersion) }),
});
await flush(); await clock3.advance(20000);
assert.equal(initialReads, 2, "首屏后同一漂移指针只补拉一次");
pointerVersion = "pointer-b"; await clock3.advance(4000);
assert.equal(initialReads, 3, "新指针触发一次完整读取");
await clock3.advance(12000); assert.equal(initialReads, 3); stop3();

// 本地 SSE 和云端替换共享同一个位置计算。
const previous = { diagrams: [{ id: "a" }, { id: "b" }, { id: "c" }], nodes: [], edges: [], steps: [
  { id: 1 }, { id: 2, points: [{ id: "p1" }, { id: "p2" }, { id: "p3" }] }, { id: 3, points: [{ id: "q1" }, { id: "q2" }] },
] };
const unchanged = { ...previous, title: "新标题", diagrams: [previous.diagrams[2], previous.diagrams[0], previous.diagrams[1]] };
assert.deepEqual(livePosition(previous, unchanged, { step: 2, point: "p2", diagram: "b" }), { step: 2, point: "p2", diagram: "b" });
const shortened = { ...previous, diagrams: previous.diagrams.slice(0, 2), steps: previous.steps.slice(0, 2) };
assert.deepEqual(livePosition(previous, shortened, { step: 3, point: "q2", diagram: "c" }), { step: 2, point: "p2", diagram: "b" });
assert.deepEqual(livePosition(previous, { nodes: [], edges: [], steps: [] }, { step: 3, point: "q2", diagram: "c" }), { step: 1, point: null, diagram: "main" });
console.log("PASS cloud-live: fake fetch/timers / unchanged and changed / visibility / serial / retry / live counters / position clamp");
