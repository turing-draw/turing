// 连线质量指标（只读）：node scripts/edge-metrics.mjs [会话.json|会话目录 ...]
// 默认读 content/sessions（仓库课程）；本机会话需显式传入目录。每张图算：
//   拐点数、路径长/两端直线距离、边交叉、穿无关节点/无关组、共线重叠长度（平行挤线）、画布面积、布局耗时
// 选项：JSON=1 输出 JSON；TOP=10 列最绕的边；OUT=文件 写结果
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { computeGroupLayout, layoutKey } from '../src/lib/groupLayoutCore.ts';
import { diagramLesson, lessonDiagrams, validateLesson } from '../src/lib/lesson.mjs';
import { segHitsRect } from '../src/lib/routeFix.ts';
import { canvasLesson } from '../src/lib/noteRole.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export async function listInputs(args) {
  const list = args.length ? args : [path.resolve(here, '../content/sessions')];
  const files = [];
  for (const p of list) {
    const s = await stat(p);
    if (s.isDirectory()) {
      const entries = (await readdir(p)).filter(f => f.endsWith('.json')).sort();
      if (!entries.length) throw new Error(`输入目录没有 JSON 课程：${p}`);
      for (const f of entries) files.push(path.join(p, f));
    } else if (s.isFile()) files.push(p);
    else throw new Error(`输入不是文件或目录：${p}`);
  }
  if (!files.length) throw new Error('没有课程输入');
  return [...new Set(files.map(file => path.resolve(file)))];
}

const len = pts => pts.reduce((s, q, k) => k ? s + Math.hypot(q.x - pts[k - 1].x, q.y - pts[k - 1].y) : 0, 0);
function properCross(a, b, c, d) {
  const cr = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const o1 = cr(a, b, c), o2 = cr(a, b, d), o3 = cr(c, d, a), o4 = cr(c, d, b);
  return o1 * o2 < -1e-6 && o3 * o4 < -1e-6;
}
// 两条轴对齐线段的共线重叠长度（相距 ≤ tol 视为同一条线）
function overlap(a, b, c, d, tol = 3) {
  const h1 = Math.abs(a.y - b.y) < 0.5, h2 = Math.abs(c.y - d.y) < 0.5, v1 = Math.abs(a.x - b.x) < 0.5, v2 = Math.abs(c.x - d.x) < 0.5;
  if (h1 && h2 && Math.abs(a.y - c.y) <= tol) return Math.max(0, Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)));
  if (v1 && v2 && Math.abs(a.x - c.x) <= tol) return Math.max(0, Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)));
  return 0;
}

export function measure(sub, layout) {
  const parent = new Map();
  for (const g of sub.groups || []) for (const c of g.children) if (!parent.has(c)) parent.set(c, g.id);
  const anc = id => { const r = []; for (let p = parent.get(id); p && !r.includes(p); p = parent.get(p)) r.push(p); return r; };
  const R = b => ({ x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height });
  const per = [];
  const segs = [];
  let nodeHits = 0, groupHits = 0;
  for (const e of sub.edges) {
    const L = layout.edges[e.id]; if (!L || e.from === e.to) continue;
    const pts = L.points;
    const a = pts[0], z = pts[pts.length - 1];
    const straight = Math.max(1, Math.hypot(z.x - a.x, z.y - a.y));
    const fb = layout.nodes[e.from], tb = layout.nodes[e.to];
    const cdist = fb && tb ? Math.hypot(fb.x + fb.width / 2 - tb.x - tb.width / 2, fb.y + fb.height / 2 - tb.y - tb.height / 2) : straight;
    const plen = len(pts);
    let nh = 0, gh = 0;
    for (const [id, b] of Object.entries(layout.nodes)) if (id !== e.from && id !== e.to && pts.some((p, k) => k && segHitsRect(pts[k - 1], p, R(b), 1))) nh++;
    const allowed = new Set([...anc(e.from), ...anc(e.to)]);
    for (const [id, b] of Object.entries(layout.groups)) if (!allowed.has(id) && pts.some((p, k) => k && segHitsRect(pts[k - 1], p, R(b), 2))) gh++;
    nodeHits += nh; groupHits += gh;
    const item = { id: e.id, from: e.from, to: e.to, bends: Math.max(0, pts.length - 2), len: Math.round(plen), ratio: +(plen / straight).toFixed(2), cdist: Math.round(cdist), nodeHits: nh, groupHits: gh };
    per.push(item);
    for (let k = 1; k < pts.length; k++) segs.push({ a: pts[k - 1], b: pts[k], e });
  }
  let crossings = 0, overlapLen = 0;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const s = segs[i], t = segs[j];
    if (s.e.id === t.e.id) continue;
    if (properCross(s.a, s.b, t.a, t.b)) crossings++;
    // 同源或同汇的边在端点附近共线是正常合流，不计
    if (s.e.from === t.e.from || s.e.to === t.e.to) continue;
    overlapLen += overlap(s.a, s.b, t.a, t.b);
  }
  const boxes = [...Object.values(layout.nodes), ...Object.values(layout.groups)];
  const xs = [...boxes.flatMap(b => [b.x, b.x + b.width]), ...per.length ? Object.values(layout.edges).flatMap(e => e.points.map(p => p.x)) : []];
  const ys = [...boxes.flatMap(b => [b.y, b.y + b.height]), ...per.length ? Object.values(layout.edges).flatMap(e => e.points.map(p => p.y)) : []];
  const W = Math.round(Math.max(...xs) - Math.min(...xs)), H = Math.round(Math.max(...ys) - Math.min(...ys));
  const bends = per.map(p => p.bends).sort((a, b) => a - b);
  const ratios = per.map(p => p.ratio).sort((a, b) => a - b);
  const q = (arr, f) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * f))] : 0;
  const score = p => p.bends + 2 * Math.max(0, p.ratio - 1) + 3 * (p.nodeHits + p.groupHits);
  return {
    edges: per.length, bendsTotal: bends.reduce((a, b) => a + b, 0), bendsMean: +(bends.reduce((a, b) => a + b, 0) / Math.max(1, per.length)).toFixed(2),
    bendsP90: q(bends, 0.9), bendsMax: bends.at(-1) ?? 0, edges4plus: bends.filter(b => b >= 4).length,
    ratioMean: +(ratios.reduce((a, b) => a + b, 0) / Math.max(1, per.length)).toFixed(2), ratioP90: q(ratios, 0.9), ratioMax: ratios.at(-1) ?? 0,
    crossings, nodeHits, groupHits, overlapLen: Math.round(overlapLen), width: W, height: H, areaM: +(W * H / 1e6).toFixed(2),
    worst: [...per].sort((a, b) => score(b) - score(a)).slice(0, +(process.env.TOP || 10)),
  };
}

export async function measureFile(file) {
  const input = JSON.parse(await readFile(file, 'utf8'));
  const lesson = validateLesson(input.lesson ?? input);
  const name = path.basename(file, '.json');
  const out = [];
  for (const { id } of lessonDiagrams(lesson)) {
    const sub = canvasLesson(diagramLesson(lesson, id));
    if (sub.layout === 'sequence' || !sub.nodes.length) continue;
    const t = performance.now();
    const layout = await computeGroupLayout(sub);
    const ms = Math.round(performance.now() - t);
    const key = layoutKey(lesson, id).split(':').slice(2, 4).join(':');
    out.push({ file: name, diagram: id, key, ms, ...measure(sub, layout) });
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rows = [];
  for (const f of await listInputs(process.argv.slice(2))) rows.push(...await measureFile(f));
  if (!rows.some(row => row.edges > 0)) throw new Error('没有可测量连线的非 sequence 图');
  if (process.env.OUT) await writeFile(process.env.OUT, JSON.stringify(rows, null, 1));
  if (process.env.JSON === '1') console.log(JSON.stringify(rows, null, 1));
  else {
    const cols = ['edges', 'bendsTotal', 'bendsMean', 'bendsMax', 'edges4plus', 'ratioMean', 'ratioP90', 'ratioMax', 'crossings', 'nodeHits', 'groupHits', 'overlapLen', 'width', 'height', 'areaM', 'ms'];
    console.log(['file:diagram', ...cols].join('\t'));
    for (const r of rows) console.log([`${r.file.slice(-8)}:${r.diagram}`, ...cols.map(c => r[c])].join('\t'));
    const all = rows.flatMap(r => r.worst.map(w => ({ ...w, at: `${r.file.slice(-8)}:${r.diagram}` })));
    const score = p => p.bends + 2 * Math.max(0, p.ratio - 1) + 3 * (p.nodeHits + p.groupHits);
    console.log('\n最绕的边：');
    for (const w of all.sort((a, b) => score(b) - score(a)).slice(0, +(process.env.TOP || 10))) console.log(`${w.at}\t${w.id}\t${w.from}→${w.to}\t拐${w.bends}\t长${w.len}\t比${w.ratio}\t穿节点${w.nodeHits}\t穿组${w.groupHits}`);
  }
}
