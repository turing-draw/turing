# 本地权威图解流 v1

本协议定义画板如何接收、验证、显示、在浏览器缓存图解，以及在服务端保留**最后一份**完整图解。作者/AI 在本地维护权威内容，文件目录、Git 和生成方式不由网站管理。新设备连上即收到服务端保留的最后一份图解；作者在线时再发布完整内容，随后接受增量和临时教学动作。

> 2026-11-10 变更（第一批）：图解流的更新连接是可选增强，断开时仍可查看已保存的图解。DO 用 `ctx.storage` 保存最后一份被接受、已校验的完整课程，新读者连上即收到；浏览器先读本机缓存再连服务器。作者端协议不变，现有发布器无需更新。替代此前「relay 不保存课程、不调用 DO storage」的约定。

本协议已接入正式产品 Worker `turing-stream-production`（`worker/stream-index.mjs`）及 `turing-draw` CLI 本地单端口服务。新流不读取或写入旧 KV，也不自动回退到旧轮询路径。

## 数据方向与组件

- 作者 → relay：HTTP `POST publish`，不是双向 SSE。
- relay → 浏览器：`GET events` SSE。
- relay → 作者：`GET publisher-events` SSE 控制流，通知需要完整快照。作者随后通过 HTTP 上传。
- 浏览器 → relay：`POST snapshot-request`，请求作者再发完整快照。
- 本地 Node 和云端适配同一个 `StreamRelayCore` 和 wire。认证由受信任的适配层完成，不能由 JSON 自报。
- 云端每个服务端允许的 `ownerId/streamId` 对应一个 Durable Object。连接、短租约、序号、当前内容哈希、sessionId、限流计数及有界动作去重只在内存中。
- DO storage 只有一个键 `retained-course-v1`：最后一次被接受的完整课程 `{format,scope,courseRevision,session}`（JSON，≤ 约 1 MiB）。snapshot 直接保存；patch 在 relay 上按 RFC 7396 合并到保留副本并重算 hash，与 courseRevision 一致才保存，否则删除保留副本（等作者下一次全量）。同一 sessionId+courseRevision 不重复写。**不保存补播日志、动作或凭据**。写入失败不影响实时发布。

DO 驱逐、部署和重启会丢失内存里的临时状态（新 epoch、courseRevision=null、租约清空），这是协议允许的状态。保留的课程在 storage 里，新实例启动时读出并校验（hash 不符或 scope 不符就忽略）。课程同时仍在作者端和已成功应用的浏览器缓存中。SSE 活跃连接不享受 WebSocket hibernation 优势，实际连接费用、限额和代理行为仍需获准部署后测量。

## HTTP 端点

前缀 `/api/streams/:streamId/`。路径 ID、ownerId、epoch、sessionId、publisherId 均限制为 1–128 个 ASCII 字母、数字、下划线或连字符。浏览器同源公开阅读，不需要登录或密钥。作者只用 Authorization 请求头提交发布凭据，不把认证材料放到 URL、课程或缓存中。

| 方法/后缀 | 权限 | 返回 |
|---|---|---|
| `GET context` | 公开；正确 Bearer 可确认 publish 权限 | `{ok:true,schemaVersion:1,ownerId,streamId,permissions:{read,publish}}` |
| `GET events` | 公开 | 浏览器 SSE，第一条始终是 hello |
| `GET publisher-events` | publish | 作者 SSE，hello 后紧接 snapshot-required |
| `POST publish` | publish | 202 表示已接收一次临时广播，**不是送达或已播放确认** |
| `POST snapshot-request` | 公开 | 202，`{ok,notified,waitingForPublisher}`；正文可以带 epoch/reason，但当前实现不依赖正文 |
| `POST lease` | publish | `{ok,epoch,courseRevision,needsSnapshot,leaseExpiresAt}` |

所有 JSON/API/SSE 响应禁止 HTTP 缓存。云端有 Origin 时必须与请求 URL 同源；不提供跨源 CORS。原生作者 HTTP 客户端可不带 Origin，写端仍必须通过 Bearer 验证。API URL 不允许 query、fragment 或 userinfo；浏览器页面的 `?stream=` 选择参数不是 API URL。

`publish` 与 `lease` 必须使用 `Content-Type: application/json`。错误码包括 400（schema/hash/过期动作）、401（认证）、403（权限）、409（epoch/base/租约/会话冲突）、413（大小）、429（限流/容量）、503（未配置或暂不可用）。429 带 Retry-After。

## SSE wire

所有 JSON 消息用 `event: turing-stream`。公共字段：

```json
{"schemaVersion":1,"ownerId":"server-configured-owner","streamId":"course","epoch":"relay-instance-uuid","seq":0,"kind":"hello","courseRevision":null,"needsSnapshot":true}
```

ownerId 由服务端固定配置确定，接收端必须与同源 context 的 `{ownerId,streamId}` 比较，不能用消息自报的 owner 切换缓存。

- `seq` 为非负安全整数，仅 snapshot、patch、action 广播递增。hello、snapshot-required 和注释 heartbeat 不消耗 seq。
- 三类广播的 SSE id 为 `epoch:seq`。`Last-Event-ID` **不触发历史重放**。
- hello 每次连接都发，`needsSnapshot:true`。其 courseRevision 只是 relay 知道的元数据，不能证明浏览器已拥有完整状态。
- relay 保留了课程时，浏览器连接收到的 hello 的 seq 为「当前 seq − 1」，紧接着收到一条 seq 为当前 seq 的 snapshot（保留的课程）。之后的广播从当前 seq + 1 继续，序号连续。新实例读出保留课程时把起始 seq 设为 1，以便放下这条 snapshot。作者控制流的 hello 不变。
- heartbeat 是 `: keepalive` SSE 注释，每 15 秒一次。连接最多 5 分钟，随后重新取得 context 并连接。发布端每个新请求都验证 Bearer；读端仍公开。

### 完整快照

```json
{"schemaVersion":1,"kind":"snapshot","epoch":"epoch-1","publisherId":"author-process-1","baseRevision":null,"courseRevision":"sha256-of-normalized-lesson","session":{"sessionId":"session-1","lesson":{"title":"标题","nodes":[],"edges":[],"steps":[]}}}
```

以上为 HTTP 上传。relay 下行去掉 publisherId 和 snapshot 的 baseRevision，补上服务端 scope 和 seq。

session 只允许 `{sessionId,title?,lesson}`。不上传旧接口的 `snapshot` 本地资源路径、layouts、steps 副本、错误字段或认证信息。lesson.title 是权威标题；缺省 session.title 从规范化 lesson.title 派生，显式不相等则拒绝。

课程字段沿用 [会话 API](session-api.md)，包括旧节点/边 `code/src`（保留原字段并生成 `refs`）、分组 `refs` 和已入库旧课程的 `diagrams[].flows`。分组引用使用相同的 `{code,src?,side?}` 校验，与节点/边共用源码卡；链路图点击分组可查看其引用，节点的 module 指向分组时可沿用该组来源。模块图仍遵循现有不显示源码卡的规则。旧 flow 格式为 `{id,title,hops:[{edge,step,label,code?,reverse?}]}`；id 在同一图内唯一，edge 必须存在且属于该图，step 必须引用课程步骤，label 为字符串，code 为可选字符串（缺省不补写），reverse 为可选布尔值。保留全部 hop 的顺序、重复边、反向标记和文本，不把 code 当作受 80 字限制的源码名。flows 目前仅作为课程元数据保真传输、哈希和缓存，**不自动转换为演示，也不新增流程 UI**；现有演示仍使用步骤/子点的 `demo`。这不代表支持其他位置或结构的 `flow` / `flowPaths`，未知字段仍拒绝，不能删字段来绕过校验。

courseRevision 是 `SHA256(UTF8(JSON.stringify(validateLesson(lesson))))` 的小写 hex，匹配现有 `teachingCourseRevision`。relay 对 snapshot 验证内容哈希，浏览器在原子应用/缓存前也须验证。若本地作者采用更严格的课程投影，必须先投影，再对真正发送的课程计算哈希。

已在阅读相同 sessionId/hash 的浏览器收到新设备引起的重复完整快照，只确认同步进度，不重置阅读位置、图、镜头或仍有效的当前动作。

### 增量

```json
{"schemaVersion":1,"kind":"patch","epoch":"epoch-1","publisherId":"author-process-1","baseRevision":"old-content-hash","courseRevision":"new-content-hash","sessionId":"session-1","patch":{"lesson":{"title":"新标题","nodes":[]}}}
```

patch 是 RFC 7396 JSON Merge Patch，但顶层只允许 title/lesson，不能改 sessionId。对象递归合并、null 删除字段、数组整项替换。title 必须与新的规范化 lesson.title 一致；只改 lesson.title 时消费端重新派生 session.title。relay 对显式 patch.title 要求同时给出相同 patch.lesson.title。

浏览器仅在 sessionId 和 baseRevision 与**已应用**状态完全一致时尝试合并，随后完整校验课程并重算 hash。失败保留 last-good，进入等待 snapshot 状态。relay 只为保留副本合并 patch，合并或 hash 失败不拒绝发布（只丢弃保留副本），因此仍不能把 202 当作正文有效证明。下行 patch 保留 baseRevision。

### 教学动作

```json
{"schemaVersion":1,"kind":"action","epoch":"epoch-1","publisherId":"author-process-1","baseRevision":"current-content-hash","courseRevision":"current-content-hash","expiresAt":1800000010000,"action":{"schemaVersion":1,"eventId":"beat-1","sessionId":"session-1","courseRevision":"current-content-hash","diagramId":"main","frames":[{"id":"f1","title":"讲解","text":"说明当前对象。","focus":["node-1"],"demo":[]}]}}
```

action 复用 [teaching-actions.md](teaching-actions.md)，外层 expiresAt 为 UTC 毫秒，接收时必须在未来且不超过 relay 当前时刻 30 秒。发布端/浏览器需要正常同步的系统时钟。

- action 不缓存、不补发、不在 hello 中夹带，不因重连或新设备加入重放。
- 只有本连接已完成完整快照、seq 连续、session/hash 与已应用状态匹配、未过期时，浏览器才交给既有手动教学队列。scope/图/元素引用仍由浏览器验证。
- 断线、epoch 变化、seq 跳跃、页面隐藏或换课立即取消未播动作。时效要求也应在真正开始下一景时检查，不能只在网络接收时检查。
- relay 在当前 session/hash 内最多保留 256 个 eventId 的规范化内容去重记录。重复相同内容返回 200/duplicate，不广播；同 ID 不同内容 409；满时 429，不驱逐旧记录造成重播。新内容或新会话清空记录。
- 没有跨 relay 重启的 exactly-once 保证。作者重启或网络失败不得把旧动作当“待同步课程”重试；一次新的教学意图使用新的 eventId。

## 新设备、重连和竞争

1. 浏览器先用上次服务端确认过的 owner（localStorage `turing-stream-owner:<streamId>`）读本机缓存并显示，不等网络；再公开取得 context。context 的 owner 不同则换 scope、清掉旧课程；401/403 或 context 无效时撤销缓存显示并删除该记录；网络失败只标「未连接」，继续显示缓存并重试。没有缓存时显示「暂时没有图解」，不挂阻塞提示。
2. 建立 SSE，收到 hello 后要求完整快照。relay 有保留课程时随 hello 直接下发。已有缓存仍可阅读，动作暂不接受。
3. 浏览器连接自动触发作者控制流 `snapshot-required`，浏览器也可显式请求。控制消息含当前 epoch、seq、courseRevision、reason，多个请求每流两秒合并一次。
4. 作者建立 publisher-events 后也会立即收到 snapshot-required，从自己的权威来源读取全量并上传。作者不在线时，浏览器拿到的是 relay 保留的最后一份课程（若有），否则保留缓存；此时绝不去读旧 KV。
5. 作者每次连接、409 epoch-mismatch 或新租约都先发全量。首次 baseRevision 使用 hello 的 courseRevision（重启后为 null）。base 冲突说明已被其他发布推进，先重新取得当前控制状态并协调作者，不能盲目覆盖。
6. 同一 epoch 的课程和动作按广播 seq 接收。缺口要求 snapshot；旧异步验证/渲染结果必须失效，不能在新连接后补应用。
7. relay 重启产生新 epoch、courseRevision=null；有保留课程时 seq 从 1 开始，否则 seq=0。浏览器先收到保留课程，作者回来后再收到新全量。新 epoch 不表示课程时间更旧，也不保证序号可持久比较。

### 单发布者短租约

第一次 snapshot 或 POST lease 可取得 30 秒租约。lease 请求体为 `{schemaVersion:1,epoch,publisherId}`。建议作者每 10 秒续约，成功 publish 也续约。

租约所有者是**受信适配层赋予的 actorId + publisherId**，publisherId 只是进程并发标识，绝非身份凭证。其他活跃发布者返回 409 publisher-busy。租约过期后的任何新持有者都要先发布完整快照，不能直接 patch/action。没有强制抢占或多写者合并；让两个作者进程明确交接，或等待旧租约过期。lease 的 needsSnapshot=true 时只续约不会取消全量要求。云端所有共享密钥持有者具有相同发布权限；固定 actorId 为 shared-publisher，publisherId 区分作者进程，但不能防御同一密钥的另一个持有者冒用。

## 有界性和慢消费者

- HTTP 上传和规范化后消息各最多 1 MiB UTF-8；客户端允许下行信封额外 8 KiB。patch 上传最多 256 KiB，action 内层沿用 64 KiB。
- JSON 深度最多 48，拒绝原型污染键及 password/token/authorization/cookie/privateKey 等敏感结构键，不扫描自然语言正文。作者负责不要把秘密放进课程正文，这不是 DLP 保证。
- 每流最多 16 个浏览器连接、2 个作者控制连接；每连接待发送缓冲最多 2 MiB + 8 KiB。超过上限断开该慢消费者，不阻塞发布者或其他连接；重连重新要 snapshot。
- 每流请求 token bucket：burst 80、每秒补 20；上传字节 burst 4 MiB、每秒补 2 MiB。数量和字节在业务状态更新前限制。
- 连接最长 5 分钟。更换发布密钥后，旧密钥不能通过后续请求认证；既有作者控制流最迟在连接期限结束时关闭，不保证即时断开。公开读者不持有密钥。每流限额不是防攻击保证：公开订阅/补全请求可能竞争连接与请求配额；没有全站多流总量限流，上线前需评估公开流量和边缘限额。

## 公开阅读与发布鉴权

新预览不要求 Cloudflare Access、登录 cookie、JWT、服务 token 或用户 ACL，也不读取旧 REQUIRE_ACCESS 开关。所有课程流的阅读是公开的；知道地址即可订阅，课程内容不能视为私密信息。

服务器固定三个配置字段：

- `STREAM_OWNER_ID`：稳定的缓存命名空间，1–128 个 ASCII 字母、数字、下划线或连字符。
- `STREAM_IDS_JSON`：JSON 字符串数组，显式列出允许的 stream ID，最多 128 项，不允许重复或非法 ID。未列出的流返回 404，不自动创建任意 scope；空数组不开放任何流。配置总长度最多 16 KiB。
- `STREAM_PUBLISH_KEY`：只存在于 Worker secret 和获准本地发布进程内存中的共享密钥，格式为 32–256 个 base64url 字符 `[A-Za-z0-9_-]`。格式校验不证明熵足够；实际配置应使用至少 32 个随机字节编码的独立高熵值，不能用口令或这里的测试值。仓库模板中不包含此字段的值。

公开的 `context/events/snapshot-request` 不需要任何凭据。匿名 context 返回 `permissions:{read:true,publish:false}`；SDK 使用正确 Bearer 取得 context 时返回 `publish:true`。`publish/publisher-events/lease` 必须带 `Authorization: Bearer <key>`；不接受 cookie、query、JSON 字段、Access headers 或自报 owner/actor/publisherId 代替它。显式提交错误认证头的公开请求也返回 401，不静默退回匿名。Bearer scheme 不区分大小写，密钥严格区分大小写。

owner/流配置错误返回 503。密钥缺失或格式错误只关闭写端（503），不会关闭已配置流的公开读取；正确配置下缺失/错误 Bearer 返回 401。方法错误 405，跨源 Origin 403。云端凭据请求必须使用 HTTPS，HTTP 仅允许 loopback 以便隔离本地测试。密钥经 SHA-256 固定长度、无提前退出的字节比较验证；源码不声称 JavaScript 运行时提供可证明的恒定时长。

认证成功只生成固定 `shared-publisher` actor；匿名读者为 `public-reader`。scope 始终来自服务端配置，不能由客户端请求头、路径外参数或课程切换 owner。两种 actor 都可以读，只有密钥验证成功才能发布。同一个密钥授权配置中的全部 stream，不提供每人身份、单人撤销或不同 stream 的不同写权限。

Worker 仅通过私有 `STREAM_RELAYS.getByName(ownerId + '/' + streamId).fetch(request)` 交给 DO，以便传播流取消。它重建请求头，只保留 Content-Type/Content-Length/Last-Event-ID，并强制写入服务端重建的 `x-turing-internal-stream-grant`；客户端同名头被覆盖，不能提权或改 scope。Authorization/cookie/旧 Access headers 不向 DO 转发。grant、SSE、context 不含密钥或其 hash，DO 不接触发布凭据。不得为 DO 增加无鉴权的公开写入口。密钥更换后每个新请求重新验证；租约/CAS 仍决定获准作者何时可以写，持有密钥不绕过并发控制。

此实现没有创建、读取、保存或配置真实密钥，没有调用账户 API 或部署。启用云端仍需要批准的隔离预览目标、实际 Worker/DO runtime 验收、服务端 owner/允许流配置，以及通过安全流程提供给指定 Worker 和本地发布进程的同一密钥。创建或配置持续访问凭据、部署新云资源及向公开网站上传真实课程都须在具体授权范围内执行。已有 KV 编辑 token 不是本协议的发布密钥。

密钥绝不进入 Vite 变量、静态构建、浏览器、仓库、课程、SSE、缓存、URL、日志或命令行参数。CLI 装载约定见 [发布端说明](course-stream-publisher.md)。源码准备不代表已经执行账户配置或部署。

## 导出与验证

- `worker/stream-protocol.mjs`：STREAM_EVENT、parseStreamPublish、streamCourseRevision、assertStreamJSON、encodeStreamEvent、readStreamBody。
- `worker/stream-relay-core.mjs`：StreamRelayCore、streamJSON。受信 adapter 调用 `core.handle(request, {ownerId,streamId,actorId,expiresAt,read,publish})`；expiresAt 为 UTC 毫秒。每 scope 独立实例，关闭时 dispose。
- `worker/stream-auth.mjs`：createStreamRelayRouter({now?})。未匹配 `/api/streams/` 返回 null，给旧路由继续处理。
- `worker/stream-durable-object.mjs`：CourseStreamRelay，真实 `cloudflare:workers` DurableObject 子类，只经私有 binding 的 fetch 处理请求，读取 Worker 重建的内部 grant。storage 只读写 `retained-course-v1` 一个键（构造时 `blockConcurrencyWhile` 读出）。
- `StreamRelayCore({ store })`：store 为 `{load,save,clear}`；不传则行为与 2026-11-10 之前完全相同（不保留、不重放）。

```sh
node scripts/test-stream-relay.mjs
node scripts/test-stream-relay-retain.mjs
node scripts/test-worker.mjs
node scripts/test-teaching-actions.mjs
# 本地平台验证：使用已安装的 Miniflare，不读取账号配置、不访问外网。
TURING_MINIFLARE_MODULE=/absolute/path/to/miniflare/dist/src/index.js node scripts/test-stream-relay-runtime.mjs
```

Node 核心测试用合成课程和固定的合成测试密钥，覆盖 HTTP/SSE、hash/CAS、单发布者、过期/去重、不重放、scope、原型/敏感字段、字节/连接背压和速率限制，断言不接触 KV。路由测试另覆盖公开读、Bearer 独占写权限、错误/缺失密钥、配置边界、密钥更换、同源检查、禁 URL 凭据、转发前剥离 Authorization 和无密钥泄漏。它不等同于 Cloudflare 已部署验证。

预览模板与 runtime 测试均显式启用 `enable_request_signal`，使 DO 在 HTTP 断开时运行既有 abort 清理；不能仅依赖 source.cancel。配置门禁防止遗漏该 flag，真实平台测试仍使用原始客户端取消路径及默认心跳界限。

runtime 测试用现成 rolldown 打包到隔离临时目录，Miniflare/workerd 只监听 loopback，拒绝外部请求；验证真实 DO binding fetch + HTTP SSE、取消后容量回收、重连和进程重启。普通本地未给安装路径时可明确 SKIP，但 CI 必须实际执行；跳过和 Node 核心测试均不能代替平台门禁。每次验收记录最终候选、当前 runtime 版本、命令及实际结果，正式云端和部署验收由整合任务另行记录。
