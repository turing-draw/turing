# Lint & 静态门禁

运行 `pnpm run lint` 依次执行以下 6 项静态检查（全部纳入 `verify.mjs` 与 CI `unit` 门禁）：

1. **ESLint**（`scripts/run-eslint.mjs`，含 `--max-warnings=0`）：通过 `scripts/eslint-ts6-hook.cjs` 仅在 ESLint 子进程解析 `@typescript/typescript6`（项目构建与 `tsc -b` 保持 TypeScript 7）。
   - 按目录隔离运行环境 `globals`（`shared/*.ts` 纯 ES2022、`src/` 仅 browser、`worker/` 仅 serviceworker、`server/`/`cli/`/`shared/node/` 仅 node）。
   - 核心运行时目录（`shared/`、`src/`、`worker/`、`server/`、`cli/`）强制 `no-explicit-any` 与 `no-unused-vars`（允许 `_` 前缀）。
   - 层级导入边界（`no-restricted-imports`）：`shared/` 禁止反向依赖上层；`src/`、`worker/`、`server/`、`cli/` 禁止导入 `scripts/`；`src/` 与 `worker/` 禁止 `node:*`。
   - 自定义规则（`scripts/lint/eslint-rules.mjs`）：`scripts/e2e/**` 禁 `waitForTimeout`；`scripts/**` 静态长定时器（≥5s）及 interval 须 `.unref()` 或清理。
2. **Stylelint**（`stylelint.config.mjs`）：含自定义 `turing/no-animation-filter`，动画层禁 CSS `filter`。
3. **UI i18n 扫描**（`scripts/test-ui-i18n.mjs`）：禁止在产品 UI 中硬编码中文/未国际化字面量。
4. **防强推检查**（`scripts/check-no-force-push.mjs`）：拦截 `scripts/` 中的字面 `git push -f/--force/--force-with-lease`。
5. **凭据防泄露检查**（`scripts/check-no-secrets.mjs`）：拦截私钥头、GitHub PAT、AWS/API Key、非测试文件 JWT 与 `.env`/`.dev.vars`/`*.key`/`*.pem`。
6. **类型声明一致检查**（`scripts/check-dts-parity.mjs`）：用 AST 核对 `src/lib/*.mjs` 与 `*.d.mts` 导出 1:1 对齐。

规则自测：`node scripts/test-lint-rules.mjs` 与 `node scripts/test-harness-guardrails.mjs`。

# 自动 Pre-commit Hook（按 worktree 隔离）

`pnpm install`（`prepare` 脚本 `scripts/setup-githooks.mjs`）会自动在当前工作树启用 `scripts/githooks/pre-commit`：
- 独立克隆写入仓库本地 `core.hooksPath`；linked worktree 仅写入当前 worktree 的 `--worktree core.hooksPath`（不污染共享的旧交接 worktree）。
- 提交时仅检查暂存文件（ESLint + Stylelint + UI i18n + 防强推 + 防凭据），若同一文件同时存在未暂存修改会拒绝提交，防止检查内容与提交内容不一致。
