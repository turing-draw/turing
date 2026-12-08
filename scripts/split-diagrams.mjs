// 单图课程拆成模块图/链路图；只写新会话，绝不改 current-session 指针。
import { readFile, mkdir, writeFile, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { validateLesson, checkDiagrams, lessonDiagrams, stepKind, elementDiagrams, NODE_LINK_RE } from '../src/lib/lesson.mjs';

export function splitLesson(input) {
  const lesson = validateLesson(input);
  if (lessonDiagrams(lesson).length > 1) throw new Error('输入必须是单图 lesson');
  lesson.diagrams = [{ id: 'module', title: process.env.MODULE_TITLE || '模块图', kind: 'module' }, { id: 'flow', title: process.env.FLOW_TITLE || '链路图', kind: 'detail' }];
  const kindAt = (n) => stepKind(lesson.steps.find(s => s.id === n)) === 'module' ? 'module' : 'flow';
  const elements = new Map([...lesson.nodes, ...(lesson.groups || [])].map(e => [e.id, e]));
  const children = new Set((lesson.groups || []).flatMap(g => g.children));
  const assigned = new Map();
  const assign = (id, diagram) => {
    if (assigned.has(id)) { if (assigned.get(id) !== diagram) throw new Error(`元素 ${id} 同属不同图的顶层组`); return; }
    const el = elements.get(id); assigned.set(id, diagram); el.diagram = diagram;
    for (const c of el.children || []) assign(c, diagram);
  };
  for (const g of lesson.groups || []) if (!children.has(g.id)) assign(g.id, kindAt(g.step));
  for (const n of lesson.nodes) if (!children.has(n.id)) assign(n.id, kindAt(n.step));
  const dropped = [];
  lesson.edges = lesson.edges.filter(e => {
    if (assigned.get(e.from) !== assigned.get(e.to)) { dropped.push(e); return false; }
    e.diagram = assigned.get(e.from); return true;
  });
  const removed = new Set(dropped.map(e => e.id));
  let downgraded = 0;
  const clean = (md) => (md || '').replace(NODE_LINK_RE, (whole, text, ids) => {
    const dead = ids.split(',').some(id => { try { return removed.has(decodeURIComponent(id)); } catch { return removed.has(id); } });
    if (!dead) return whole;
    downgraded++; return text;
  });
  const crossing = [], byId = elementDiagrams(lesson);
  const checkFocus = (at, focus) => {
    const ds = new Set((focus || []).map(id => byId.get(id)).filter(Boolean));
    if (ds.size > 1) crossing.push(`${at}：${focus.map(id => `${id}（${byId.get(id) || '已丢弃'}）`).join('、')}`);
  };
  for (const s of lesson.steps) {
    delete s.diagram; s.narration = clean(s.narration);
    if (s.analysis !== undefined) s.analysis = clean(s.analysis);
    checkFocus(`第 ${s.id} 步「${s.title}」`, s.focus);
    for (const p of s.points || []) {
      delete p.diagram; p.text = clean(p.text);
      if (p.more !== undefined) p.more = clean(p.more);
      checkFocus(`第 ${s.id} 步 / 子点 ${p.id}「${p.title}」`, p.focus);
    }
  }
  // 原单图图例继续在全部图显示。
  for (const it of lesson.legend || []) delete it.diagram;
  checkDiagrams(lesson);
  const safe = (v) => String(v || '（无）').replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
  const report = [
    '# 单图拆分报告', '', `课程：${lesson.title}`, '',
    '| 图 | 节点 | 组 | 边 |', '|---|---:|---:|---:|',
    ...lesson.diagrams.map(d => `| ${d.title}（${d.id}） | ${lesson.nodes.filter(n => n.diagram === d.id).length} | ${(lesson.groups || []).filter(g => g.diagram === d.id).length} | ${lesson.edges.filter(e => e.diagram === d.id).length} |`),
    '', `## 丢弃的跨图边（${dropped.length} 条）`, '',
    ...(dropped.length ? ['| id | from → to | label |', '|---|---|---|', ...dropped.map(e => `| ${safe(e.id)} | ${safe(e.from)} → ${safe(e.to)} | ${safe(e.label)} |`)] : ['无。']),
    '', `降级为纯文本的 node: 链接：${downgraded} 处。`, '',
    `## focus 跨图的步骤 / 子点（${crossing.length} 处）`, '',
    ...(crossing.length ? crossing.map(s => `- ${s}`) : ['无。']), '',
    '以上跨图边和 focus 需要作者复核：用 node: 链接表达图间对应，必要时重新推送讲解。step/point 未写 diagram，按 focus 和新增元素推断。', '',
  ].join('\n');
  return { lesson: validateLesson(lesson), report, dropped, crossing };
}

async function main() {
  const [inputPath, id] = process.argv.slice(2);
  if (!inputPath || !id || !/^[A-Za-z0-9_-]{1,80}$/.test(id) || process.argv.length !== 4) throw new Error('用法：node scripts/split-diagrams.mjs <in.json> <outSessionId>（id 为 1–80 位字母数字下划线连字符）');
  const data = JSON.parse(await readFile(inputPath, 'utf8'));
  if (!data.lesson) throw new Error('in.json 必须包含 lesson（GET /api/session/current 的返回）');
  const { lesson, report } = splitLesson(data.lesson);
  const dir = resolve(process.env.RUN_DIR || join(homedir(), 'draw-learn/run'), 'sessions');
  const file = join(dir, `${id}.json`), reportFile = join(dir, `${id}.split-report.md`);
  for (const path of [file, reportFile]) {
    try { await access(path); } catch (err) { if (err.code === 'ENOENT') continue; throw err; }
    throw new Error(`不覆盖已有文件：${path}`);
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const now = new Date().toISOString();
  const session = { sessionId: id, title: lesson.title, createdAt: now, updatedAt: now, lesson, snapshot: null };
  await writeFile(file, JSON.stringify(session, null, 1), { mode: 0o600, flag: 'wx' });
  await writeFile(reportFile, report, { mode: 0o600, flag: 'wx' });
  console.log(report);
  console.log(`会话：${file}\n报告：${reportFile}`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(err => { console.error(err.message); process.exitCode = 1; });
