#!/usr/bin/env bash
# 手动在 PR 当前 head 上跑一次 ci 全套（1 片单测+构建、4 片 e2e）。PR 上不自动跑，需要时用这个。
# 用法：scripts/gh/ci-run.sh <PR号> [--wait]   （使用环境变量 GH_TOKEN；token 只走环境变量）
# 该 head 已有成功的 ci 运行时直接报告，不重复跑（CI_FORCE=1 强制再跑）。--wait 时等结果：全绿 0、未通过 8、超时 9。
# 排查偶发：CI_SPECS='deck-reflow popup-reader' CI_REPEAT=5 scripts/gh/ci-run.sh <PR> 只开 1 个 job 跑这些 spec 各 5 遍（不算全套，「全部通过」会是失败；--wait 只看「e2e 指定 spec」这个 job）。
set -euo pipefail
pr=${1:?PR 号}; wait=${2:-}
export GH_TOKEN="${GH_TOKEN:-}"
cd "$(dirname "$0")/../.."
if [ -z "${REPO:-}" ]; then
  REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)
fi
repo="${REPO:-}"
if [ -z "$repo" ]; then
  echo "请设置 REPO=owner/name，或在已连接的 git 仓库中运行" >&2
  exit 1
fi
. scripts/gh/ci-lib.sh
branch=$(gh pr view "$pr" -R "$repo" --json headRefName -q .headRefName)
[ -n "$branch" ] || { echo "读不到 PR $pr 的分支"; exit 1; }
# 刚 push 完时 PR 的 headRefOid 可能还是旧提交，而 workflow_dispatch 跑的是分支当前头：
# 以分支头（或 CI_SHA 指定的提交，例如本地刚 push 的 git rev-parse HEAD）为准，轮询到 PR head 也更新到它再触发。
want=${CI_SHA:-$(gh api "repos/$repo/branches/$branch" -q .commit.sha)}
[ -n "$want" ] || { echo "读不到分支 $branch 的最新提交"; exit 1; }
sha=""
for i in $(seq 1 "${CI_HEAD_TRIES:-24}"); do
  sha=$(gh pr view "$pr" -R "$repo" --json headRefOid -q .headRefOid)
  [ "$sha" = "$want" ] && break
  sleep "${CI_POLL:-5}"
done
[ "$sha" = "$want" ] || { echo "PR $pr 的 head（${sha:0:7}）一直没更新到 ${want:0:7}，不触发（push 是否成功？）"; exit 1; }
id=""
[ "${CI_FORCE:-0}" = 1 ] || [ -n "${CI_SPECS:-}" ] || id=$(ci_find_green "$sha")
if [ -n "$id" ]; then echo "${sha:0:7} 上已有全绿的 ci 运行 $id，不再重复跑（CI_FORCE=1 可强制）"; exit 0; fi
id=$(ci_dispatch "$branch" "$sha")
echo "已在 $branch（${sha:0:7}）上触发 ci：https://github.com/$repo/actions/runs/$id"
[ "$wait" = --wait ] && if [ -n "${CI_SPECS:-}" ]; then ci_wait "$id" "e2e 指定 spec"; else ci_wait "$id"; fi
exit 0
