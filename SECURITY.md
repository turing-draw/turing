# Security policy / 安全策略

## Reporting a vulnerability / 报告漏洞

Please **do not** open a public issue for security problems.
Use GitHub's private vulnerability reporting instead:
**Security → Report a vulnerability** on this repository.

请不要在公开 issue 里报告安全问题，改用本仓库 **Security → Report a vulnerability** 私下提交。

Include what you found, how to reproduce it, and the affected commit or version.
We aim to acknowledge reports within 7 days.

## Scope / 范围

- The viewer (`src/`), the local Node backend (`server/`) and the Cloudflare Worker (`worker/`).
- Leaked credentials: this repository must never contain API keys, tokens, publish keys
  or `.env` files. If you spot one, report it privately so it can be revoked.
- 仓库里不应出现任何 API key、token、发布密钥或 `.env` 文件；发现了请私下报告，以便吊销。

## Supported versions / 支持版本

Only the latest `main` is supported.
