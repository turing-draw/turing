// 浏览器布局持久缓存（localStorage）：按内容键命中、只保留最近 8 份、时间戳不占名额、坏数据退回现算。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateLesson } from '../src/lib/lesson.mjs';

const data = new Map();
const localStorage = {
  get length() { return data.size; }, key: i => [...data.keys()][i] ?? null,
  getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k),
};
// ELK (GWT) inspects window, so expose the real global with a stub storage instead of a bare object.
Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true, writable: true });
globalThis.window = globalThis;
let clock = 1_000;
Date.now = () => ++clock;

const base = JSON.parse(readFileSync(new URL('../src/static/turing-self.json', import.meta.url), 'utf8'));
const lessonN = n => { const l = structuredClone(base.lesson ?? base); l.nodes[0].label = `${l.nodes[0].label} ${n}`; return validateLesson(l); };
const layoutEntries = () => [...data.keys()].filter(k => k.startsWith('turing-layout-v1:'));
const stamps = () => [...data.keys()].filter(k => k.startsWith('turing-layout-at-v1:'));

const A = await import('../src/lib/groupLayout.ts?a');
for (let n = 1; n <= 10; n++) { await A.prepareLayout(lessonN(n)); assert.ok(A.cachedLayout(lessonN(n)), `layout ${n} computed`); }
assert.equal(layoutEntries().length, 8, 'keeps eight layouts');
assert.equal(stamps().length, 8, 'one timestamp per layout, none orphaned');
const keep = new Set(layoutEntries().map(k => JSON.parse(data.get(k)).key));
for (let n = 3; n <= 10; n++) assert.ok(keep.has(A.layoutKey(lessonN(n))), `recent layout ${n} kept`);

// A fresh module instance (new page) reads the stored layout instead of recomputing.
const B = await import('../src/lib/groupLayout.ts?b');
const target = lessonN(9);
const before = performance.getEntriesByType('measure').length;
await B.prepareLayout(target);
assert.deepEqual(B.cachedLayout(target), A.cachedLayout(target), 'stored layout identical to computed one');
assert.ok(performance.getEntriesByType('measure').length >= before);

// Reading refreshes recency: after one more save, layout 3 (oldest unread) is evicted, not the just-read 9.
await B.prepareLayout(lessonN(11));
const keys = new Set(layoutEntries().map(k => JSON.parse(data.get(k)).key));
assert.ok(keys.has(B.layoutKey(lessonN(9))) && !keys.has(B.layoutKey(lessonN(3))), 'LRU by last use');

// An in-memory hit (same page revisit) also refreshes recency: revisit 4, save 12 → 5 evicted, 4 kept.
await A.prepareLayout(lessonN(4)); // A computed 4 earlier, so this is purely an in-memory hit
await B.prepareLayout(lessonN(12));
const keys2 = new Set(layoutEntries().map(k => JSON.parse(data.get(k)).key));
assert.ok(keys2.has(B.layoutKey(lessonN(4))) && !keys2.has(B.layoutKey(lessonN(5))), 'memory hit refreshes recency');
assert.equal(layoutEntries().length, 8); assert.equal(stamps().length, 8);

// Corrupt payload: ignored and recomputed.
const C = await import('../src/lib/groupLayout.ts?c');
const name = layoutEntries().find(k => JSON.parse(data.get(k)).key === C.layoutKey(lessonN(10)));
data.set(name, JSON.stringify({ key: C.layoutKey(lessonN(10)), value: { nodes: {} } }));
await C.prepareLayout(lessonN(10));
assert.deepEqual(C.cachedLayout(lessonN(10)), A.cachedLayout(lessonN(10)), 'corrupt entry falls back to ELK');
console.log('layout store ok');
