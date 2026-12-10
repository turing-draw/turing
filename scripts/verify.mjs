// 一条命令验收：pnpm run verify
// 1) 类型检查 + 全部 scripts/test-*.mjs（含 test-diagrams、云同步/测试会话跳过、布局一致性）
// 2) 本地构建 + 云端构建
// 3) 浏览器：生产构建用固定课程代答 /api，两张图都实际运行 ELK，不访问其他服务；dev（:5180 或 DEV_PORT 在跑时）也查一遍
// 4) VERIFY_FULL=1 时再跑真实云端截图 shots-cloud-real 和低端性能 perf-cloud（慢）
// 不读取任何凭据；云端实时同步验收（会写 KV）单独跑 verify-cloud-live。
// 分片（GitHub Actions 并行）：VERIFY_PART=unit 只跑 tsc + 单测 + 构建 + ELK；VERIFY_PART=e2e 只跑云端构建 + e2e（配合 E2E_SHARD=k/N）；
// 不设 VERIFY_PART 时全跑（本地备用的完整验收）。单测并行 UNIT_CONC 个（默认 4；端口都用 0 / 端口锁，浏览器各开各的；量耗时的 *performance* / *metrics* 测试、以及依赖 2s 防抖+8s 窗口的 cloud-sync-layout-timeout 先单独串行；共用 dist-stream 构建的测试排一队）。
import { spawn } from 'node:child_process';
import { readdirSync, statSync, mkdtempSync, openSync, closeSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { startPreview } from './lib/preview.mjs';
// Fresh per verification run, inherited only by this run's children. Never share prior output.
const streamCacheParent = join(process.cwd(), 'node_modules', '.cache', 'stream-build-runs');
mkdirSync(streamCacheParent, { recursive: true });
process.env.STREAM_PREVIEW_RUN_CACHE = mkdtempSync(join(streamCacheParent, 'run-'));
const part = process.env.VERIFY_PART || 'all';
if (!['all', 'unit', 'e2e'].includes(part)) throw new Error(`未知 VERIFY_PART：${part}`);
const unitConc = Number(process.env.UNIT_CONC || 4);
if (!Number.isInteger(unitConc) || unitConc < 1) throw new Error('UNIT_CONC 必须是正整数');
const results = [];
const listening = port => new Promise(res => { const s = net.connect(port, '127.0.0.1', () => { s.end(); res(true); }); s.on('error', () => res(false)); });
const exec = (cmd, args, env, timeoutMs = 0) => new Promise(resolve => {
  // Regular files prevent detached descendants holding inherited pipe handles open after timeout.
  const dir = mkdtempSync(join(tmpdir(), 'turing-verify-'));
  const stdout = join(dir, 'stdout'), stderr = join(dir, 'stderr');
  const outFd = openSync(stdout, 'w'), errFd = openSync(stderr, 'w');
  const child = spawn(cmd, args, {
    stdio: ['ignore', outFd, errFd],
    env: { ...process.env, TURING_CLOUD_SYNC: '0', ...env },
    detached: timeoutMs > 0,
  });
  // spawn 失败时 Node 会先发 error 再发 close：只收尾一次。
  let finished = false, timedOut = false, timer, killTimer;
  const clearTimers = () => { clearTimeout(timer); clearTimeout(killTimer); };
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      }, 2_000);
      killTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
  }
  const done = status => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    // Keep the unref'd SIGKILL sweep armed after timeout so detached group members
    // still get cleaned up even if the group leader exits immediately on SIGTERM.
    if (!timedOut) clearTimeout(killTimer);
    closeSync(outFd); closeSync(errFd);
    const outText = readFileSync(stdout, 'utf8');
    const errText = readFileSync(stderr, 'utf8') + (timedOut ? `\n[verify] timed out after ${timeoutMs}ms\n` : '');
    rmSync(dir, { recursive: true, force: true });
    resolve({ status: timedOut ? 124 : status, stdout: outText, stderr: errText });
  };
  child.on('error', () => done(127)); child.on('close', code => done(code));
});
const run = async (name, cmd, args, env = {}) => {
  const t = Date.now();
  const bounded = /^test-.*\.mjs$/.test(name);
  const r = await exec(cmd, args, env, bounded ? 60_000 : 0);
  // Preserve full subprocess output: the console's last 25 lines can otherwise
  // discard the first e2e failure and its stack when several specs fail.
  if (process.env.VERIFY_LOG_DIR) {
    mkdirSync(process.env.VERIFY_LOG_DIR, { recursive: true });
    const label = name === 'e2e 快档' ? 'e2e' : name.replace(/[^a-zA-Z0-9_.-]/g, '_');
    writeFileSync(join(process.env.VERIFY_LOG_DIR, `${label}.stdout.log`), r.stdout);
    writeFileSync(join(process.env.VERIFY_LOG_DIR, `${label}.stderr.log`), r.stderr);
  }
  const ok = r.status === 0; results.push({ name, ok, ms: Date.now() - t });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${Date.now() - t}ms)`);
  if (name === 'e2e 快档' && r.stdout.trim()) console.log(r.stdout.trim());
  if (!ok) console.log((name === 'e2e 快档' ? r.stderr : r.stdout + r.stderr).split('\n').slice(-25).join('\n'));
  return ok;
};
if (part !== 'e2e') {
  if (!await run('lint', 'pnpm', ['run', 'lint'])) process.exit(1);
  await run('tsc', 'pnpm', ['exec', 'tsc', '-b']);
  await run('deploy-target', 'node', ['scripts/check-deploy-target.mjs', 'production']);
  // lint already ran test-ui-i18n.mjs, including its scanner self-tests.
  const all = readdirSync('scripts').filter(f => /^test-.*\.mjs$/.test(f) && f !== 'test-ui-i18n.mjs').sort();
  // 量耗时的测试、以及有 6s 动画完成期限的教学浏览器验收单独串行跑。
  // 并发依赖编译/其他浏览器会饿死渲染帧：动画尚无机会完成，固定期限就先报错。
  const timed = f => /performance|metrics|cloud-sync-layout-timeout|^test-teaching-actions-browser\.mjs$/.test(f);
  for (const f of all.filter(timed)) await run(f, 'node', [`scripts/${f}`]);
  // Stream消费者复用本run已验hash的只读产物；暂保留原串行队，避免同时启动多浏览器污染帧时序。
  const sharesStreamBuild = f => /build-stream-preview|buildStreamPreview|dist-stream/.test(readFileSync(`scripts/${f}`, 'utf8'));
  const rest = all.filter(f => !timed(f)), stream = rest.filter(sharesStreamBuild);
  const jobs = [...(stream.length ? [stream] : []), ...rest.filter(f => !stream.includes(f)).map(f => [f])];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(unitConc, jobs.length) }, async () => {
    for (let job; (job = jobs[next++]);) for (const f of job) await run(f, 'node', [`scripts/${f}`]);
  }));
  // tsc -b already ran above; invoke vite build directly to avoid redundant type-checking.
  await run('build', 'pnpm', ['exec', 'vite', 'build']);
  const preview = await startPreview('dist');
  try { await run('elk 生产构建', 'node', ['scripts/verify-elk.mjs'], { URL: preview.base, FIXTURE: 'scripts/fixtures/e2e-lesson.json' }); }
  finally { preview.stop(); }
  // dev 构建另走一遍（Vite dev / worker 路径和生产不同）。:5180 是主检出的 dev 服务；在别的 worktree 里它跑的不是本分支代码，除非显式给 DEV_PORT 否则跳过。
  const devPort = process.env.DEV_PORT || (statSync('.git', { throwIfNoEntry: false })?.isDirectory() ? '5180' : '');
  if (devPort && await listening(+devPort)) await run(`elk dev :${devPort}`, 'node', ['scripts/verify-elk.mjs'], { URL: `http://127.0.0.1:${devPort}/` });
  else console.log(`SKIP elk dev（${devPort ? ':' + devPort + ' 没在跑' : 'worktree 里不测主检出的 dev'}）`);
}
if (part !== 'unit') {
  if (process.env.VERIFY_SKIP_CLOUD_BUILD !== '1') await run('build:cloud', 'pnpm', ['run', 'build:cloud']);
  await run('e2e 快档', 'node', ['scripts/e2e/run.mjs'], { DIST: 'dist', TIER: 'fast' });
}
if (process.env.VERIFY_FULL === '1') {
  await run('云端截图 shots-cloud-real', 'node', ['scripts/shots-cloud-real.mjs']);
  await run('性能 perf-cloud', 'node', ['scripts/perf-cloud.mjs'], { DIST: 'dist', LABEL: 'verify', RUNS: '1' });
}
const bad = results.filter(r => !r.ok);
if (process.env.VERIFY_RESULTS) writeFileSync(process.env.VERIFY_RESULTS, JSON.stringify({ complete: true, part, results }, null, 2) + '\n');
console.log(`\n${results.length - bad.length}/${results.length} 通过${bad.length ? '；失败：' + bad.map(r => r.name).join('、') : ''}`);
process.exit(bad.length ? 1 : 0);
