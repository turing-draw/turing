# Lint

先设置 `export COREPACK_HOME=$HOME/.cache/corepack`，再运行 `pnpm run lint`。
它依次执行 ESLint、stylelint、既有 UI i18n 扫描和脚本强制推送检查。
`node scripts/test-lint-rules.mjs` 验证每条自定义规则的正反例和修复提示；夹具不进入正式扫描。

ESLint 子进程自动加载 `scripts/eslint-ts6-hook.cjs`：仅将该进程的
`require/import 'typescript'` 解析到 `@typescript/typescript6` 的 JS API。
项目仍依赖 TypeScript 7，`pnpm exec tsc`、`tsc -b` 和构建入口不变。
不需要设置 NODE_OPTIONS。Node 24 与 CI 一致，hook 使用其同步 module hooks。
安装时 typescript-eslint 看见的是 TS 7，仍可能提示 unmet peer；没有加入忽略规则，
以免把未来的实际兼容问题一起隐藏。TS 6 包版本与 API version 字段可能不同。

自定义规则都按 error 拦截：

- 动画层及其后代禁止 `filter` / `-webkit-filter`，颜色走预计算 ink。
- `scripts/e2e/**` 禁止读取或调用 `waitForTimeout`，改等实际条件。
- Node 脚本的静态长 timeout（≥ 5 秒）及 interval 必须 unref 或明确清理。
  排除浏览器 evaluate 回调、短 sleep、直接调用 process.exit 的 deadline；这不是完整的数据流分析。
- UI 文案复用 `test-ui-i18n.mjs` 的扫描器，字典/课程正文例外保持一致。
- 脚本中的字面强制推送命令被拒绝；JS 和 shell 注释不参与。
  同一条命令里，git 的实际子命令是 push，并且带 `--force` / `--force-with-lease` / `-f` 或含 `f` 的组合短选项（如 `-uf`）即报错。
  报错会提示：确实需要强推请找维护者。偶尔多报可以接受。
  不追踪动态拼接、变量展开或故意混淆；这类漏检已接受，lint 只是防手滑的护栏，不是安全边界。
- 动画层选择器用 stylelint 自带的 `postcss-selector-parser` 和 `@csstools/selector-resolve-nested`，不手写拼接选择器文本。
  解析失败的选择器、以及解析器能读但规则未建模的极端 `:is/:where` 嵌套，视为已知漏检并接受。

通用规则采用 recommended，不启用类型感知规则或额外格式约定。
ESLint 的 dynamic any、unused-vars、require-imports、正则转义/空格、prefer-const
不作为本次迁移门禁；控制字符正则用于安全校验，empty catch 用于尽力清理。
无用赋值及缺少 cause 的旧异常包装暂作 warning。
`deck-reflow` 的 DOM 自赋值用于主动中断原生滚动，`user-review/file-issues` 的稀疏数组保留正则匹配的第 1 组位置，均有文件级配置说明。
CSS 保留 standard 的 recommended 基础，移除 standard 额外格式规则；
主题/组件分块重复选择器、跨组件 specificity 排序不报错；既有 break-word 保留 warning，避免改变换行行为。

# 提交 hook

安全启用一次提交：

```sh
scripts/install-lint-hook.sh commit -m '说明'
```

包装脚本仅对这次 Git 调用传入 `-c core.hooksPath=当前检出的绝对路径/scripts/githooks`，
不写共享配置、不改 `.git/hooks`。也可直接使用：

```sh
git -c core.hooksPath="$PWD/scripts/githooks" commit -m '说明'
```

hook 只检查暂存文件（删除的文件跳过），若同一文件还有未暂存修改会拒绝，
提示先暂存完整待提交版本，避免检查内容与提交内容不一致。
没有 lint 配置或 hook 的 worktree 直接放行；包装脚本不会永久安装任何东西。
全仓库 lint 仍由 verify 的 unit/默认全量、CI unit 与合并脚本守住，e2e 分片跳过。
