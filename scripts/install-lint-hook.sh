#!/bin/sh
# No persistent/shared Git configuration is changed. Use this wrapper per commit.
set -eu
root=$(git rev-parse --show-toplevel)
cd "$root"
if [ ! -f eslint.config.mjs ] || [ ! -f scripts/githooks/pre-commit ] || [ ! -f scripts/lint-changed.mjs ] || [ ! -f stylelint.config.mjs ]; then
  exec git "$@"
fi
if [ "$#" -eq 0 ]; then
  echo '安全启用（仅本次提交）：scripts/install-lint-hook.sh commit -m "说明"'
  echo '等价于 git -c core.hooksPath="$PWD/scripts/githooks" commit；不写共享配置。'
  exit 0
fi
exec git -c core.hooksPath="$root/scripts/githooks" "$@"
