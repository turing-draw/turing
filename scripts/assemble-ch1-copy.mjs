// Merge independent chapter drafts into a read-only session snapshot.
// This writes review artifacts only; it never calls a session API.
import { readFile, writeFile, chmod, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { auditCopy } from './verify-ch1-copy.mjs';

const [sourcePath, outputDir, ...draftPaths] = process.argv.slice(2);
if (!sourcePath || !outputDir || draftPaths.length < 2) {
  throw new Error('用法：node scripts/assemble-ch1-copy.mjs 原快照 输出目录 分稿1 分稿2 [分稿3]');
}
const raw = await readFile(sourcePath);
const source = JSON.parse(raw);
const drafts = await Promise.all(draftPaths.map(async path => JSON.parse(await readFile(path, 'utf8'))));
const cards = new Map();
for (const draft of drafts) {
  if (!['PASS', 'ISSUES'].includes(draft.status) || !Array.isArray(draft.cards)) {
    throw new Error('分稿缺少有效状态或卡片');
  }
  for (const card of draft.cards) {
    const id = String(card.id);
    if (cards.has(id)) throw new Error(`卡片重复：${id}`);
    cards.set(id, card);
  }
}
const original = source.lesson.steps[0];
const expected = ['1', ...original.points.map(point => point.id)];
if (cards.size !== expected.length || expected.some(id => !cards.has(id))) throw new Error(`分稿未覆盖全部 ${expected.length} 张卡`);
const rewritten = structuredClone(source);
for (const step of [rewritten.lesson.steps[0], rewritten.steps[0]]) {
  const apply = (target, draft, keys) => {
    const actual = Object.keys(draft).filter(key => key !== 'id').sort();
    if (JSON.stringify(actual) !== JSON.stringify([...keys].sort())) throw new Error(`卡片 ${draft.id} 的文字字段不符`);
    for (const key of keys) {
      if (!Object.hasOwn(target, key) || typeof draft[key] !== 'string') throw new Error(`卡片 ${draft.id} 的 ${key} 不是已有文字字段`);
      target[key] = draft[key];
    }
  };
  apply(step, cards.get('1'), ['title', 'narration', 'gist']);
  for (const point of step.points) apply(point, cards.get(point.id), ['title', 'text', 'more', 'gist']);
}
const audit = auditCopy(source, rewritten);
if (audit.errors.length) throw new Error(`文案检查未通过：\n${audit.errors.join('\n')}`);

const output = resolve(outputDir);
await mkdir(output, { recursive: true });
async function writePrivate(name, content) {
  const path = join(output, name);
  await writeFile(path, content, { mode: 0o600 });
  await chmod(path, 0o600);
}
const hash = createHash('sha256').update(raw).digest('hex');
await writePrivate('ch1-copy-rewrite-v2.json', JSON.stringify(rewritten, null, 2) + '\n');

const labels = { title: '标题', narration: '正文', text: '正文', more: '分析', gist: '要点' };
const comparisons = [
  { label: '1 导语', before: original, after: rewritten.lesson.steps[0], keys: ['title', 'narration', 'gist'] },
  ...original.points.map((point, index) => ({
    label: `1.${index + 1}`, before: point, after: rewritten.lesson.steps[0].points[index],
    keys: ['title', 'text', 'more', 'gist'],
  })),
];
const lines = [
  '# 第一章文案：改前 / 改后', '',
  `输入为只读会话快照，SHA-256：\`${hash}\`。`,
  '改稿保留两份步骤和全部非文字字段。分析存于各子点的 `more`；导语在当前界面没有独立分析字段。',
  '本文件不改会话。已有章节的替换及缺失术语须由学习侧按其流程处理。', '',
];
for (const card of comparisons) {
  lines.push(`## ${card.label}`, '');
  for (const [which, item] of [['改前', card.before], ['改后', card.after]]) {
    lines.push(`### ${which}`, '');
    for (const key of card.keys) lines.push(`#### ${labels[key]}`, '', item[key] || '（空）', '');
  }
}
await writePrivate('ch1-copy-rewrite-v2.md', lines.join('\n'));

// Definitions belong to the supplied draft, not to a built-in course.
const terms = [
  '# 第一章缺失术语', '', `以只读快照 \`${hash}\` 为准。请课程作者核实下列条目。`, '',
  '## 导语引用的必补条目', '',
];
if (!audit.missingTerms.length) terms.push('改稿引用的术语在该快照中均已存在。', '');
for (const id of audit.missingTerms) {
  terms.push(`## ${id}`, '', '请在改稿中提供该术语的标题、释义和可核对的出处。', '');
}
terms.push('## 可选术语', '', '请按当前图解补充；脚本不内置课程释义。', '');
const missingOptional = [];
await writePrivate('ch1-copy-missing-terms.md', terms.join('\n'));
console.log(JSON.stringify({ sourceSha256: hash, cards: cards.size, ...audit,
  optionalMissingTerms: missingOptional.map(([id]) => id) }, null, 2));
