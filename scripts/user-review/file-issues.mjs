// 把试用评审的 issues.json 变成 GitHub issue（去重 + 门槛 + 附截图）。
// 用法：node scripts/user-review/file-issues.mjs <issues.json> <截图目录> [--dry] [--prev 上次issues.json] [--pick 1,3]
//   默认只开 P0/P1 且置信度不是 low、评审没标 dup_of 的条目；--prev 给了就还要求上次评审也出现过（标题词重合 ≥50%），
//   避免一次看走眼就开票。--pick 只开指定序号（人工复核首轮时用）。--dry 只打印。
//   没有 --prev（首跑）时不自动开票，只能 --pick。截图推到 review-assets 分支 user-review/<运行目录名>/，issue 链接钉在上传提交上。token 只走环境变量。
import { readFileSync, existsSync, mkdtempSync, cpSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
const [file, shotDir] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const DRY = process.argv.includes('--dry'), PREV = arg('--prev'), PICK = arg('--pick')?.split(',').map(Number);
const resolveRepo = () => {
  if (process.env.REPO) return process.env.REPO;
  try {
    const out = execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
    if (out) return out;
  } catch {}
  throw new Error('请设置 REPO=owner/name，或在已连接的 git 仓库中运行');
};
const REPO = resolveRepo();
if (!process.env.GH_TOKEN) throw new Error('请设置 GH_TOKEN');
const DAY = (/(\d{4}-\d{2}-\d{2})/.exec(shotDir) || [, new Date().toLocaleDateString('sv', { timeZone: 'Asia/Shanghai' })])[1];
// 同一天可能跑多次（目录 2026-11-04-2），截图按整次运行的目录名分开放，避免后一次覆盖前一次的证据。
const RUN = /^\d{4}-\d{2}-\d{2}(-\d+)?$/.test(basename(shotDir.replace(/\/+$/, ''))) ? basename(shotDir.replace(/\/+$/, '')) : DAY;
const items = JSON.parse(readFileSync(file, 'utf8'));
const words = s => new Set(String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').flatMap(w => /\p{Script=Han}/u.test(w) ? [...w].reduce((a, _, i, c) => i < c.length - 1 ? [...a, c[i] + c[i + 1]] : a, []) : [w]).filter(w => w.length > 1));
const sim = (a, b) => { const A = words(a), B = words(b); const n = [...A].filter(x => B.has(x)).length; return n / Math.max(1, Math.min(A.size, B.size)); };
const gh = a => execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 16 << 20 });
const existing = JSON.parse(gh(['issue', 'list', '-R', REPO, '-s', 'all', '-L', '300', '--json', 'number,title,state']));
const prev = PREV && existsSync(PREV) ? JSON.parse(readFileSync(PREV, 'utf8')) : null;
const out = [];
items.forEach((it, i) => {
  const n = i + 1, why = [];
  if (PICK) { if (!PICK.includes(n)) why.push('未选'); }
  else {
    if (!['P0', 'P1'].includes(it.severity)) why.push(it.severity);
    if (it.confidence === 'low') why.push('置信度低');
    if (it.dup_of) why.push(`评审标重复 #${it.dup_of}`);
    // 自动开票要求上次评审也出现过；没有上次评审（首跑）就不自动开，首跑用 --pick 人工复核后开。
    if (!prev) why.push('没有上次评审，首跑请人工复核后用 --pick');
    else if (!prev.some(p => sim(p.title, it.title) >= 0.5)) why.push('上次没出现');
  }
  const dup = existing.find(e => sim(e.title, it.title) >= 0.6);
  if (dup) why.push(`已有 #${dup.number}「${dup.title}」`);
  out.push({ n, it, why });
});
for (const { n, it, why } of out) console.log(`${why.length ? '跳过' : '开票'} ${n}. [${it.severity}/${it.confidence}] ${it.title}${why.length ? ' —— ' + why.join('；') : ''}`);
const todo = out.filter(o => !o.why.length);
if (DRY || !todo.length) process.exit(0);
// 截图推到 review-assets 分支（孤儿分支，只放图）
const shots = [...new Set(todo.flatMap(o => o.it.screenshots || []))].filter(s => existsSync(join(shotDir, basename(s))));
let link = s => `\`${s}\``;
if (shots.length) {
  const wt = mkdtempSync(join(tmpdir(), 'review-assets-'));
  const cred = ['-c', 'credential.helper=', '-c', 'credential.helper=!f(){ echo username=x-access-token; echo "password=$GH_TOKEN"; }; f'];
  const git = (...a) => execFileSync('git', [...cred, '-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('git', ['init', '-q', wt]);
  git('remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  let has = true; try { git('fetch', '-q', '--depth', '1', 'origin', 'review-assets'); git('checkout', '-q', '-b', 'review-assets', 'FETCH_HEAD'); } catch { has = false; git('checkout', '-q', '--orphan', 'review-assets'); }
  const dst = join(wt, 'user-review', RUN); mkdirSync(dst, { recursive: true });
  for (const s of shots) cpSync(join(shotDir, basename(s)), join(dst, basename(s)));
  const authorName = process.env.GIT_AUTHOR_NAME || 'review-assets-bot';
  const authorEmail = process.env.GIT_AUTHOR_EMAIL;
  if (!authorEmail) throw new Error('推送截图需要 GIT_AUTHOR_EMAIL');
  git('add', '-A'); git('-c', `user.name=${authorName}`, '-c', `user.email=${authorEmail}`, 'commit', '-qm', `user-review ${RUN} 截图`);
  git('push', '-q', 'origin', 'review-assets');
  // 链接钉在这次上传的提交上，分支以后再变也不影响已开 issue 里的截图。
  const sha = git('rev-parse', 'HEAD').trim();
  link = s => `[${basename(s)}](https://github.com/${REPO}/blob/${sha}/user-review/${RUN}/${basename(s)}?raw=true)`;
  console.log(`截图 ${shots.length} 张推到 review-assets${has ? '' : '（新建分支）'}`);
}
for (const { it } of todo) {
  const body = [
    `**来源**：使用者视角试用（run/user-review.sh，${DAY}），任务 ${it.task}，严重度 ${it.severity}，置信度 ${it.confidence}${PICK ? '；已人工看截图复核' : ''}`, '',
    '## 问题', it.detail || it.title, '', '## 复现', it.repro, '', '## 建议', it.suggestion, '',
    '## 截图', ...(it.screenshots || []).map(s => `- ${link(s)}`), '',
    '## 验收', it.acceptance || '- 按复现步骤操作不再出现上述问题；有对应 e2e 或截图回归覆盖',
  ].join('\n');
  const url = gh(['issue', 'create', '-R', REPO, ...(process.env.ISSUE_LABELS || 'ux').split(',').filter(Boolean).flatMap(l => ['-l', l]), '-t', it.title, '-b', body]).trim();
  console.log(url);
}
