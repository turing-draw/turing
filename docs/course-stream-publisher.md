# 本地图解发布端

发布端属于本地作者/AI。它只把调用方明确提供的内容发往指定 relay；画板不选择源文件、管理目录或 Git，也不替作者生成内容。接收端的版本、断线阅读和缓存规则见 [协议说明](course-stream-protocol.md)。

## 本地 CLI

先显式启用独立本地 relay，在本任务选定且未被占用的端口运行：

```sh
TURING_STREAM_LOCAL=1 PORT=8787 node server/stream-server.mjs
```

`--file` 必须是你自己选定的 JSON 文件，内容为完整 session：

```json
{
  "sessionId": "my-session",
  "lesson": {
    "title": "合成示例",
    "nodes": [{"id": "n", "label": "示例对象"}],
    "edges": [],
    "steps": []
  }
}
```

文件不使用旧服务器 session 格式，不包含 `snapshot` 路径、凭据或布局副本。可选 `title` 必须等于规范化后的 `lesson.title`。sessionId 由作者提供，不能从文件名推断。

```sh
node scripts/publish-course-stream.mjs \
  --endpoint http://127.0.0.1:8787/api/streams/demo/ \
  --file /your/explicit/session.json
```

保持进程运行，它会持有作者控制 SSE，响应新浏览器/重连请求并从内存中的当前课程补发完整快照。默认只读这个文件一次，不扫描目录、不监听文件、不写回源文件。源文件路径不会发给 relay。

- `--watch`：明确选择监听这一个文件，每次有效变更发布全量。文件短暂写坏、缺失或过大时不更新内存课程，也不破坏已应用的浏览器版本；下一次有效文件变更可恢复。连续变更合并，最多一个读取/发布在途。
- `--once`：全量收到 202 后退出。此后新浏览器没有在线作者提供正文，不能把它当长期服务。
- `--watch` 与 `--once` 互斥。Ctrl-C/SIGTERM 取消 HTTP、SSE 和监听。
- CLI 支持 HTTPS；非 loopback endpoint 必须显式传 `--token-env NAME`。NAME 为常规环境变量名，只按此名读取进程环境一次，要求值为 32–256 个 base64url 字符 `[A-Za-z0-9_-]`。缺失、空或非法值在读取课程文件和联网前退出。loopback 可不传，显式传入时同样校验。密钥只保留在内存请求头提供器中，不读 `.env` 或凭据文件，不接受明文 token 命令行参数。显式 `--file` 只接收 `.json`，拒绝 `.env` 命名；不进行登录或上传目录推断。
- 202 仅表示 relay 接收了一次广播，不证明浏览器收到、应用或播放。

向已获准的云端 relay 发布时，示例只传环境项名称，不展示或设置密钥：

```sh
node scripts/publish-course-stream.mjs \
  --endpoint https://APPROVED_PREVIEW_HOSTNAME/api/streams/COURSE_STREAM_ID/ \
  --token-env TURING_STREAM_PUBLISH_TOKEN \
  --file /your/explicit/session.json
```

指定进程环境项应由获准的安全启动流程提供，并与目标 Worker 的 `STREAM_PUBLISH_KEY` 一致；该命令不会创建、保存或配置它。不要把值贴进聊天、shell 命令历史或调试输出。公开站点上的课程可以被其他人阅读，上传前确认课程适合公开。

CLI 不自动启动 relay，也不创建网站、账号或云资源。示例命令不表示这些操作已运行。

## 本地 AI / Node SDK

SDK 入口为 `scripts/lib/course-stream-publisher.mjs`，需要支持 Fetch、Web Streams 和 Web Crypto 的 Node（固定 Undici 依赖要求 Node >=20.18.1，当前回归覆盖 Node 24 和 26）。它不依赖任何文件目录；生成、保存和监听完全由调用方控制。初始课程和每个 patch 合并结果都经过完整课程验证，哈希按真正上传的规范化课程计算。

```js
import { CourseStreamPublisher } from './scripts/lib/course-stream-publisher.mjs';

const stop = new AbortController();
const publisher = new CourseStreamPublisher({
  endpoint: 'http://127.0.0.1:8787/api/streams/demo/',
  session: { sessionId: 'my-session', lesson: validatedLesson },
  signal: stop.signal,
  onStatus: status => console.log(status.state, status.reason),
});
await publisher.start(); // 等待首次全量被 relay 接收

await publisher.publishPatch({ lesson: { title: '新标题' } });
await publisher.publishSnapshot({ sessionId: 'my-session', lesson: nextValidatedLesson });

await publisher.publishAction({
  schemaVersion: 1,
  eventId: 'a-new-teaching-intent',
  sessionId: 'my-session',
  courseRevision: publisher.status.sourceRevision,
  diagramId: 'main',
  frames: [{ id: 'frame-1', title: '说明', text: '关注这个对象。', focus: ['n'], demo: [] }],
}, { expiresAt: Date.now() + 10_000 });

// 不再发布时：
stop.abort(); // 或 publisher.stop()
```

`publishPatch` 为 RFC 7396 merge patch，顶层仅允许 `lesson` / `title`，数组整体替换，null 删除字段。只改 `lesson.title` 会重新派生 session.title，不能用 patch 更改 sessionId。新 session 使用 `publishSnapshot`。自动补发始终使用 SDK 内存中最新的完整课程，而不是存储在 relay 的课程。

`status` 包含 state、reason、epoch、courseRevision、sourceRevision、sessionId、ready。`courseRevision` 是最近取得的 relay 元数据；`sourceRevision` 是本地权威课程哈希。两者暂时不同不等于丢失本地正文。公开状态与错误不包含认证头、endpoint URL 或源文件路径。不要把自然语言正文当作秘密存储，结构字段过滤不是 DLP 保证。

## 并发、重连和失败语义

默认 SDK 从固定版本依赖的 Agent 模块直接导入，避开会初始化全局 dispatcher 的包聚合入口；为每个实例创建独立的 Undici Agent，发布传输使用 HTTP/1.1，并保留正常 TLS 证书验证。它避免 [Node/Undici 已知的 HTTP/2 SSE 阻塞后续 POST 问题](https://github.com/nodejs/undici/issues/5524)，不调用全局 dispatcher 设置接口。stop/fail 会先取消请求再销毁自有连接；如需等待销毁完成，可在 stop 后等待 `publisher.transportClosed`。调用方显式提供自定义 fetch 时，不创建或注入这个 Agent，传输策略和清理由调用方负责。

- 每个实例产生独立 publisherId，取得 30 秒租约，每 10 秒续约；发布课程也刷新租约。停止不会强行释放别人的租约或抢占，新进程可能需要等原租约过期。
- 控制流每次连接先携带发布凭据重新取得 context，并校验 owner/stream。新连接、新 epoch、`snapshot-required` 或租约要求全量时，补发完整课程。hello 与紧随的请求合并；内存最多保留一个正在处理的全量任务和一次待补发标记。
- `epoch-mismatch` 先重连取得新元数据，再全量恢复。调用方那次方法仍 reject；课程留在本地，后续恢复情况通过 onStatus / status 查看。
- `publisher-busy`、`base-revision-mismatch` 或 session 冲突暂停写入并重新读取状态，不盲目覆盖或等待后自动接管。CLI 遇到冲突退出。SDK 可在作者完成交接并核对最新状态后，显式调用 `resume({ expectedRevision: publisher.status.courseRevision })`；旧值会拒绝，其他作者仍持租约时也会拒绝。
- 课程 HTTP 响应丢失时，先用租约状态核对旧哈希或该次尝试的新哈希，再全量恢复；不盲目重试 patch。若出现无法解释的新哈希，按冲突处理。
- 教学动作只发送一次，不作为课程状态保存或自动重试。入队后过期、跨控制流重连或缺少完整课程的动作被拒绝。网络结果不确定时也不重放；新的教学意图使用新的 eventId。默认有效期 10 秒，最高 30 秒。
- 正文/规范化信封上限 1 MiB、patch 256 KiB、action 64 KiB。公开队列默认最多 8 项和 2 MiB；超过立即返回 `publish-queue-full`，不悄悄丢课程或动作。
- 请求默认 15 秒超时，控制流首个 hello 15 秒、空闲 45 秒超时。断线按 500ms 到 10s 指数退避，连续未成功同步的连接最多重连 6 次，包括持续超过 5 秒但从未完成全量的失败连接；只有当前连接已成功取得全量发布确认且持续超过 5 秒，才可重置重试预算。429 尊重有界 Retry-After。达到上限进入 failed，调用方需检查原因并创建新实例。401/403 或 scope 错误直接失败。
- `AbortSignal` 或 stop 会取消在途 HTTP/SSE、定时器和排队操作，不再发起新的发布。SDK 不承诺跨进程、relay 重启或网络失败的 exactly-once。

## HTTPS 和认证边界

SDK 接受 HTTPS endpoint；HTTP 只允许 loopback。URL 中禁止用户名/密码、query、fragment，拒绝重定向，不自动发送浏览器 cookie。调用方可提供 `fetch` 和每次请求动态调用的 `headers({signal})`，供已获授权的认证流程在内存中提供请求头。SDK 不获取、创建、保存或打印凭据，也不会读取 `.env`、浏览器会话或系统凭据。

新云端 relay 公开阅读，不要求 Cloudflare Access、JWT、服务 token 或登录 cookie。服务器固定 `STREAM_OWNER_ID` 与 `STREAM_IDS_JSON` 范围。匿名 context 返回 `publish:false`；作者通过 `headers({signal})` 在每次请求内存中提供 `Authorization: Bearer <key>`，正确密钥的 context 返回 `publish:true`。publish、publisher-events、lease 必须通过同一密钥验证；未配置密钥时写端 503，错误密钥 401，不回退到公开写入。cookie、Access headers、自报 publisherId 或旧 KV token 不能授予发布权。

密钥格式为 32–256 个 base64url 字符；真实值应是高熵独立随机值，不是课程名称或口令。服务端通过 Worker secret 提供 `STREAM_PUBLISH_KEY`，本地通过获准的进程环境或 SDK 内存回调装载。不要使用 `VITE_` 变量，不把密钥送进浏览器、课程、URL、日志或仓库。CLI 的 `--token-env` 只命名已有环境项，不生成或保存秘密；SDK 也不自动读取环境项。

同一密钥的所有持有者具有允许流的发布权限，不提供逐人身份隔离；publisherId 只用于正常进程间租约竞争。每次请求重新验证，更换密钥后旧值不能继续上传，但已有作者控制 SSE 最多保持到 5 分钟连接期限。租约和 CAS 检查不会因鉴权成功而跳过。

本地合成测试不证明真实 Worker 已配置密钥或预览已上线。创建或配置持久凭据、部署和公开上传真实课程仍须在具体授权范围内执行；此实现没有生成、读取、保存或配置任何真实密钥。

## 验证

```sh
node scripts/test-course-stream-publisher.mjs
node scripts/test-course-stream-publisher-http2.mjs
node scripts/test-stream-relay.mjs
node scripts/test-stream-local.mjs
node scripts/publish-course-stream.mjs --help
```

TLS 回归用本机 OpenSSL 生成一次性合成证书，仅在隔离测试子进程内信任它，不修改系统信任或关闭 TLS 验证。独立 fresh child 先验证首次导入、默认/自定义实例构造与停止均不创建全局 dispatcher symbols；Node 26 下再复现共享原生 HTTP/2 连接池的 SSE/POST 阻塞，再验证默认 SDK 并发全量/增量、控制流持续可读与 stop/fail 资源释放；未受影响的 Node 版本仍运行修复后的回归。

测试只使用合成课程和临时测试文件，覆盖本地 HTTP、mock fetch + 真实 relay core、全量/增量/动作、新设备、epoch/CAS、竞争发布者、租约、超时取消、未知响应、动作过期/不重放与输入边界。不运行真实课程读取、外网上传、凭据创建或部署；这些测试不证明 Cloudflare 已上线或实际发布密钥配置可用。
