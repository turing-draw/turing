// Prepare an append request from private snapshots. No session data is stored in git.
import { readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { auditCompletion } from './verify-ch1-copy.mjs';

export function prepare(before, draft) {
  if (!before?.ok || !before.sessionId || before.lessonError || before.linkErrors?.length) throw Error('原会话无效');
  const audit = auditCompletion(before, draft);
  if (audit.errors.length || audit.missingTerms.length) throw Error(`改稿校验失败：${audit.errors.join('；')} ${audit.missingTerms.join(',')}`);
  const step = draft.lesson.steps[0];
  return {
    narration: { title: step.title, text: step.narration, analysis: step.analysis, points: step.points, gist: step.gist },
    focus: step.focus, source: step.source, ...(step.kind ? {kind: step.kind} : {}),
    ...(step.diagram ? {diagram: step.diagram} : {}), glossary: draft.lesson.glossary,
  };
}

export function verifyReadback(before, body, after) {
  const errors = [];
  if (!after?.ok || after.sessionId !== before.sessionId || after.lessonError || after.linkErrors?.length) errors.push('会话身份或校验状态不符');
  const steps = after?.lesson?.steps || [];
  if (steps.length !== before.lesson.steps.length + 1) errors.push('步骤数量不符');
  if (!isDeepStrictEqual(steps.slice(0, before.lesson.steps.length), before.lesson.steps)) errors.push('原有步骤发生变化');
  if (!isDeepStrictEqual(after?.steps, steps)) errors.push('两份步骤不一致');
  if (!isDeepStrictEqual(after?.lesson?.glossary, body.glossary)) errors.push('术语表不符');
  const { steps: _oldSteps, glossary: _oldGlossary, ...oldLesson } = before.lesson;
  const { steps: _newSteps, glossary: _newGlossary, ...newLesson } = after?.lesson || {};
  if (!isDeepStrictEqual(newLesson, oldLesson)) errors.push('课程其他内容发生变化');
  const added = steps[before.lesson.steps.length];
  const expected = { id: before.lesson.steps.length + 1, title: body.narration.title, narration: body.narration.text,
    analysis: body.narration.analysis, gist: body.narration.gist, points: body.narration.points, focus: body.focus,
    source: body.source, ...(body.kind ? {kind: body.kind} : {}), ...(body.diagram ? {diagram: body.diagram} : {}) };
  if (!isDeepStrictEqual(added, expected)) errors.push('新增步骤不符');
  return errors;
}

async function get(url) {
  const response = await fetch(url);
  if (!response.ok) throw Error(`GET 失败：${response.status}`);
  return response.json();
}
async function main() {
  const [beforePath, draftPath, outputPath, base, ...flags] = process.argv.slice(2);
  if (!beforePath || !draftPath || !outputPath || !base || flags.some(x => !['--apply', '--check'].includes(x)) || new Set(flags).size !== flags.length || flags.length > 1) {
    throw Error('用法：node scripts/prepare-ch1-v2.mjs 备份.json 改稿.json 请求体.json 本地服务地址 [--check|--apply]');
  }
  const before = JSON.parse(await readFile(beforePath, 'utf8'));
  const draft = JSON.parse(await readFile(draftPath, 'utf8'));
  const body = prepare(before, draft);
  const url = new URL('/api/session/current', base);
  url.searchParams.set('session', before.sessionId);
  if (flags.includes('--check')) {
    const errors = verifyReadback(before, body, await get(url));
    if (errors.length) throw Error(errors.join('；'));
    console.log('读回核对通过'); return;
  }
  await writeFile(outputPath, JSON.stringify(body, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  if (!flags.includes('--apply')) { console.log(`dry-run：请求体已写入 ${outputPath}`); return; }
  const current = await get(new URL('/api/session/current', base));
  if (current.sessionId !== before.sessionId || current.updatedAt !== before.updatedAt || !isDeepStrictEqual(current.lesson, before.lesson)) throw Error('当前会话已变化或指针不符，停止写入');
  const response = await fetch(new URL('/api/session/push', base), { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(body) });
  if (!response.ok) throw Error(`写入失败：${response.status}；先读回核对再决定是否重试`);
  const result = await response.json();
  if (!result.ok || result.sessionId !== before.sessionId) throw Error('写入响应身份不符；先读回核对');
  const errors = verifyReadback(before, body, await get(url));
  if (errors.length) throw Error(`读回核对失败：${errors.join('；')}`);
  console.log('写入后读回核对通过');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(e => { console.error(e.message); process.exitCode = 1; });
