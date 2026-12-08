# 浏览器课程版本与缓存

新推流模式的纯状态核心，不替换旧 `/api/session/current` / KV 模式。本地作者或 AI 持有权威课程；浏览器只保存最后完整验证且已提交的版本，不决定文件或 Git 放在哪里，也不从旧 KV 自动搬课。

## 接入边界

- `src/lib/course-cache-schema.mjs`：精简课程校验、只含课程的持久结构、内容 SHA256。
- `src/lib/course-cache.mjs`：真实 IndexedDB 的原子读取/写入，不访问网络。
- `src/lib/course-stream-state.mjs`：全量、增量、缓存恢复和已应用 scope 状态。不解析 SSE、不保存登录态、不执行教学动作。
- 协调层负责已认证 context、连接 epoch/seq、动作 TTL、重连和请求全量。必须先验证 context，才能传入 `{ownerId, streamId}`。不要相信课程消息自行声明的 owner，也不要在登录前猜测上一次用户。

`ownerId` 是认证服务给出的稳定非秘密命名空间，不是 token、email、密码或账户恢复信息。本地应使用独立的明确 local 命名空间。缓存隔离是应用层隔离，不是同源恶意脚本或能访问本机浏览器配置文件的人之间的加密边界。

## 最小 API

```js
const state = createCourseStreamState({ scope: authenticatedScope });
// IndexedDB 默认启用。只有明确指定 cache:null 才使用未保存的临时模式。
const restored = await state.restore();
// restored/unchanged 的 record 可渲染；仍然 needsSnapshot=true。

const result = await state.applySnapshot({
  scope: authenticatedScope,
  courseRevision,
  session: { sessionId, lesson, title }, // title 可省，不能与 lesson.title 不同
}, { isCurrent: () => connectionIsCurrent });

const update = await state.applyDelta({
  scope: authenticatedScope, sessionId, baseRevision, courseRevision,
  patch: { lesson: { steps: nextSteps } },
}, { isCurrent: () => connectionIsCurrent });

state.requireSnapshot('disconnected'); // 或 reconnected / sequence-gap
state.setScope(nextAuthenticatedScope); // 或 null，立即移除旧账号内容
state.stop(); // 卸载；此实例不能重新启用
```

`getState()` 返回只读 `{scope, applied, needsSnapshot, reason, cacheStatus, lastError, stopped}`。`applied` 是 `null` 或 `{format:1, scope, courseRevision, session:{sessionId,title,lesson}}`。记录及所有内部对象递归冻结，不可直接修改。

- `applySnapshot` / `applyDelta`：`{status:'applied'|'unchanged',record}`，或 `{status:'rejected',code}` / `{status:'stale'}`。
- `restore`：`{status:'restored'|'unchanged',record}`，或 `{status:'miss'|'disabled'|'stale'}` / `{status:'corrupt'|'error',code}`。
- `acceptActionScope({scope,sessionId,courseRevision})`：`accepted` 或带 `code` 的 `rejected`。只做已应用课程检查；不能替代连接 live/TTL/epoch/seq、当前图和实际元素引用验证。
- `onChange` 是同步观察者；抛错不会撤销提交或破坏清理。它不能替代 renderer 完成确认。

状态完成提交不表示画布已完成。接入方收到 applied 后仍须等待自己的课程渲染，再开放动作；等待期间也要检查连接/选图/课程 generation。未渲染的未来版本动作不得提前进入现有教学队列。断线、隐藏、切账号、导航和卸载仍须同步取消队列，缓存本身永不保存或重放动作。

## 版本和失败规则

1. 全量只允许精简 `sessionId/title/lesson`。旧响应中的快照图片、布局、steps 副本、网络错误和认证字段不能作为新课程缓存输入。调用方明确提取精简字段，不能直接缓存 HTTP response。
2. 课程使用现有 `validateLesson` 规范化及图引用校验；新入口额外拒绝不在课程字段定义中的字段、秘密字段和原型污染字段。拒绝课程不静默降级成空白课。正文自然语言不扫描，但任何凭据都不应作为课程内容提交。
3. 内容版本是 `SHA256(JSON.stringify(validateLesson(lesson)))`，逐字节匹配 `server/teaching-revision.mjs`。接收和缓存恢复均重新计算，不能只信事件给出的版本。**没有按字典排序 JSON**，不要用另一种 canonical JSON 算法替换这个已有版本合同。
4. `lesson.title` 是唯一权威标题。session.title 省略时补全，显式值必须相同。改名需改 lesson.title，不能用不改变内容 hash 的 title-only patch。
5. patch 是 RFC 7396 的 `title/lesson` 子集：对象递归合并、null 删除、数组整替换；外层 sessionId 只能匹配当前课程，patch 内不能改身份。省略 patch.title 时移除旧派生标题，再从新 lesson.title 补全。整份合并结果仍需通过完整课程和 hash 校验。
6. 只有 `needsSnapshot=false` 且 `baseRevision` 精确等于当前版本时才可用增量。缺口、错误版本或无效课程保留最后好课，置 needsSnapshot，拒绝后续增量/动作直到新全量。重复收到同一增量也不猜测幂等性，按 base 不匹配要求全量。
7. 全量校验后先提交 IndexedDB 单事务，事务 complete 后才升级内存版本；请求 success 不代表提交成功。quota、abort、不可用存储均明确拒绝升级，并保留内存和原缓存版本。调用方可以另行提供显式临时模式，并展示“未保存”，不能自动宣称离线可用。
8. 相同 session 和内容版本的有效全量只清 needsSnapshot，保留原 record 对象，避免相同快照重启镜头或动作。同一 hash 却不同规范化课程对象返回 revision-conflict。
9. `requireSnapshot` 同步使正在进行的网络 apply 失效；`setScope` 另使旧 restore 失效并同步清空显示，A→B→A 也不会接纳旧异步结果。isCurrent 在验证后及存储前后再次检查。已提交但失效的合法课可能留在其原 scope 的缓存，旧 Promise 不能把它恢复成当前网络已同步状态。
10. 缓存读取不会删除损坏记录，也不会覆盖当前已应用课。读取返回 miss/corrupt/error 时显示明确状态，等待新全量修复。网络快照缺失、断线和超时都不能用空值替换已恢复课程。

## 持久边界

默认数据库 `turing-course-cache`，版本 1，object store `courses`。键为 `JSON.stringify([ownerId, streamId])`，避免字符串拼接碰撞。每个 scope 只持有一份课程，没有动作日志、token、密码或布局派生缓存。浏览器清理站点数据或自行逐出存储后会返回 miss，新设备和被清理的设备都由本地再推全量。

`createCourseCache().load(scope)` 返回 hit/miss/corrupt/error；save 返回 saved/error。增量写入使用单事务 compare-and-swap 的 expectedRevision，另一个页面推进缓存后拒绝旧 tab 覆盖，要求全量重新同步。全量的顺序由可信连接 epoch/seq 决定；缓存不自创跨连接时间戳或大小可比较的版本号。

默认 JSON 限制为 4 MiB、64 层深度。打开数据库被其他页面阻塞、超过 3 秒、浏览器禁用存储分别返回 cache-blocked/cache-timeout/cache-unavailable。写入 quota 返回 cache-quota，事务失败返回 cache-io，跨 tab 版本冲突返回 cache-conflict。UI 应显示精简状态，不能把原始课程或认证数据记入错误日志。

## 本线验证

```sh
node scripts/test-course-stream-state.mjs
node scripts/test-course-cache-browser.mjs
node_modules/.bin/tsc --noEmit --incremental false
git diff --check
```

状态测试不使用网络。浏览器测试只起本线随机 loopback HTTP 端口、打包三个新模块，在隔离 Chromium context 和测试数据库内使用合成课程；所有非本线请求被拒绝。覆盖刷新恢复、无快照保留、原子 abort/配额失败、跨账号/stream、双 handle CAS、坏 hash/身份/JSON 和不可用 IndexedDB。配额通过真实事务内注入 QuotaExceededError 确定性验证，不是填满用户磁盘。默认 Playwright Chromium 不存在时可复用已安装的 macOS Chrome，或显式 COURSE_CACHE_CHROME。

这些检查不是真实线上认证、SSE 协调层、整页 UI、离线静态资源 service worker、真机 iPad Safari 或最终集成 verify 的证明。未部署、未写真实课程或 KV。
