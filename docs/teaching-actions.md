# 临时教学动作（teaching-action，v1）

本协议与 `lesson-updated` 分离：后者仍只是“读取最新课程快照”的失效通知；`teaching-action` 只在已应用课程上排队展示语义分镜，不改课程、步骤或图数据，不触发切图。课程正文仍由作者负责。

本文件定义 [框架无关队列](../src/lib/teaching-actions.mjs) 与 [类型](../src/lib/teaching-actions.d.mts)。网络端点、SSE 监听与 UI 播放器由调用方接入；模块自身不创建连接、不读取快照、不管理镜头和动画。

## 事件

SSE 的 event 名必须是 `teaching-action`，data 为一个 JSON 对象：

```json
{
  "schemaVersion": 1,
  "eventId": "example-action-1",
  "sessionId": "example-session",
  "courseRevision": "applied-revision-token",
  "diagramId": "main",
  "frames": [
    {
      "id": "handoff",
      "title": "一次交接",
      "text": "说明输入、动作和结果。",
      "focus": ["sender", "receiver", "message"],
      "anchor": "sender",
      "demo": [{ "edge": "message", "direction": "outbound" }]
    },
    {
      "id": "result",
      "title": "结果",
      "text": "这一景只强调结果，不播放箭头。",
      "focus": ["receiver"],
      "demo": []
    }
  ]
}
```

- `sessionId`、`courseRevision`、`diagramId` 必须与当前**已应用**的课程及手选图完全一致，不能用最新请求或尚未完成的快照替代。revision 是非空、不透明字符串，不排序、不猜测。本地生产者与消费者均使用 GET `/api/session/current` 返回的 `courseRevision`，它是规范化课程内容的 SHA-256，不用 `updatedAt` 代替；直接编辑正文而保留时间戳也会改变 token。未知、旧版、新版和其他会话/图一律拒绝，收到新版动作不等于允许先执行再等快照。
- `eventId` 在当前 scope 内唯一。相同 ID 与相同规范化内容是重复，不再入队；相同 ID 内容不同返回 `event-id-conflict`。JSON 对象键顺序不影响比较，frames、focus、demo 的数组顺序影响比较。
- frame 复用 `LessonFrame` 的 `id/title/text/focus/anchor`。id 在一批内唯一，1–40 个字母、数字、下划线或连字符。title/text 非空，focus 含 1–64 个对象 ID。anchor 可省略；提供时必须是 focus 内的可见节点。
- 每景必须显式给出 `demo: DemoHop[]`，最多 64 项。`[]` 表示无箭头，不继承上一景、不从 focus 猜测路径。重复 hop 与数组顺序保留；`reverse` 为可选布尔值，`direction` 为可选 `outbound/return/both/unknown`。
- 只允许上述字段。拒绝脚本、HTML/CSS 指令、任意操作、课程 mutation 或像素镜头几何字段。title/text 是展示内容，不能作为代码执行或 `innerHTML`；调用方应使用文本或禁用原始 HTML 的安全 Markdown 渲染器。代码示例文字不是可执行指令。
- 一批全部校验通过才接受；不截断、不偷偷删除引用、不部分接受。

`parseTeachingAction(raw)` 接受 JSON 字符串或可 JSON 序列化对象，返回规范化、递归冻结的事件；错误抛出带 `code` 的 Error。它只校验 wire 格式和默认事件上限，不知道已应用版本或实际图。服务端在广播前仍需验证 scope，并对每帧使用当前图的引用校验。

`validateTeachingFrame(frame, selectedDiagramLesson)` 校验真实引用：focus 只能引用本图可见节点、边或具有可见后代的组；anchor 必须为可见节点；demo 只能引用端点可见的本图边。范围、图例以及没有可见后代的组不作为镜头目标。传入已经使用 `diagramLesson` 过滤的当前图，不能传未过滤的多图课程。

## 队列 API

```js
const queue = createTeachingActionQueue({
  getScope: () => appliedScope, // { sessionId, courseRevision, diagramId } 或 null
  validateFrame: (frame, scope) => {
    validateTeachingFrame(frame, getAppliedDiagramLesson(scope.diagramId));
  },
  playFrame: async (frame, { signal }) => {
    // 使用已有镜头、高亮和 flowMotion。所有异步回调都检查 signal。
    // 完成当前帧时 resolve；失败时 reject；signal.abort 时清理镜头回调和运动。
  },
  onChange: state => renderTeachingControls(state),
});

// 仅接 teaching-action 的 data；不要把 lesson-updated 或 open 当作动作。
const result = queue.receive(message.data);
if (result.status === 'rejected') showTeachingError(result.code, result.message);

// 只由用户的“下一景”调用。不是自动循环。
await queue.next();

// 断连立即撤销当前播放和未播动作；快照恢复是另一个系统的职责。
queue.cancel('disconnected');
// 切步、切点、切图、关闭、课程替换也要立即取消。
queue.cancel('scope-changed');
// 卸载时先撤销播放，再由调用方移除自己的 SSE/UI 监听。
queue.stop();
```

`getScope` 与 `validateFrame` 必须同步。`validateFrame` 使用当前已应用图，发现无效引用时抛错。队列在入队前校验整批、在播放前再次校验当前帧。`playFrame` 接收只读帧，返回 Promise；每帧只调用一次。

返回值：

- `receive(raw)`：`{status: 'accepted' | 'duplicate'}` 或 `{status:'rejected', code, message}`。拒绝的批次不占用 ID 或队列空间。
- `next()`：Promise，status 为 `played/done/ignored/cancelled/failed`。`failed` 同时含 code/message。空队列、已停止或正在播放时返回 ignored，不多排一个 Next。done 表示**当前整个队列**已完成，不表示已收到未来所有事件。
- `cancel(reason = 'cancelled')`：立即 abort 当前帧并清空当前及未播动作，保留本 scope 的去重记录。可接收后续新事件。reason 可用 `disconnected/navigation/scope-changed` 等可展示原因。
- `stop()`：永久停止该实例，abort、清空动作与去重状态。重复 stop 无副作用。重新使用需新建实例。
- `getState()`：只读快照 `{status, pendingFrames, busy, current, reason}`。status 为 `idle/ready/playing/done/cancelled/stopped`；pendingFrames 包含当前正在播但未完成的帧。current 为 `{eventId, frameIndex, frameCount, frame}` 或 null，frameIndex 从 0 开始。正常完成后保留最后展示帧；取消或停止后清空。

`onChange` 是观察者，不拥有播放生命周期；观察者不存在或抛错不能阻止停止与清理。播放器仍必须监听 AbortSignal，终止自己的镜头、运动、定时器和回调。队列不会因玩家不响应 abort 而等待其 Promise：Next 可立即返回 cancelled；稍后 resolve/reject 不得推进新动作或产生未处理 rejection。播放器自身的 UI 副作用也必须用 signal 守卫。

## 状态转移与边界

| 操作 | 结果 |
|---|---|
| 接收有效批次 | ready；保持事件、帧、hop 到达顺序，不自动播放 |
| 第一次 Next | 播放第一帧，不跳过第一帧 |
| 播放中再次 Next | ignored，单消费者 |
| 当前帧完成 | ready 或 done；等待下一次手动 Next |
| reduced-motion / 无路径立即完成 | 只完成本帧，不自动排空后续帧 |
| 播放失败 / 引用失效 | cancelled，reason 为 playback-failed / invalid-frame；清空后续动作 |
| 断连 / 导航 / 关闭 / 替换 | abort 当前并取消所有未播动作，显示取消原因 |
| scope 改变 | 清空旧 scope 动作及去重记录，旧异步结果失效 |
| stop / 卸载 | 永久停止；不依赖任何 UI 订阅者存在 |

每次 receive、Next、getState 以及异步完成时都会检查 scope。队列不轮询应用状态，不能凭空观察两次调用之间的变更；调用方必须在 scope 变化或导航时**同步**调用 cancel，不能等动画完成后才通知。否则短暂离开再返回同一 scope 的情况无法检测。不得通过收到动作自动切到别的图。

## 有界性与去重范围

默认上限可在创建队列时通过同名选项配置为正安全整数：

| 选项 | 默认 |
|---|---:|
| maxEventBytes | 65,536 UTF-8 bytes |
| maxFramesPerEvent | 12 |
| maxQueuedFrames | 48 |
| maxQueuedBytes | 262,144 UTF-8 bytes |
| maxSeenEvents | 256 |

事件字节按接收 JSON 的 UTF-8 字节计算，包含空白。queuedBytes 在一批最后一帧完成后释放；部分完成的批次仍占整批字节。帧数量在每帧完成时释放。超限分别返回 `event-too-large`、`queue-full` 或 schema 错误，不静默丢弃。

去重使用有界内存，保留当前 scope 已接受事件的规范化内容。完成或 cancel 不回收 eventId，以免重连重放已撤销动作。容量达到 maxSeenEvents 后拒绝新 ID，返回 `dedupe-full`，不驱逐旧 ID 让它重新播放。去重内存上界由 maxSeenEvents × maxEventBytes 决定；scope 改变或 stop 会清除。拒绝结果应明确展示或记录，不能假装接受。

这不是可靠消息日志：没有持久化、ACK、seq、Last-Event-ID 重放或 exactly-once 保证。重连只恢复后续实时动作，不重建已完成/丢失/取消动作。重建队列实例、切换 scope 或刷新页面会失去去重记录。生产者应为一次新动作生成新的 eventId，不能据此声称跨断连或页面刷新的可靠交付。课程内容收敛仍由快照同步负责。

## 本地接入与部署边界

本地 Node 提供 `POST /api/teaching-action`，正文即上面的事件。`courseRevision` 必须等于只读快照接口返回的内容 token；服务端重读课程，使用同一 helper 验证内容版本、整批格式、图和元素引用后，向已有 `/api/events` 广播。版本不匹配返回 409，格式或引用无效返回 400。202 仅表示已接受瞬态广播，不表示浏览器收到、用户看过或动作完成。此接口不保存事件，不修改 session/current，不调用课程同步。其他会话的失效通知或相同内容快照不打断当前讲解。

本地页面收到事件后显示“实时讲解”，用户点击“开始”和“下一步”逐景播放。镜头、高亮和箭头复用现有画布；讲解正文独立滚动，原步骤、子点和阅读正文不改变。关闭恢复播放前镜头；用户主动导航或操作画布则取消旧动作，尊重新的操作。课程替换、断线、隐藏、卸载均取消未播动作。原 SSE 快照补齐独立运行。

本地后端应仅监听 loopback，不能把这个无鉴权的本地发布接口直接暴露到公网。云端 Worker 及云构建未接入教学动作：`/api/events` 仍为 204，保持现有只读轮询。云端启用前必须另行验证事件源的发布者身份与范围、连接和缓存策略、跨客户端隔离、断线提示、慢消费者边界，以及独立预览到正式的发布门禁。持久化事件、补推和客户端持久缓存仍未实现，不能把这版手动瞬态播放称作无损重连。

## 队列验证

无需安装依赖：

```sh
node scripts/test-teaching-actions.mjs
```

覆盖格式/大小上限、scope 隔离、可见引用、稳定重复与 ID 冲突、整批容量拒绝、人工顺序、busy 重复 Next、无路径立即完成、失败、取消、迟到 resolve/reject、scope 改变、断连清理及无观察者 stop。此测试只证明协议和队列行为；不替代真实 SSE 路由、UI、PC/Pad 相机/运动验收或云端部署验证。

本地接入回归：`node scripts/test-teaching-action-endpoint.mjs` 使用独立合成测试会话和真实 loopback HTTP/SSE，验证拒绝旧内容版本、广播与不写会话。`node scripts/test-teaching-actions-browser.mjs` 使用真实页面、Vite 代理及原生 EventSource，验证手动播放、镜头和阅读恢复、重复、取消、同内容通知、正文独改和断线重连。后者为 Chromium 的 PC/Pad 模拟，页面隐藏是受控 visibilitychange 注入，不代表真机 iPad Safari 已验收。两项均关闭云同步，禁止远端浏览器请求。
