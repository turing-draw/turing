// 连线质量回归门：按图内容哈希配对，保留既有相对与绝对阈值。
// 默认覆盖 content/sessions；本机课程可显式传参。
// UPDATE=1 node scripts/test-edge-metrics.mjs 仅在审查确认后更新基线；更新不算比较通过。
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { computeGroupLayout } from '../src/lib/groupLayoutCore.ts';
import { diagramLesson, lessonDiagrams, validateLesson } from '../src/lib/lesson.mjs';
import { listInputs, measure } from './edge-metrics.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultBaseFile = path.join(here, 'edge-metrics-baseline.json');
const KEYS = ['edges', 'bendsTotal', 'bendsMax', 'edges4plus', 'crossings', 'nodeHits', 'groupHits', 'overlapLen', 'areaM', 'ms'];
const ABS_BENDS_MAX = 10;
export class EdgeMetricsInputError extends Error {}

export async function checkEdgeMetrics({ args = [], baseFile = defaultBaseFile, update = false } = {}) {
  let base = { rows: {} }, files;
  try {
    files = await listInputs(args);
    if (!update) {
      base = JSON.parse(await readFile(baseFile, 'utf8'));
      if (!base.rows || typeof base.rows !== 'object' || Array.isArray(base.rows) || !Object.keys(base.rows).length)
        throw new Error('基线 rows 为空或无效');
      for (const [hash, row] of Object.entries(base.rows)) {
        if (!row || !KEYS.every(k => typeof row[k] === 'number' && Number.isFinite(row[k]) && row[k] >= 0))
          throw new Error(`基线行无效：${hash}`);
      }
    }
  } catch (error) { throw new EdgeMetricsInputError(`输入/基线不可用：${error.message}`); }
  const fails = [], rows = {}, coverage = [];
  let checked = 0, unmatched = 0;
  for (const file of files) {
    let lesson;
    try {
      const input = JSON.parse(await readFile(file, 'utf8'));
      lesson = validateLesson(input.lesson ?? input);
    } catch (error) { throw new EdgeMetricsInputError(`课程无效 ${file}：${error.message}`); }
    for (const { id } of lessonDiagrams(lesson)) {
      const sub = diagramLesson(lesson, id);
      if (sub.layout === 'sequence' || !sub.nodes.length) continue;
      const hash = createHash('sha256').update(JSON.stringify(sub)).digest('hex').slice(0, 16);
      const t = performance.now();
      const m = measure(sub, await computeGroupLayout(sub));
      m.ms = Math.round(performance.now() - t);
      if (!m.edges) continue;
      if (!KEYS.every(k => Number.isFinite(m[k]) && m[k] >= 0))
        throw new EdgeMetricsInputError(`指标无效 ${file}:${id}`);
      rows[hash] = Object.fromEntries(KEYS.map(k => [k, m[k]]));
      const tag = `${path.basename(file)}:${id}#${hash.slice(0, 6)}`;
      const b = base.rows[hash];
      coverage.push({ file, diagram: id, hash, compared: !!b });
      if (m.nodeHits || m.groupHits) fails.push(`${tag} 穿无关节点 ${m.nodeHits}、穿无关组 ${m.groupHits}`);
      if (m.bendsMax > ABS_BENDS_MAX) fails.push(`${tag} 单边最多拐 ${m.bendsMax} > ${ABS_BENDS_MAX}`);
      if (!b) { unmatched++; continue; }
      checked++;
      const worse = (k, slack) => { if (m[k] > b[k] + slack) fails.push(`${tag} ${k} ${m[k]} 比基线 ${b[k]} 差`); };
      worse('bendsTotal', 0); worse('edges4plus', 0); worse('bendsMax', 0); worse('crossings', 0);
      worse('overlapLen', Math.max(50, b.overlapLen * 0.05)); worse('areaM', b.areaM * 0.02);
      // 耗时受机器负载影响，只拦明显变慢（>2 倍且多出 1.5s）
      if (m.ms > b.ms * 2 && m.ms > b.ms + 1500) fails.push(`${tag} 布局 ${m.ms}ms 比基线 ${b.ms}ms 慢一倍以上`);
    }
  }
  if (!coverage.length) throw new EdgeMetricsInputError('没有可测量连线的非 sequence 图');
  if (!update && !checked) throw new EdgeMetricsInputError(`零有效基线比较（${unmatched} 张图无匹配哈希），请审查课程与基线`);
  if (update && !fails.length) {
    await writeFile(baseFile, JSON.stringify({ note: '连线指标基线：按图内容哈希索引，只含聚合数字。UPDATE=1 node scripts/test-edge-metrics.mjs 重新生成', rows }, null, 1) + '\n');
  }
  return { checked, unmatched, coverage, rows, fails, updated: update && !fails.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await checkEdgeMetrics({ args: process.argv.slice(2), update: process.env.UPDATE === '1' });
    for (const row of result.coverage) console.log(`${row.compared ? '比较基线' : '仅查绝对阈值'} ${path.basename(row.file)}:${row.diagram}#${row.hash}`);
    console.log(`连线指标：对比基线 ${result.checked} 张，无基线 ${result.unmatched} 张`);
    if (result.fails.length) { console.error(`FAIL 连线指标回归：\n${result.fails.join('\n')}`); process.exitCode = 1; }
    else if (result.updated) console.log(`UPDATED 已写基线 ${Object.keys(result.rows).length} 张图；未执行基线比较`);
    else console.log('PASS 连线指标');
  } catch (error) {
    console.error(`${error instanceof EdgeMetricsInputError ? 'ERROR 连线指标输入' : 'ERROR 连线指标执行'}：${error.message}`);
    process.exitCode = 2;
  }
}
