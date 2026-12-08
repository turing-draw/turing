# 云端与本地同步

当前产品站由 Cloudflare Workers Builds 部署流式 Worker，说明见 [Workers Builds](workers-builds.md)。协议见 [course-stream-protocol.md](course-stream-protocol.md)。

本地开发可用 Node 后端和 SSE 查看图解。若配置了 KV 令牌，本地会话还可以同步到 Workers KV。这条 KV 同步路径是可选的，与正式站的流式发布分开；没有令牌时本地服务照常运行。

```text
发布端 ── POST new / push 或磁盘更新 ──> 本地 Node 后端 ── SSE ──> 本地页面
                                               │
                              存在 KV token 时自动同步，按会话防抖 2 秒
                                               │ 本机 token，REST PUT
                                               ▼
                                           Workers KV
```

`VITE_TURING_MODE=cloud` 是构建开关：本地构建保留 SSE，云端构建不启用 EventSource、POST 或模型调用。正式站请使用 `npm run build:stream`，见 [Workers Builds](workers-builds.md)。

账户、KV 和 Durable Object 的 ID 不要写入仓库；本仓库里的默认 ID 都是占位符，必须换成你自己的。令牌只通过运行环境注入本地进程，不要写成 Vite 变量，也不要提交到仓库。

## 图解正文以仓库为准

已收录的图解以 `content/sessions/<sessionId>.json` 为正文来源。仓库目前收录自讲解 demo `turing-self.json`。文件保存 API 响应，正文在 `lesson` 中；修改正文或标题时同步递增顶层 `updatedAt`。不要把整个响应当作 `lesson`。

顶层 `steps`、`lessonError`、`linkErrors` 和 `layouts` 是派生字段。同步和静态预览会从 `lesson` 重新生成这些字段；编辑内容时以 `lesson.steps` 为准。

```sh
# 默认只读：比较仓库正文和线上会话，不需要 token。
node scripts/sync-content.mjs
node scripts/sync-content.mjs --dry-run --session turing-self

# 从线上导入仓库；已有正文会先备份再覆盖对应仓库 JSON。
node scripts/sync-content.mjs --export
node scripts/sync-content.mjs --export --url https://your-preview.example --session turing-self

# 内容快测与无网络的同步 mock 测试。
node scripts/test-content.mjs
node scripts/test-sync-content.mjs
```

`--dry-run` 不写磁盘或 KV。`--export` 从线上导入仓库，不写 KV，只访问公开接口。`--push` 从仓库写 KV，必须同时显式指定 `--url` 和 `--namespace`，并忽略环境中的 `TURING_KV_ID`。写入生产目标时，生产 URL 和生产 namespace 必须配对，并另加 `--production`。`TURING_CLOUD_SYNC=0` 仍会阻止写入。

`--push` 会先备份目标 key 的原值，再写入正文、index 和 current。三次 PUT 不构成事务；失败时保留备份，不自动回滚。`scripts/test-sync-content.mjs` 全部使用 mock fetch，不会读取真实凭据或写线上 KV。

### 本地会话导出

```sh
pnpm run build:cloud
# 默认仅导出公开样例 turing-self；每次构建会清空 dist。

# 改为选择本地会话（只读取 RUN_DIR，不写原文件）：
RUN_DIR=../run node scripts/cloud-export.mjs --sessions id1,id2 --current id1
```

`RUN_DIR` 默认指仓库上一级 `run/`（相对于脚本位置）。公开示例是自讲解 demo `src/static/turing-self.json`。选择导出时 current 必须在所选集合内。

## 本地同步

具备凭据不等于获得同步授权。离线或隔离任务启动后端前显式设 `TURING_CLOUD_SYNC=0`。

| 变量 | 用途 |
|---|---|
| `CLOUDFLARE_KV_TOKEN` | KV REST 请求头中的 Bearer token；只需 Account / Workers KV Storage: Edit |
| `CLOUDFLARE_API_TOKEN` | 旧 token 名称，只有新名称未设置时作为后备 |
| `CLOUDFLARE_ACCOUNT_ID` | 必须设为你自己的账户；仓库默认值只是占位符 |
| `TURING_KV_ID` | 必须设为你自己的 namespace；仓库默认值只是占位符 |
| `TURING_CLOUD_SYNC=0` | 强制关闭自动和手工同步；有 token 时默认开启 |
| `RUN_DIR` | 会话目录；导出/手工同步默认 `../run` |

```sh
# 在已通过运行环境注入凭据后：
node scripts/cloud-sync.mjs id1 id2 --current id1
RUN_DIR=../run pnpm run server
```

手工同步不传 `--current` 就不改云端 current。缺少 token 时启动日志显示「云同步未配置」，本地服务照常运行。new、push、reload、会话文件热更和 current 指针切换后按会话防抖 2 秒同步。请求日志只记 key、HTTP 状态和耗时；token 只出现在请求头，不打印、不落盘、不写入错误信息。

## Cloudflare Access（可选）

若要把某个预览站限制为私有访问，可在 Zero Trust 里为该主机名创建 Self-hosted 应用，并设置 `REQUIRE_ACCESS="1"`、`ACCESS_TEAM_DOMAIN` 和 `ACCESS_AUD`。公开只读站保持 `REQUIRE_ACCESS="0"`。不要把正式站当作默认测试目标。

在受 Access 保护的预览上读回 `/api/rev` 时，须另配 Access service token 环境变量 `CF_ACCESS_CLIENT_ID` 与 `CF_ACCESS_CLIENT_SECRET`（成对）。`scripts/sync-content.mjs` 的导入、对比和 `--push` 后读回使用匿名 GET，不传这些头。

本地 `pnpm run dev` / `preview` 只监听 `127.0.0.1`。

## 限制与验证

- KV 最终一致；三种 key 不是原子事务。并发同步在单进程内串行合并 index，跨进程请保持单写者。
- 磁盘直接编辑时要同时更新会话的 `updatedAt`，否则云端轮询会认为未变化。
- `pnpm run test:worker` 和 `node scripts/test-sync-content.mjs` 等测试使用内存或 mock，不访问网络、不读取 `.env*`、不写原会话。
