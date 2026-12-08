// Validate a first-chapter rewrite against an independent, read-only snapshot.
// The course itself remains outside the repository.
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const POINT_IDS = [
  'point_01_02', 'point_01_03', 'point_01_04', 'point_01_05', 'point_01_06',
  'point_01_07', 'point_01_08', 'point_01_09', 'point_01_10',
];
const NEW_TERMS = ['tp', 'pp', 'dp'];
const ENGLISH_NAMES = new Set([
  'WorkshopOrder', 'Request', 'station_119', 'WorkshopReceipt',
  'R1', 'TP', 'PP', 'DP',
]);

function markdownTargets(value) {
  return [...value.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1]);
}

function visible(value) {
  return value.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
}

function orderedSubset(before, after) {
  let index = 0;
  for (const target of after) if (target === before[index]) index++;
  return index === before.length;
}

function fields(step) {
  return [
    { label: '导语', item: step, keys: ['title', 'narration', 'gist'], body: 'narration' },
    ...step.points.map((item, index) => ({
      label: `1.${index + 1}`, item, keys: ['title', 'text', 'more', 'gist'], body: 'text',
    })),
  ];
}

// An example's quoted user request is a literal question, not an author's
// rhetorical question. One author sentence or heading counts once.
export function countQuestions(step) {
  let count = 0;
  for (const { item, keys } of fields(step)) {
    for (const key of keys) {
      const text = visible(item[key] || '').replace(/「[^」]*[？?][^」]*」/g, '「示例请求」');
      const sentences = text.split(/[。！!\n]+/).filter(Boolean);
      count += sentences.filter(s => /[？?]|为什么|怎么|如何|怎样|哪些|什么/.test(s)).length;
    }
  }
  return count;
}

function scrub(source) {
  const copy = structuredClone(source);
  delete copy.lesson.glossary.tp;
  delete copy.lesson.glossary.pp;
  delete copy.lesson.glossary.dp;
  for (const step of [copy.lesson.steps[0], copy.steps[0]]) {
    delete step.analysis;
    for (const { item, keys } of fields(step)) {
      for (const key of keys) if (Object.hasOwn(item, key)) item[key] = '<文字>';
    }
  }
  return copy;
}

export function auditCopy(source, rewritten) {
  const errors = [];
  const fail = message => errors.push(message);
  if (!source?.lesson?.steps?.[0] || !source?.steps?.[0] ||
      !rewritten?.lesson?.steps?.[0] || !rewritten?.steps?.[0]) {
    return { errors: ['缺少章节或镜像步骤'], missingTerms: [], citations: [] };
  }
  if (!isDeepStrictEqual(source.lesson.steps, source.steps)) fail('原快照中的两份步骤不一致');
  if (!isDeepStrictEqual(rewritten.lesson.steps, rewritten.steps)) fail('改写后的两份步骤不一致');
  const original = source.lesson.steps[0];
  const result = rewritten.lesson.steps[0];
  for (const term of NEW_TERMS) {
    if (Object.hasOwn(source.lesson.glossary || {}, term) &&
        !isDeepStrictEqual(source.lesson.glossary[term], rewritten.lesson.glossary?.[term])) fail(`原有术语 ${term} 发生变化`);
    const entry = rewritten.lesson.glossary?.[term];
    if (entry && (typeof entry.title !== 'string' || !entry.title.trim() || typeof entry.md !== 'string' || !entry.md.trim())) fail(`术语 ${term} 缺少标题或释义`);
  }
  if (Object.hasOwn(result, 'analysis')) {
    if (typeof result.analysis !== 'string' || !result.analysis.trim() || /\n\s*\n/.test(result.analysis) || !/\]\(https?:\/\//.test(result.analysis)) fail('导语分析必须为有出处的非空单段');
    if (typeof result.analysis === 'string' && /[？?]|为什么|怎么|如何|怎样|哪些|什么/.test(visible(result.analysis))) fail('导语分析含问句');
  }
  if (!Array.isArray(original.points) || !Array.isArray(result.points) ||
      !isDeepStrictEqual(original.points.map(p => p.id), POINT_IDS) ||
      !isDeepStrictEqual(result.points.map(p => p.id), POINT_IDS)) {
    fail('第一章子点的数量、身份或顺序不一致');
    return { errors, missingTerms: [], citations: [] };
  }
  if (!isDeepStrictEqual(scrub(source), scrub(rewritten))) fail('文字以外的字段或其他章节发生变化');

  const before = fields(original);
  const after = fields(result);
  const allTerms = new Set();
  const citations = new Set();
  for (let index = 0; index < after.length; index++) {
    const old = before[index];
    const card = after[index];
    for (const key of card.keys) {
      if (typeof old.item[key] !== 'string' || typeof card.item[key] !== 'string') {
        fail(`${card.label} ${key} 必须保留字符串字段`);
        continue;
      }
      const oldTargets = markdownTargets(old.item[key]);
      const targets = markdownTargets(card.item[key]);
      if (!orderedSubset(oldTargets, targets)) fail(`${card.label} ${key} 的原链接目标或顺序变化`);
      const oldInternal = oldTargets.filter(target => /^(?:node|term):/.test(target));
      const newInternal = targets.filter(target => /^(?:node|term):/.test(target) &&
        !(index === 0 && key === 'narration' && target.startsWith('term:') && NEW_TERMS.includes(target.slice(5))));
      if (!isDeepStrictEqual(oldInternal, newInternal)) fail(`${card.label} ${key} 的内部引用变化`);
      for (const target of targets) {
        if (target.startsWith('term:')) allTerms.add(target.slice(5));
        if (/^https?:\/\//.test(target)) citations.add(target);
      }
      const plain = visible(card.item[key]);
      if (key === 'gist' && (/[\u0000-\u001f\u007f\u2028\u2029]/u.test(card.item[key]) || [...card.item[key].trim()].length > 20)) {
        fail(`${card.label} gist 必须为不超过 20 字的单行文字`);
      }
      if (/不是[\s\S]{0,80}而是/.test(plain)) fail(`${card.label} ${key} 使用禁用句式`);
      if (/左边|右边|左侧|右侧|上方|下方|上面|下面|前方|后方/.test(plain)) fail(`${card.label} ${key} 使用图面方位词`);
      if (key !== 'more') {
        for (const name of plain.match(/[A-Za-z][A-Za-z0-9_]*/g) || []) {
          if (!ENGLISH_NAMES.has(name)) fail(`${card.label} ${key} 含未允许的英文名 ${name}`);
        }
      }
    }
    const body = card.item[card.body] || '';
    const summary = body.split(/\n\s*\n/)[0];
    if ((summary.match(/[。！？]/g) || []).length < 2) fail(`${card.label} 的事实概括不足两句`);
    if ((body.match(/^\s*(?:[-*] |\d+\. )/gm) || []).length < 2) fail(`${card.label} 的事实层缺少并列分条`);
    if (index > 0) {
      const more = card.item.more || '';
      if (!more.trim() || /\n\s*\n/.test(more)) fail(`${card.label} 的分析应为非空单段`);
      if (!/\]\(https?:\/\//.test(more)) fail(`${card.label} 的分析缺少可查出处`);
    }
  }
  for (const term of NEW_TERMS) {
    const exact = `[${term.toUpperCase()}](term:${term})`;
    if (result.narration.split(exact).length !== 2) fail(`导语缺少或重复 ${exact}`);
  }
  if (!/重叠|并行/.test(result.points[0].text)) fail('1.1 正文没有说明进程拆分的原因');
  const questions = countQuestions(result);
  if (questions) fail(`改稿仍有 ${questions} 处设问或问句`);
  const glossary = rewritten.lesson.glossary || {};
  const missingTerms = [...allTerms].filter(term => !Object.hasOwn(glossary, term)).sort();
  for (const term of missingTerms) if (!NEW_TERMS.includes(term)) fail(`新增缺失术语 ${term}`);
  return { errors, missingTerms, citations: [...citations].sort(),
    questionsBefore: countQuestions(original), questionsAfter: questions };
}

// The earlier rewrite audit also accepts intermediate drafts. This stricter
// check is for the completed handoff, where all four additions are required.
export function auditCompletion(source, rewritten) {
  const result = auditCopy(source, rewritten);
  if (!Object.hasOwn(rewritten?.lesson?.steps?.[0] || {}, 'analysis')) result.errors.push('导语缺少 analysis');
  for (const term of NEW_TERMS) if (!Object.hasOwn(rewritten?.lesson?.glossary || {}, term)) result.errors.push(`缺少术语 ${term}`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [sourcePath, rewrittenPath] = process.argv.slice(2);
  if (!sourcePath || !rewrittenPath) throw new Error('用法：node scripts/verify-ch1-copy.mjs 原快照 改稿');
  const source = JSON.parse(await readFile(sourcePath, 'utf8'));
  const rewritten = JSON.parse(await readFile(rewrittenPath, 'utf8'));
  const result = auditCompletion(source, rewritten);
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length) process.exitCode = 1;
}
