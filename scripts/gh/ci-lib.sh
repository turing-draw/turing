# 手动触发 ci workflow 并等结果（merge-pr.sh 和 ci-run.sh 共用；调用方先设好 repo）。
# PR 上不自动跑 ci（按分钟计费，每次全套约 25 分钟额度）；合并前对已审 head 跑一次。
# ci_find_green <sha>：该提交上已有成功完成的 ci 运行就输出它的 id（不重复烧额度）。
ci_find_green() {
  gh run list -R "$repo" --workflow ci.yml --commit "$1" --json databaseId,status,conclusion \
    --jq '[.[] | select(.status == "completed" and .conclusion == "success")][0].databaseId // empty'
}
# ci_dispatch <branch> <sha>：在分支上触发 ci，确认分支头就是 <sha>，输出新运行的 id。
ci_dispatch() {
  local branch=$1 sha=$2 since id i
  since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  local inputs=()
  # CI_SPECS / CI_REPEAT：只跑指定 e2e spec（排查偶发用，不算合并前全套）。
  [ -z "${CI_SPECS:-}" ] || inputs+=(-f "specs=$CI_SPECS" -f "repeat=${CI_REPEAT:-1}")
  gh workflow run ci.yml -R "$repo" --ref "$branch" ${inputs[@]+"${inputs[@]}"} >&2 || { echo "触发 ci 失败" >&2; return 1; }
  for i in $(seq 1 "${CI_FIND_TRIES:-30}"); do
    id=$(gh run list -R "$repo" --workflow ci.yml --event workflow_dispatch --commit "$sha" --json databaseId,createdAt \
      --jq "[.[] | select(.createdAt >= \"$since\")][0].databaseId // empty")
    [ -n "$id" ] && { echo "$id"; return 0; }
    sleep "${CI_POLL:-5}"
  done
  echo "触发后没找到 ${sha:0:7} 上的 ci 运行（分支 $branch 的头可能不是这个提交）" >&2; return 1
}
# ci_wait <run-id> [job]：等运行结束；全绿返回 0，未通过 exit 8，超过 CI_TIMEOUT 秒 exit 9。
# 给了 job 名就只看这个 job 的结论（只跑指定 spec 的运行里「全部通过」按设计是失败，不能当全套）。
ci_wait() {
  local id=$1 job=${2:-} deadline=$((SECONDS + ${CI_TIMEOUT:-1800})) state q='.status + " " + .conclusion'
  [ -z "$job" ] || q=".status + \" \" + ([.jobs[] | select(.name == \"$job\")][0].conclusion // \"\")"
  echo "等 ci 运行 $id ${job:+的「$job」}全绿（最多 ${CI_TIMEOUT:-1800} 秒）"
  while :; do
    state=$(gh run view "$id" -R "$repo" --json status,conclusion,jobs --jq "$q") || state="error"
    case $state in
      "completed success") echo "ci 运行 $id 全绿"; return 0 ;;
      completed*) echo "ci 运行 $id 未通过（$state），不合并"; exit 8 ;;
    esac
    if [ "$SECONDS" -ge "$deadline" ]; then echo "等 ci 运行 $id 超时（最后状态：$state），不合并"; exit 9; fi
    sleep "${CI_POLL:-20}"
  done
}
