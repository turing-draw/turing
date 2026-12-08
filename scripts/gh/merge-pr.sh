#!/usr/bin/env bash
# 合并前门槛：等 Codex 审查完成且无未处理 finding，再 squash-merge。
# 用法：scripts/gh/merge-pr.sh <PR号>    （使用环境变量 GH_TOKEN；token 只走环境变量）
# finding 须线程 resolve、代码修复至 outdated，或「已修：…」/「不修，理由：…」实质回复；任意回复 / ACK_FINDINGS / 提问不能绕过。
# 默认只等待已有审查；明确设置 REQUEST_REVIEW=1 才会在审查过期时发起评论请求。
# 合并固定已审 head；目标分支自审查完成后若推进，拒绝合并并要求重验。
# 分支落后于目标 main（main 不是 head 的祖先）时拒绝合并，须先 rebase 并在变基后的 head 上重跑快测；不允许用合并提交绕过变基。
# 集成验证默认看 GitHub Actions：PR 上不自动跑 ci，合并前对已审 head 手动触发一次 ci workflow（该 head 已有全绿运行则直接用，
# CI_FORCE=1 强制重跑），等它全绿（未通过 exit 8，超过 CI_TIMEOUT 秒、默认 1800，exit 9）。备用开关 MERGE_LOCAL_VERIFY=1：改回本地全套（须设 VERIFY_CMD，或 MERGE_WITHOUT_VERIFY=1）。
set -euo pipefail
pr=${1:?PR 号}
export GH_TOKEN="${GH_TOKEN:-}"
cd "$(dirname "$0")/../.."
pnpm run lint
if [ -z "${REPO:-}" ]; then
  REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)
fi
repo="${REPO:-}"
if [ -z "$repo" ]; then
  echo "请设置 REPO=owner/name，或在已连接的 git 仓库中运行" >&2
  exit 1
fi
shaf=$(mktemp); basef=$(mktemp); trap 'rm -f "$shaf" "$basef"' EXIT
review_args=("$pr" --sha-out "$shaf" --base-out "$basef")
[ "${REQUEST_REVIEW:-0}" != 1 ] || review_args+=(--request)
set +e; node scripts/gh/wait-codex-review.mjs "${review_args[@]}"; rc=$?; set -e
case $rc in
  0) ;;
  2) echo "有未处理的 Codex finding：须 resolve 线程或提交修复使 finding outdated 后重审，不能用回复或 ACK 绕过"; exit 2 ;;
  3) echo "Codex 审查没跑（仓库没配 Codex 环境），不合并；配好后评论 @codex review 再跑"; exit 3 ;;
  *) echo "等 Codex 审查失败或超时（rc=$rc），不合并"; exit 1 ;;
esac
sha=$(cat "$shaf")
base_at_review=$(cat "$basef")
if [ -z "$sha" ] || [ -z "$base_at_review" ]; then
  echo "审查通过但未写出 head/base SHA，不合并"; exit 1
fi
base_now=$(gh pr view "$pr" -R "$repo" --json baseRefOid -q .baseRefOid)
if [ "$base_now" != "$base_at_review" ]; then
  echo "目标分支自审查后已推进（审查时 ${base_at_review:0:7} → 现在 ${base_now:0:7}），请重新验证集成后再合并"; exit 4
fi
. scripts/gh/ci-lib.sh
# Actions 检查：PR 上不自动跑 ci，这里对已审 head 跑一次并等全绿；该 head 已有成功的 ci 运行（例如先用 ci-run.sh 跑过）就直接用，不重复烧额度。
check_actions() {
  local branch id=""
  [ "${CI_FORCE:-0}" = 1 ] || id=$(ci_find_green "$sha")
  if [ -n "$id" ]; then echo "已审 head ${sha:0:7} 上已有全绿的 ci 运行 $id"; return 0; fi
  branch=$(gh pr view "$pr" -R "$repo" --json headRefName -q .headRefName)
  [ -n "$branch" ] || { echo "读不到 PR 的分支，不合并"; exit 1; }
  echo "在 $branch 上对已审 head ${sha:0:7} 触发 ci"
  id=$(ci_dispatch "$branch" "$sha") || { echo "没能在已审 head 上跑 ci，不合并"; exit 8; }
  ci_wait "$id"
}
run_verify_cmd() {
  head_now=$(git rev-parse HEAD)
  if [ "$head_now" != "$sha" ]; then
    echo "本地 HEAD ${head_now:0:7} ≠ 已审 ${sha:0:7}。请在该 PR 分支/worktree（已审提交）上运行 merge-pr.sh 与 VERIFY_CMD"; exit 6
  fi
  echo "目标分支未推进；在已审 head ${sha:0:7} 上执行 VERIFY_CMD 后合并"
  bash -lc "$VERIFY_CMD"
}
if [ "${MERGE_LOCAL_VERIFY:-0}" = 1 ]; then
  # 备用：本地全套。须在已审 head 对应的检出上跑；仅 MERGE_WITHOUT_VERIFY=1 可跳过。
  if [ -n "${VERIFY_CMD:-}" ]; then run_verify_cmd
  elif [ "${MERGE_WITHOUT_VERIFY:-0}" = 1 ]; then
    echo "警告：已跳过 VERIFY_CMD（MERGE_WITHOUT_VERIFY=1）"
  else
    echo "MERGE_LOCAL_VERIFY=1 但未设置 VERIFY_CMD。请设置例如 VERIFY_CMD='pnpm run test:fast'，或在确有集成证据时设 MERGE_WITHOUT_VERIFY=1"; exit 5
  fi
else
  check_actions
  # 另给了 VERIFY_CMD 时照样在已审 head 上加跑（例如只在本地能跑的检查）。
  if [ -n "${VERIFY_CMD:-}" ]; then run_verify_cmd; fi
fi
# 落后于目标分支时拒绝：必须先 rebase 到最新 tip，并在变基后的 head 上重跑快测。不要用合并提交绕过变基。
base_branch=$(gh pr view "$pr" -R "$repo" --json baseRefName -q .baseRefName)
if [ -z "$base_branch" ]; then
  echo "无法读取 PR 的目标分支，不合并"; exit 1
fi
target_tip=$(gh api "repos/$repo/commits/$base_branch" --jq .sha)
if [ -z "$target_tip" ]; then
  echo "无法读取 ${base_branch} 的最新提交，不合并"; exit 1
fi
if [ "$base_now" != "$target_tip" ]; then
  echo "目标分支 ${base_branch} 已推进（PR base ${base_now:0:7} → 现在 ${target_tip:0:7}），请先 rebase 并重跑快测后再合并"; exit 4
fi
if ! git merge-base --is-ancestor "$target_tip" "$sha"; then
  echo "PR 分支落后于 ${base_branch}（${target_tip:0:7} 不是 head ${sha:0:7} 的祖先）。请先 rebase 到最新 ${base_branch}，在变基后的 head 上重跑快测（pnpm run test:fast），通过后再合并。不要用合并提交绕过变基。"; exit 7
fi
gh pr merge "$pr" -R "$repo" --squash --match-head-commit "$sha"
