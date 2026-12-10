// Shared keys and geometry are also used by the Node precomputation worker.
export * from './groupLayoutCore.ts';
import { computeGroupLayout, layoutKey, type GroupLayout } from './groupLayoutCore.ts';
import { diagramLesson, lessonDiagrams } from './lesson.mjs';
import type { Lesson } from './types';
import { canvasLesson } from './noteRole.ts';

const cache = new Map<string, GroupLayout>();
const pending = new Map<string, Promise<void>>();
const MAX_LAYOUTS = 24;

function put(key: string, value: GroupLayout) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_LAYOUTS) cache.delete(cache.keys().next().value!);
}

// A content/version key must match this lesson, and malformed payloads must not
// reach the synchronous scene converter even when a key happens to match.
function validLayout(value: unknown, lesson: Lesson): value is GroupLayout {
  lesson = canvasLesson(lesson);
  if (!value || typeof value !== 'object') return false;
  const v = value as GroupLayout;
  const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  if (!record(v.nodes) || !record(v.groups) || !record(v.edges) || !record(v.wrapped)) return false;
  const keysMatch = (obj: Record<string, unknown>, ids: string[]) =>
    Object.keys(obj).length === ids.length && ids.every(id => Object.hasOwn(obj, id));
  if (!keysMatch(v.nodes, lesson.nodes.map(n => n.id)) || !keysMatch(v.wrapped, lesson.nodes.map(n => n.id)) ||
      !keysMatch(v.groups, (lesson.groups || []).map(g => g.id)) || !keysMatch(v.edges, lesson.edges.map(e => e.id))) return false;
  const numbers = (o: unknown, fields: string[]) => record(o) && fields.every(k => typeof o[k] === 'number' && Number.isFinite(o[k]));
  return Object.values(v.nodes).every(b => numbers(b, ['x', 'y', 'width', 'height'])) &&
    Object.values(v.groups).every(b => numbers(b, ['x', 'y', 'width', 'height', 'depth', 'pad', 'titleH', 'tsize'])) &&
    Object.values(v.edges).every(e => numbers(e, ['x', 'y']) && Array.isArray(e.points) && e.points.length >= 2 && e.points.every(p => numbers(p, ['x', 'y']))) &&
    Object.values(v.wrapped).every(s => typeof s === 'string');
}

/** Install only layouts for the exact version and diagram contents received. */
export function hydrateLayouts(lesson: Lesson, layouts: unknown): number {
  if (lesson.layout === 'sequence' || !layouts || typeof layouts !== 'object' || Array.isArray(layouts)) return 0;
  let installed = 0;
  for (const { id } of lessonDiagrams(lesson)) {
    const key = layoutKey(lesson, id);
    if (!Object.hasOwn(layouts, key)) continue;
    const value = (layouts as Record<string, unknown>)[key];
    if (validLayout(value, diagramLesson(lesson, id))) { put(key, value); installed++; }
  }
  return installed;
}

// 首屏提速（11-12）：浏览器里算过的布局按内容键存进 localStorage，再次打开同一版图解时
// 直接取用，不必再等 ELK Worker。键含布局版本和完整内容，取出后仍过 validLayout；任何异常都退回现算。
const STORE_PREFIX = 'turing-layout-v1:', STAMP_PREFIX = 'turing-layout-at-v1:', STORE_MAX = 8;
// 时间戳单独用另一个前缀，免得被当成布局条目参与计数和淘汰。
const stampName = (name: string) => STAMP_PREFIX + name.slice(STORE_PREFIX.length);
const storeName = (key: string) => STORE_PREFIX + key.split(':', 4).join(':');
function storage(): Storage | null { try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; } }
/** 本地是否已缓存过至少一份结构完整的布局，用于回访页跳过首屏 ELK Worker 预热；损坏条目不跳过预热。 */
export function hasStoredLayout(): boolean {
  const s = storage();
  if (!s) return false;
  try {
    for (let i = 0; i < s.length; i++) {
      const name = s.key(i);
      if (!name?.startsWith(STORE_PREFIX)) continue;
      const raw = s.getItem(name);
      if (!raw) continue;
      const saved = JSON.parse(raw);
      const v = saved?.value;
      if (typeof saved?.key === 'string' && v && typeof v === 'object'
        && v.nodes && typeof v.nodes === 'object' && v.edges && typeof v.edges === 'object'
        && v.groups && typeof v.groups === 'object' && v.wrapped && typeof v.wrapped === 'object') {
        return true;
      }
    }
  } catch { /* optional */ }
  return false;
}
// 读到（内存或本地）就刷新时间戳，淘汰按最近使用；只刷新本来就存着的条目。
function touchStored(key: string) {
  try { const s = storage(), stamp = stampName(storeName(key)); if (s && s.getItem(stamp) !== null) s.setItem(stamp, String(Date.now())); } catch { /* optional */ }
}
function loadStored(key: string, lesson: Lesson): GroupLayout | null {
  try {
    const raw = storage()?.getItem(storeName(key));
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (saved?.key !== key || !validLayout(saved.value, lesson)) return null;
    touchStored(key);
    return saved.value;
  } catch { return null; }
}
function saveStored(key: string, value: GroupLayout) {
  const s = storage(); if (!s) return;
  try {
    const names: { name: string; at: number }[] = [];
    for (let i = 0; i < s.length; i++) {
      const name = s.key(i);
      if (name?.startsWith(STORE_PREFIX) && name !== storeName(key)) names.push({ name, at: Number(s.getItem(stampName(name))) || 0 });
    }
    names.sort((x, y) => y.at - x.at).slice(STORE_MAX - 1).forEach(({ name }) => { s.removeItem(name); s.removeItem(stampName(name)); });
    s.setItem(storeName(key), JSON.stringify({ key, value }));
    s.setItem(stampName(storeName(key)), String(Date.now()));
  } catch { /* quota or disabled storage: the in-memory cache still works */ }
}

// ELK 本体在 elkjs 自带的 Worker 里跑（见 groupLayoutCore），这里直接调用即可。
const layoutInWorker = (lesson: Lesson): Promise<GroupLayout> => computeGroupLayout(lesson);

export async function prepareLayout(lesson: Lesson, diagramId?: string): Promise<void> {
  if (lesson.layout === 'sequence') return;
  if (diagramId === undefined && lessonDiagrams(lesson).length > 1) {
    for (const d of lessonDiagrams(lesson)) await prepareLayout(lesson, d.id);
    return;
  }
  const id = diagramId ?? lessonDiagrams(lesson)[0].id;
  const key = layoutKey(lesson, id);
  const started = performance.now();
  const hit = cache.get(key);
  if (hit) {
    put(key, hit);
    touchStored(key);
    performance.measure?.(`dl:elk:${id}`, { start: started, end: performance.now() });
    return;
  }
  if (pending.has(key)) return pending.get(key);
  const sub = diagramLesson(lesson, id);
  const stored = loadStored(key, sub);
  if (stored) {
    put(key, stored);
    performance.measure?.(`dl:elk:${id}`, { start: started, end: performance.now() });
    return;
  }
  // Start after registering the promise, including when Worker construction
  // throws synchronously (e.g. CSP or an unsupported worker type).
  const work = Promise.resolve().then(async () => {
    try {
      const result = await layoutInWorker(sub);
      if (!validLayout(result, sub)) throw new Error('Layout worker returned incomplete results');
      put(key, result);
      saveStored(key, result);
      performance.measure?.(`dl:elk:${id}`, { start: started, end: performance.now() });
    } catch (err) {
      console.warn('[Turing] ELK layout failed. Falling back to dagre', err);
    } finally { pending.delete(key); }
  });
  pending.set(key, work);
  return work;
}

export function cachedLayout(lesson: Lesson, diagramId?: string): GroupLayout | null {
  if (lesson.layout === 'sequence') return null;
  return cache.get(layoutKey(lesson, diagramId)) ?? null;
}
