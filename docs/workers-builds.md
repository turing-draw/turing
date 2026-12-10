# Workers Builds 部署

合入 `main` 后，可由 Cloudflare Workers Builds 自动部署正式站。本仓库使用的正式 Worker 是 `turing-stream-production`：

- 配置文件：`wrangler.stream-production.jsonc`。根目录 `wrangler.jsonc` 与其对齐，并多一个供 `npx wrangler preview` 使用的 `previews` 块。
- 构建命令：`npm run build:stream`（产物在 `dist-stream`）。
- 部署命令：`npm run deploy:stream-production`。它先运行 `node scripts/check-deploy-target.mjs production`，再执行 `wrangler versions upload -c wrangler.stream-production.jsonc --keep-vars`，然后把流量切到新版本。不要改成 `wrangler deploy`。

配置文件不写 `routes`、`route` 或 `account_id`。自定义域名在 Cloudflare 后台绑定，避免部署改写已有域名。本项目的演示站是 https://demo.turing.cztcode.com/ 。

`wrangler.stream-preview.jsonc` 是独立预览 Worker 的模板，默认不要用它部署到正式 Worker。

账户、KV 和 Durable Object 的 ID 不要写入仓库；本仓库里出现的 ID 都是占位符，请换成你自己的。令牌和发布密钥只放在运行环境或 Cloudflare 后台，不要写入仓库、URL 或日志。

## 本地检查

Node 需满足 Wrangler `4.158.0` 要求的 `>=22`。下面的部署命令会真正上传；准备配置时只运行检查和 `--dry-run`。

```sh
pnpm install --frozen-lockfile
pnpm run build:stream
pnpm run check:deploy-target
WRANGLER_SEND_METRICS=false node scripts/publish-worker-version.mjs --dry-run
# 只有获准发布后：
pnpm run deploy:stream-production
```

`scripts/check-deploy-target.mjs` 已接入 `verify.mjs` 与 CI 的 `unit` 阶段自动门禁，自动校验 Wrangler 版本钉死（`4.158.0`）、`wrangler.stream-production.jsonc` / `wrangler.jsonc` 禁写字段（`account_id`/`routes`/`observability`/`kv_namespaces` 等）、`keep_vars`/`migrations`/`previews` 隔离以及 `WORKERS_CI_BRANCH=main`，此处不再逐项复述字段清单。

## 预览

仓库默认只自动部署正式站。若打开非生产分支预览：构建同样用 `npm run build:stream`，预览命令用 `npx wrangler preview`（默认读根目录 `wrangler.jsonc`，必须先构建，因为它会上传 `./dist-stream`）。

预览不得与正式站共用 Durable Object 或 `STREAM_PUBLISH_KEY`。预览应单独设置 `STREAM_OWNER_ID`、`STREAM_IDS_JSON` 和发布密钥；`wrangler.jsonc` 的 `previews` 块已给出预览用的 owner 与流 ID 示例。不要打开正式版本的 workers.dev 预览链接来推送内容（`preview_urls` 保持 `false`），也不要在 `previews` 里给 Durable Object 加 `script_name` 指向正式 Worker（检查脚本会拒绝）。

## 变量与 Secret

Wrangler 固定为 `4.158.0`，依据是这版命令行的部署实现。

- `keep_vars: true` 使上传保留未在文件中写出的 plain text / json 变量；文件里写出的非秘密变量按文件更新。正式配置写出 owner 和允许的流，不写 Secret 值。
- 同一实现会保留已有 Secret。正式文件用 `secrets.required: ["STREAM_PUBLISH_KEY"]` 继承线上 Secret：线上没有该 Secret 时失败，不提供新值，也不读取旧值。
- 正式迁移只有已经使用的 tag `stream-relay-v1` / `new_sqlite_classes: ["CourseStreamRelay"]`。配置不写 namespace id。已应用的迁移不会在部署时新建 namespace。
- `workers_dev: true` 与 `preview_urls: false`。把 `workers_dev` 改成 `false` 会在部署时关掉 workers.dev。
- 配置不写 `observability`、`logpush` 或 tail consumer。`wrangler deploy` 在 Wrangler 4.158.0 里可能把省略的 observability 改成关闭，因此发布脚本不调用它。`wrangler versions upload` 随后的 `versions deploy` 只提交流量比例，避免改写线上这些非版本设置。

## 令牌

这是两套不同的凭据，都不要写入仓库、URL 或日志。

配置 Builds 的用户令牌（不负责上传 Worker）：

| 权限 | 级别 | 用途 |
|---|---|---|
| Workers Builds Configuration | Edit | 创建或修改某 Worker 的构建配置和分支 |
| Workers Scripts | Read | 读取 Worker tag。Builds API 用 tag，不用名字 |

构建令牌（构建系统用来执行上面的 deploy；只支持 user token）：

| 权限 | 级别 | 用途 |
|---|---|---|
| Workers Scripts | Edit | 上传并部署已有 Worker |
| Account Settings | Read | Wrangler 识别账户 |

绑定已有 KV 或 Durable Object 不需要单独的 KV 写权限。不要授予 Zone Workers Routes Write，以免同一令牌被用来改自定义域名。

## 启用

1. 先把本仓库的正式配置合入 `main`。在配置进入该分支之前，不要打开自动部署。
2. 在 Cloudflare 把 Workers Builds 接到 `turing-stream-production`：生产分支为 `main`，构建 `npm run build:stream`，部署 `npm run deploy:stream-production`，并关闭非生产分支构建（除非你明确要开预览）。
3. 不要把默认的 `npx wrangler deploy` 当作构建部署命令。

仓库里有这些文件只说明配置已准备。Builds 仍要由持有上述令牌的人打开，打开之后自动部署才生效。
