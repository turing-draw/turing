// 等 chatgpt-codex-connector 的 Codex Review Summary 对 PR 当前 head 提交 status=completed。
// 用法：GH_TOKEN=… node scripts/gh/wait-codex-review.mjs <PR号> [--timeout 1200] [--request] [--sha-out 文件] [--base-out 文件]
//   --request：summary 停在旧提交上超过 3 分钟时，评论一次「@codex review」请它重审。
//   --sha-out：通过时把审查过的 head SHA 写进文件，merge-pr.sh 用它 --match-head-commit，防止合进没审过的新提交。
//   --base-out：通过时把当时的 base SHA 写进文件；合并前若目标分支推进须重验。
// 退出码：0 已完成且无未处理 finding；2 有未处理 finding；1 超时/出错；
//   3 connector 回复「要先建 Codex 环境」。
// 只认 connector 机器人本人发的 summary/finding（别人评论里伪造的标记不算）。
// finding 算「未处理」：所在 review 线程未 resolve，且是当前这轮审查提的或代码还没改到（线程没 outdated）。
// 任意回复、ACK、提问都不算已处理；须线程 resolve、代码修复使线程 outdated，或最后一条人的回复符合「已修：…」/「不修，理由：…」。
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const pr = args.find(a => /^\d+$/.test(a));
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const timeout = +opt('--timeout', 1200) * 1000, request = args.includes('--request');
const shaOut = opt('--sha-out', null), baseOut = opt('--base-out', null);
const resolveRepo = () => {
  if (process.env.REPO) return process.env.REPO;
  try {
    const out = execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
    if (out) return out;
  } catch {}
  console.error('请设置 REPO=owner/name，或在已连接的 git 仓库中运行');
  process.exit(1);
};
const repo = resolveRepo(), [owner, name] = repo.split('/');
const BOT = 'chatgpt-codex-connector[bot]';
if (!pr) { console.error('用法：node scripts/gh/wait-codex-review.mjs <PR号> [--timeout 秒] [--request] [--sha-out 文件] [--base-out 文件]'); process.exit(1); }
if (!process.env.GH_TOKEN) {
  console.error('请设置 GH_TOKEN');
  process.exit(1);
}
const ghj = a => JSON.parse(execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 32 << 20 }));
const list = path => ghj(['api', '--paginate', '--slurp', path]).flat();
const isBot = u => u && u.type === 'Bot' && u.login === BOT;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const threads = () => {
  const q = `query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){reviewThreads(first:100){pageInfo{hasNextPage} nodes{
    isResolved isOutdated path line comments(last:50){totalCount nodes{author{login} body url originalCommit{oid}}}}}}}}`;
  const rt = ghj(['api', 'graphql', '-f', `query=${q}`, '-F', `o=${owner}`, '-F', `n=${name}`, '-F', `p=${pr}`]).data.repository.pullRequest.reviewThreads;
  // 超过 100 个线程就不判了（宁可拦下也不放过没看到的 finding）
  if (rt.pageInfo.hasNextPage) { console.error('review 线程超过 100 个，脚本没翻页，请人工确认'); process.exit(1); }
  return rt.nodes;
};
const t0 = Date.now(); let requested = false, staleSince = null, reviewedBaseByHead = new Map();
while (Date.now() - t0 < timeout) {
  const pull = ghj(['api', `repos/${repo}/pulls/${pr}`]);
  const head = pull.head.sha, base = pull.base.sha;
  const comments = list(`repos/${repo}/issues/${pr}/comments`).filter(c => isBot(c.user));
  const summary = comments.filter(c => c.body.includes('codex-pull-request-review-summary')).pop();
  const noEnv = comments.filter(c => /create an environment/i.test(c.body)).pop();
  const m = summary && /codex-review-state:v1 (\{.*?\}) -->/.exec(summary.body);
  const st = m ? JSON.parse(m[1]).code_review : null;
  const onHead = st && st.commit_sha === head;
  if (onHead && st.status === 'completed') {
    // 绑定「首次看到该 head 审查完成」时的 base；之后 base 推进则拒绝，避免用新 base 逃过重验。
    if (!reviewedBaseByHead.has(head)) reviewedBaseByHead.set(head, base);
    else if (reviewedBaseByHead.get(head) !== base) {
      console.error(`目标分支在审查完成后已推进（${reviewedBaseByHead.get(head).slice(0, 7)} → ${base.slice(0, 7)}），请基于新 base 重验后再合并`);
      process.exit(4);
    }
    const reviewedBase = reviewedBaseByHead.get(head);
    const botLogin = l => l === BOT || l === BOT.replace('[bot]', '');
    // comments(last:50)：线程很长时第一条可能不在里面，用 totalCount 判断；首条必须是 connector 的 finding。
    const fs = threads().filter(t => t.comments.totalCount <= 50 ? botLogin(t.comments.nodes[0]?.author?.login) && t.comments.nodes[0].body.includes('codex-code-review-finding') : true);
    // 已处理 = resolve、outdated，或最后一条人的回复符合文档格式（已修：… / 不修，理由：…）；任意回复与提问不算。
    const reasonedReply = t => {
      const last = t.comments.nodes.at(-1);
      if (!last || botLogin(last.author?.login) || t.comments.nodes.length < 2) return false;
      const body = last.body || '';
      return /已修\s*[：:]/.test(body) || /不修\s*[，,]?\s*理由\s*[：:]/.test(body);
    };
    const open = fs.filter(t => !t.isResolved && !reasonedReply(t) && (t.comments.nodes[0].originalCommit?.oid === head || !t.isOutdated));
    console.log(`Codex 审查完成（${head.slice(0, 7)}）：历次 finding ${fs.length} 条，未处理 ${open.length} 条`);
    for (const t of open) console.log(`- ${t.path}:${t.line ?? '?'} ${t.comments.nodes[0].body.split('\n')[0].replace(/<[^>]+>|!\[[^\]]*\]\([^)]*\)|\*\*/g, '').trim()}\n  ${t.comments.nodes[0].url}`);
    if (!open.length) {
      if (shaOut) writeFileSync(shaOut, head);
      if (baseOut) writeFileSync(baseOut, reviewedBase);
    }
    process.exit(open.length ? 2 : 0);
  }
  if (!onHead && noEnv && (!summary || noEnv.created_at > summary.created_at)) {
    console.error(`Codex 审查没跑：connector 回复要先给仓库建 Codex 环境（${noEnv.html_url}）`); process.exit(3);
  }
  if (!onHead) {
    staleSince ??= Date.now();
    if (request && !requested && Date.now() - staleSince > 180000) {
      execFileSync('gh', ['pr', 'comment', pr, '-R', repo, '-b', '@codex review'], { stdio: 'ignore' }); requested = true;
      console.log('summary 还在旧提交，已请求 @codex review');
    }
  } else staleSince = null;
  console.log(`等待 Codex 审查… 状态=${st ? st.status : '无'} 提交=${st?.commit_sha?.slice(0, 7) ?? '-'} head=${head.slice(0, 7)}（${Math.round((Date.now() - t0) / 1000)}s）`);
  await sleep(30000);
}
console.error('等待 Codex 审查超时'); process.exit(1);
