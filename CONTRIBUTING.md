# Contributing / 参与贡献

Thanks for your interest in Turing! / 感谢关注图灵！

## Setup / 环境

- Node 24+ (native TypeScript type stripping) and the pnpm version pinned in
  `package.json` → `packageManager` (enable it with `corepack enable`).
- `pnpm install --frozen-lockfile`
- Tests need Playwright Chromium: `pnpm exec playwright install chromium`.

No credentials are needed for development or tests. Never commit `.env*` files,
tokens, Cloudflare API keys or publish keys.
开发和测试不需要任何凭据。不要提交 `.env*`、token、Cloudflare API key 或发布密钥。

## Checks before a pull request / 提 PR 前

```sh
pnpm run lint
pnpm exec tsc --noEmit -p .
VERIFY_PART=unit pnpm run verify      # unit tests + builds
pnpm run build:cloud && node scripts/e2e/run.mjs <spec ...>   # relevant e2e specs
```

`pnpm run verify` runs everything (unit + e2e) and takes a while.

## Guidelines / 约定

- Keep pull requests focused; describe the user-visible change and how you tested it.
- UI changes: attach before/after screenshots.
- Test fixtures must be synthetic or written for this project. Do not add real
  user sessions or third-party content.
- 测试数据只能是合成的或本项目自写的，不要放真实会话或第三方内容。
- History is linear on `main` (squash merge). Do not force-push shared branches.

## License / 许可

By contributing you agree that your contributions are licensed under the
[MIT License](LICENSE).
