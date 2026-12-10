import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'turing-merge-review-'));
const waitLog = join(dir, 'wait-args');
const mergeLog = join(dir, 'merge-args');
const ghLog = join(dir, 'gh-calls');

try {
  writeFileSync(join(dir, 'pnpm'), '#!/bin/sh\n[ "$*" = "run lint" ] || exit 99\nexit "${TEST_LINT_RC:-0}"\n', { mode: 0o755 });
  writeFileSync(join(dir, 'node'), `#!/bin/bash
printf '%s\\n' "$@" > "$TEST_WAIT_LOG"
rc=\${TEST_WAIT_RC:-0}
while [ "\$#" -gt 0 ]; do
  if [ "\$1" = --sha-out ]; then printf '%s' "\${TEST_REVIEWED_SHA:-reviewed-sha}" > "\$2"; fi
  if [ "\$1" = --base-out ]; then printf '%s' "\${TEST_REVIEWED_BASE:-base-sha}" > "\$2"; fi
  shift
done
exit "\$rc"
`.replace(/\\\$/g, '$').replace(/\\\\n/g, '\\n'), { mode: 0o755 });
  // The replace above is messy — write mocks with String.raw / explicit content instead.
  writeFileSync(join(dir, 'node'), [
    '#!/bin/bash',
    'printf \'%s\\n\' "$@" > "$TEST_WAIT_LOG"',
    'rc=${TEST_WAIT_RC:-0}',
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = --sha-out ]; then printf \'%s\' "${TEST_REVIEWED_SHA-reviewed-sha}" > "$2"; fi',
    '  if [ "$1" = --base-out ]; then printf \'%s\' "${TEST_REVIEWED_BASE-base-sha}" > "$2"; fi',
    '  shift',
    'done',
    'exit "$rc"',
    '',
  ].join('\n'), { mode: 0o755 });
  writeFileSync(join(dir, 'git'), [
    '#!/bin/bash',
    'if [ "$1" = rev-parse ] && [ "$2" = HEAD ]; then',
    '  printf \'%s\n\' "${TEST_LOCAL_HEAD-reviewed-sha}"',
    '  exit 0',
    'fi',
    'if [ "$1" = merge-base ] && [ "$2" = --is-ancestor ]; then',
    '  if [ "${TEST_BEHIND_MAIN-0}" = 1 ]; then exit 1; fi',
    '  exit 0',
    'fi',
    'exit 1',
    '',
  ].join('\n'), { mode: 0o755 });
  writeFileSync(join(dir, 'gh'), [
    '#!/bin/bash',
    'printf \'%s\\n\' "$@" >> "$TEST_GH_LOG"',
    'if [ "$1" = repo ] && [ "$2" = view ]; then printf \'%s\\n\' "${TEST_REPO-example/discovered}"; exit 0; fi',
    'if [ "$1" = pr ] && [ "$2" = view ]; then',
    '  if printf \'%s\' "$*" | grep -q headRefName; then printf \'%s\\n\' "${TEST_HEAD_BRANCH-feat}"; exit 0; fi',
    '  if printf \'%s\' "$*" | grep -q baseRefName; then',
    '    printf \'%s\\n\' "${TEST_BASE_BRANCH-main}"',
    '  else',
    '    if [ -n "${TEST_PR_HEADS-}" ] && [ -s "$TEST_PR_HEADS" ]; then head -n1 "$TEST_PR_HEADS"; [ "$(wc -l < "$TEST_PR_HEADS")" -gt 1 ] && tail -n +2 "$TEST_PR_HEADS" > "$TEST_PR_HEADS.tmp" && mv "$TEST_PR_HEADS.tmp" "$TEST_PR_HEADS"; exit 0; fi',
    '    printf \'%s\\n\' "${TEST_BASE_NOW-base-sha}"',
    '  fi',
    '  exit 0',
    'fi',
    'if [ "$1" = workflow ] && [ "$2" = run ]; then exit "${TEST_DISPATCH_RC-0}"; fi',
    'if [ "$1" = run ] && [ "$2" = list ]; then',
    '  if printf \'%s\' "$*" | grep -q workflow_dispatch; then printf \'%s\\n\' "${TEST_DISPATCH_RUN-777}";',
    '  else printf \'%s\\n\' "${TEST_GREEN_RUN-}"; fi',
    '  exit 0',
    'fi',
    'if [ "$1" = run ] && [ "$2" = view ]; then case "$*" in *指定\\ spec*) printf \'%s\\n\' "${TEST_FOCUS_STATE-completed success}";; *) printf \'%s\\n\' "${TEST_RUN_STATE-completed success}";; esac; exit 0; fi',
    'if [ "$1" = api ]; then',
    '  printf \'%s\\n\' "${TEST_TARGET_TIP-base-sha}"',
    '  exit 0',
    'fi',
    'if [ "$1" = pr ] && [ "$2" = merge ]; then',
    '  printf \'%s\\n\' "$@" > "$TEST_MERGE_LOG"',
    '  exit 0',
    'fi',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 });

  function run(options = {}) {
    const env = {
      PATH: `${dir}:/usr/bin:/bin`,
      TEST_WAIT_LOG: waitLog,
      TEST_MERGE_LOG: mergeLog,
      TEST_GH_LOG: ghLog,
      TEST_WAIT_RC: '0',
      TEST_REVIEWED_SHA: 'reviewed-sha',
      TEST_REVIEWED_BASE: 'base-sha',
      TEST_BASE_NOW: 'base-sha',
      VERIFY_CMD: 'true',
      CI_POLL: '0',
      CI_FIND_TRIES: '1',
      REPO: 'example/turing',
      ...options,
    };
    writeFileSync(ghLog, '');
    writeFileSync(mergeLog, '');
    return spawnSync('/bin/bash', ['scripts/gh/merge-pr.sh', '123'], { cwd: root, env, encoding: 'utf8' });
  }

  let result = run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const waitArgs = readFileSync(waitLog, 'utf8').trim().split('\n');
  assert.equal(waitArgs.includes('--request'), false);
  assert.ok(waitArgs.includes('--base-out'));
  assert.deepEqual(readFileSync(mergeLog, 'utf8').trim().split('\n'),
    ['pr', 'merge', '123', '-R', 'example/turing', '--squash', '--match-head-commit', 'reviewed-sha']);

  result = run({ REQUEST_REVIEW: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(waitLog, 'utf8').includes('--request'), true);

  result = run({ TEST_LINT_RC: '17' });
  assert.equal(result.status, 17, result.stdout + result.stderr);
  assert.equal(readFileSync(ghLog, 'utf8'), '', 'lint failure stops before GitHub operations');
  result = run({ TEST_WAIT_RC: '2', ACK_FINDINGS: '1' });
  assert.equal(result.status, 2, 'ACK_FINDINGS must not bypass findings');
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');

  result = run({ TEST_BASE_NOW: 'base-moved' });
  assert.equal(result.status, 4, result.stdout + result.stderr);
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');

  result = run({ TEST_REVIEWED_SHA: '' });
  assert.equal(result.status, 1);
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');

  // 默认看 Actions：PR 上不自动跑 ci，合并前在 PR 分支上触发一次、等它全绿，不需要本地 VERIFY_CMD。
  result = run({ VERIFY_CMD: '' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  let calls = readFileSync(ghLog, 'utf8');
  assert.match(calls, /workflow\nrun\nci\.yml\n-R\nexample\/turing\n--ref\nfeat\n/, '在 PR 分支上触发 ci');
  assert.match(calls, /--commit\nreviewed-sha\n/, '只认已审 head 上的运行');
  assert.equal(readFileSync(mergeLog, 'utf8').trim().split('\n')[0], 'pr');
  // 已审 head 已有全绿运行（如先跑过 ci-run.sh）：直接用，不重复触发。
  result = run({ VERIFY_CMD: '', TEST_GREEN_RUN: '555' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.doesNotMatch(readFileSync(ghLog, 'utf8'), /workflow\nrun/, '已有全绿运行时不重复触发');
  result = run({ VERIFY_CMD: '', TEST_GREEN_RUN: '555', CI_FORCE: '1' });
  assert.match(readFileSync(ghLog, 'utf8'), /workflow\nrun/, 'CI_FORCE=1 强制重跑');
  result = run({ VERIFY_CMD: '', TEST_RUN_STATE: 'completed failure' });
  assert.equal(result.status, 8, 'Actions 未全绿必须拒绝: ' + result.stdout);
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');
  for (const extra of [{ TEST_DISPATCH_RC: '1' }, { TEST_DISPATCH_RUN: '' }]) {
    result = run({ VERIFY_CMD: '', ...extra });
    assert.equal(result.status, 8, `触发失败或找不到已审 head 上的运行必须拒绝（${JSON.stringify(extra)}）: ` + result.stdout + result.stderr);
    assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');
  }
  for (const state of ['in_progress ', 'queued ', '']) {
    result = run({ VERIFY_CMD: '', TEST_RUN_STATE: state, CI_TIMEOUT: '0' });
    assert.equal(result.status, 9, `Actions ${state || '读取失败'} 等到超时必须拒绝: ` + result.stdout);
    assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');
  }
  result = run({ VERIFY_CMD: 'false' });
  assert.notEqual(result.status, 0, 'Actions 全绿但额外 VERIFY_CMD 失败仍不合并');
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');

  // ci-run.sh：手动在 PR head 上触发；已有全绿运行时不重复跑；--wait 时沿用 8/9 语义。
  const ciRun = (options = {}, args = []) => spawnSync('/bin/bash', ['scripts/gh/ci-run.sh', '123', ...args], { cwd: root, encoding: 'utf8',
    env: { PATH: `${dir}:/usr/bin:/bin`, TEST_WAIT_LOG: waitLog, TEST_MERGE_LOG: mergeLog, TEST_GH_LOG: ghLog, CI_POLL: '0', CI_FIND_TRIES: '1', REPO: 'example/turing', ...options } });
  writeFileSync(ghLog, '');
  result = ciRun();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(readFileSync(ghLog, 'utf8'), /workflow\nrun\nci\.yml/);
  assert.match(result.stdout, /actions\/runs\/777/);
  writeFileSync(ghLog, '');
  // PR head 落后于刚 push 的分支头：轮询到更新后再按新提交触发；一直不更新就不触发。
  writeFileSync(ghLog, '');
  const heads = join(dir, 'pr-heads'); writeFileSync(heads, 'old-sha\nold-sha\nnew-sha\n');
  result = ciRun({ TEST_PR_HEADS: heads, TEST_TARGET_TIP: 'new-sha', CI_POLL: '0' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /new-sha|new-sh/, '按更新后的 head 触发');
  assert.match(readFileSync(ghLog, 'utf8'), /--commit\nnew-sha\n/, '找运行时用新提交');
  writeFileSync(heads, 'old-sha\n');
  result = ciRun({ TEST_PR_HEADS: heads, TEST_TARGET_TIP: 'new-sha', CI_POLL: '0', CI_HEAD_TRIES: '3' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /一直没更新/);
  writeFileSync(heads, 'old-sha\nlocal-sha\n');
  result = ciRun({ TEST_PR_HEADS: heads, CI_SHA: 'local-sha', CI_POLL: '0' });
  assert.equal(result.status, 0, 'CI_SHA 指定本地刚 push 的提交');
  writeFileSync(ghLog, '');
  result = ciRun({ TEST_GREEN_RUN: '555' });
  assert.equal(result.status, 0); assert.doesNotMatch(readFileSync(ghLog, 'utf8'), /workflow\nrun/);
  writeFileSync(ghLog, '');
  result = ciRun({ TEST_GREEN_RUN: '555', CI_SPECS: 'deck-reflow popup-reader', CI_REPEAT: '5' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(readFileSync(ghLog, 'utf8'), /--ref\nfeat\n-f\nspecs=deck-reflow popup-reader\n-f\nrepeat=5\n/, '指定 spec 时带上输入、不复用全绿运行');
  result = ciRun({ TEST_RUN_STATE: 'completed failure' }, ['--wait']);
  assert.equal(result.status, 8, result.stdout + result.stderr);
  // 只跑指定 spec：「全部通过」按设计失败，--wait 只看「e2e 指定 spec」job。
  result = ciRun({ CI_SPECS: 'deck-reflow', TEST_RUN_STATE: 'completed failure', TEST_FOCUS_STATE: 'completed success' }, ['--wait']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  result = ciRun({ CI_SPECS: 'deck-reflow', TEST_RUN_STATE: 'completed success', TEST_FOCUS_STATE: 'completed failure' }, ['--wait']);
  assert.equal(result.status, 8, result.stdout + result.stderr);

  // 备用开关：本地全套。
  result = run({ MERGE_LOCAL_VERIFY: '1', VERIFY_CMD: '' });
  assert.equal(result.status, 5, 'VERIFY_CMD required');
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');
  result = run({ MERGE_LOCAL_VERIFY: '1', VERIFY_CMD: 'true', TEST_RUN_STATE: 'completed failure' });
  assert.equal(result.status, 0, '本地全套模式不看 Actions: ' + result.stderr + result.stdout);
  assert.doesNotMatch(readFileSync(ghLog, 'utf8'), /workflow\nrun|run\nview/);

  result = run({ MERGE_LOCAL_VERIFY: '1', VERIFY_CMD: '', MERGE_WITHOUT_VERIFY: '1' });
  assert.equal(result.status, 0, result.stderr + result.stdout);

  result = run({ TEST_LOCAL_HEAD: 'other-sha' });
  assert.equal(result.status, 6, 'VERIFY_CMD must run on reviewed head');
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');

  result = run({ TEST_BEHIND_MAIN: '1' });
  assert.equal(result.status, 7, 'behind main must refuse merge: ' + result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /落后于 main|rebase/);
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');

  result = run({ TEST_TARGET_TIP: 'newer-main' });
  assert.equal(result.status, 4, 'target tip moved must refuse: ' + result.stdout + result.stderr);
  assert.equal(readFileSync(mergeLog, 'utf8').trim(), '');

  result = run({ REPO: '', TEST_GREEN_RUN: '555' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(readFileSync(mergeLog, 'utf8').trim().split('\n'),
    ['pr', 'merge', '123', '-R', 'example/discovered', '--squash', '--match-head-commit', 'reviewed-sha']);
  assert.match(readFileSync(ghLog, 'utf8'), /repo\nview\n--json\nnameWithOwner\n/, '未设置 REPO 时从当前仓库发现目标');
  result = ciRun({ REPO: '', TEST_GREEN_RUN: '555' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(readFileSync(ghLog, 'utf8'), /-R\nexample\/discovered\n/, 'CI 使用发现的仓库');
  result = ciRun({ REPO: '', TEST_REPO: '' });
  assert.equal(result.status, 1, '无法发现仓库时不得操作默认的私有仓库');
  assert.match(result.stderr, /请设置 REPO/);

  console.log('PASS merge gate: no ACK bypass / pin reviewed head / base advance rejects / dispatch ci on reviewed head and require green (reuse green run, local verify fallback) / ci-run.sh / request opt-in / behind main rejects');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
