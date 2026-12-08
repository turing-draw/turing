import { Worker } from "node:worker_threads";
import { layoutKey } from "../src/lib/groupLayoutCore.ts";
import { diagramLesson, lessonDiagrams, validateLesson } from "../src/lib/lesson.mjs";

const layouts = new Map(), pending = new Map(), jobs = new Map(), timers = new Map();
const MAX_LAYOUTS = 24;
let worker, nextId = 0;

function save(key, layout) {
  layouts.delete(key); layouts.set(key, layout);
  while (layouts.size > MAX_LAYOUTS) layouts.delete(layouts.keys().next().value);
}

function getWorker() {
  if (worker) return worker;
  // Layout calculation needs no credentials or other environment variables.
  const instance = new Worker(new URL("./layout-worker.mjs", import.meta.url), { env: {} });
  worker = instance;
  instance.unref();
  const fail = () => {
    if (worker !== instance) return;
    worker = undefined;
    void instance.terminate().catch(() => {});
    for (const job of jobs.values()) job.reject(new Error("布局后台线程失败"));
    jobs.clear();
  };
  instance.on("error", fail);
  instance.on("exit", fail);
  instance.on("messageerror", fail);
  instance.on("message", ({ id, layout, error }) => {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    if (!jobs.size) instance.unref();
    if (error || !layout) job.reject(new Error(error || "布局后台线程未返回结果"));
    else job.resolve(layout);
  });
  return instance;
}

function compute(lesson) {
  const instance = getWorker(), id = ++nextId;
  return new Promise((resolve, reject) => {
    jobs.set(id, { resolve, reject });
    instance.ref();
    try { instance.postMessage({ id, lesson }); }
    catch (error) { jobs.delete(id); if (!jobs.size) instance.unref(); reject(error); }
  });
}

/** Test hook: run before computing. Production code must not set this. */
let beforeComputeForTest = async () => {};
export function setBeforeLayoutComputeForTest(fn) {
  beforeComputeForTest = fn || (async () => {});
}

/** Calculate each missing diagram off the HTTP event loop and reuse unchanged geometry. */
export async function precomputeLayouts(lesson) {
  await beforeComputeForTest();
  if (!lesson || lesson.layout === "sequence") return undefined;
  const pairs = await Promise.all(lessonDiagrams(lesson).map(async ({ id }) => {
    const key = layoutKey(lesson, id);
    let value = layouts.get(key);
    if (value) save(key, value);
    else {
      let job = pending.get(key);
      if (!job) {
        // Narration is not part of layout and can be large; don't clone it to the worker.
        const sub = { ...diagramLesson(lesson, id), steps: [] };
        delete sub.glossary;
        job = compute(sub).then(result => { save(key, result); return result; }).finally(() => pending.delete(key));
        pending.set(key, job);
      }
      value = await job;
    }
    return [key, value];
  }));
  return Object.fromEntries(pairs);
}

/** Debounce writes independently of cloud configuration and never delay a push. */
export function scheduleSessionLayouts(session, delay = 2000) {
  if (!session?.sessionId || !session.lesson) return;
  clearTimeout(timers.get(session.sessionId));
  const timer = setTimeout(() => {
    timers.delete(session.sessionId);
    try { void precomputeLayouts(validateLesson(session.lesson)).catch(() => {}); }
    catch { /* Invalid courses keep their existing error response. */ }
  }, delay);
  timer.unref?.();
  timers.set(session.sessionId, timer);
}
