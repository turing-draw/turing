# 图灵 Turing · 会话推送 API（方案 A：边讨论边讲解）

给发布端和作者使用。讲解由发布端核实后推送；图灵 **绝不改写** `narration.text`。

- 在本次任务指定的独立本地环境运行，不绑定某台历史机器。默认后端 `8787`（可用 `PORT` 覆盖），Vite 的 `BACKEND_PORT` 须与之对应；并行任务使用独立检出、端口和测试会话。
- 默认只监听 `127.0.0.1`；保持本机边界，不擅自对外开放。
- 无鉴权（本机可访问）
- **不要读取 `.env*`**，也不要打印环境变量或凭据。
- 旧接口 `/api/lesson`、`/api/chat` 仍可用；本文件描述会话增量推送

## 产品行为

- 每段讲解 = 一步（title + Markdown narration；可选子要点 points 挂在大步骤下）。宽屏在右侧面板切换目录和讲解；窄屏或矮屏用目录抽屉和底部讲解卡片。
- 只读禅模式；←/→ 按钮、↺ 回到第一步；无自动播放
- 高亮 = 直接改 focus 元素自己的样式，不额外加框（每个元素最多一层边框）：默认（样式 A）描边加粗到 4、换亮色，选中后立即常亮；`?sel=fill` 切到样式 B（底色加浓，描边不变）。reduced-motion 时也直接高亮。普通总览焦点覆盖当前图至少 80% 时不强调；其他元素是否调暗由已存偏好（默认开，界面开关已于 2026-11-10 移除）和讲解可见性决定，具体见 [player.ts](../src/lib/player.ts) 与 [main.tsx](../src/main.tsx)，不能从选中样式推断。
- 图可按 `ops` 一小块追加；当前步节点高亮 + 原有渐入动画
- 本地已打开页面通过 SSE `/api/events` 自动同步，无需手动刷新。通知只表示快照可能变化；首次读取前建立订阅，每次 `open`（含重连）都补拉最新快照，不依赖事件历史重放。刷新串行执行，处理中收到的通知合并为一次后续读取；有新通知时旧请求不能再应用。网络/响应体传输失败及 HTTP 408、429、5xx 保留待同步状态，2 秒起步、逐次翻倍至最多 30 秒重试；退避期间的新通知合并到最新读取，成功后重置退避。其他 HTTP 错误、格式/课程校验失败不自动重试，等待新通知、重连或恢复可见。失效结果不作为失败重试。隐藏时暂缓读取并取消快照重试计时器，恢复可见时立即补拉；卸载时清理连接、监听器和全部重试计时器。
- **磁盘直写也会热更**：后端用 `fs.watch` 监听 `RUN_DIR/sessions/`（debounce ~280ms）；发布端直接改该目录下的 `<id>.json` 后会自动 `broadcast('lesson-updated', { reason: "disk", sessionId })`。当前会话仍按内容指纹去重；非当前会话也会通知，固定 `?session=<id>` 的页面按原目标补拉 `/api/session/current?session=<id>`，不会改 current 指针。防抖期间收集所有改动的会话；原子替换和缺少文件名的监听事件也能通知固定页面。一般**不必**再调 API；需要时可 `POST /api/session/reload`。写入可能触发后台云同步，执行前核对授权与配置。
- GPT 聊天仍可用，但不会往 `steps.narration` 写讲解稿

`node scripts/test-session-watch-sse.mjs` 用临时 `RUN_DIR`、合成 `test:true` 会话及真实本地 SSE/HTTP 验证非当前会话磁盘更新、批量写入、原子替换和指针切换，禁用云同步。本地订阅与刷新竞争可用 `node scripts/test-local-events.mjs` 确定性验证；`node scripts/test-local-events-retry-browser.mjs` 覆盖默认/固定会话在唯一通知遇到一次 503 后自行恢复；`node scripts/test-local-events-browser.mjs` 用独立 Vite 端口和合成 `test:true` 会话验证真实页面接线及步骤、子点、手选图和镜头保留，不运行后端。云端仍使用轮询，`/api/events` 返回 204；本地重连补齐不代表云端 SSE 或局部渲染已经完成。

## 存储

以下路径相对于本线显式设置的 `RUN_DIR`；服务端未设置时仍使用历史默认 `~/draw-learn/run`，不要把该默认值用于并行测试。

- 会话：`sessions/<sessionId>.json`（权限 600）
- 当前指针：`current-session.json`
- 快照 PNG：`snapshots/<id>.png`

## 接口

| 方法 | 路径 | 请求体 | 返回 |
|---|---|---|---|
| POST | `/api/session/new` | `{title?,test?}`；隔离测试带 `test: true` | `{ok, sessionId, title, ms}` |
| POST | `/api/session/push` | 见下 | `{ok, sessionId, stepId, lesson, snapshot, ms}` |
| GET | `/api/session/current` | – | `{ok, sessionId, title, lesson, steps, snapshot, updatedAt}` |
| GET | `/api/events` | – | SSE：`lesson-updated`、`ping` |
| POST | `/api/session/reload` | – | 强制从磁盘重读当前会话并广播（可选兜底） |

### `POST /api/session/push`

```json
{
  "narration": { "title": "1 Entrypoints", "text": "讲解原文，不会被改写" },
  "ops": [ { "op": "add", "node": { "id": "entry", "label": "Entrypoints", "shape": "rectangle", "color": "blue", "step": 1 } } ],
  "focus": ["entry"],
  "points": "可选，见下「子要点 points」；也可写在 narration.points",
  "draw": "可选：无 ops 时让 GPT 只生成 ops 的画图指令",
  "source": "学习"
}
```

行为：

1. **有 `ops`**：直接 `applyOps`，再追加一步；`narration.text` 原样写入 `steps[].narration`
   - `narration.text` **支持 Markdown**（段落、加粗、列表、行内代码）；前端用 react-markdown 渲染，**服务端不改写**。
2. **无 `ops` 但有 `draw`**：调用现有 LLM **只生成 ops**（prompt 禁止输出 narration）；失败返回 `{ok:false, error}`
3. **仅 `narration`**：只追加 step，图不变
4. 成功后广播 SSE `lesson-updated`，并更新 snapshot / latest

`ops` 里新增元素的 `step` 会被服务端统一改成「当前新步号」。

### 嵌套分组 `groups[].children`

`children` 可引用**节点 id 或组 id**（混合亦可）。支持至少 3 层，上限 5 层。

- 拒绝引用不存在的 id：`分组 X 的子项不存在：Y`
- 拒绝自己包含自己：`分组 X 不能包含自己`
- 拒绝成环：`分组成环：A → B → A`
- 过深：`分组嵌套过深：X 深度 N（最多 5 层）`
- `update` 的 `patch.children` 同样支持组 id（整课结束时再跑一遍校验）
- 布局自底向上：外层框包住内层完整范围（含内层 padding/label）；越深框越浅、padding 略减
- `focus` / 子要点 `focus` 写组 id → 高亮该组：实线组描边加粗，内层无描边组底色加深一档

### 源码名与位置（可选）

节点和边的 `label` 写中文作用；源码名和位置写 `refs`。旧课程不填也能正常显示。

```json
[
  {"op":"set","lesson":{"sourceRepo":{"owner":"example-org","repo":"workshop","commit":"a1b2c3d"}}},
  {"op":"update","id":"core","patch":{"label":"引擎处理请求","refs":[{"code":"WorkshopDesk","src":"examples/workshop/desk.ts:12"}]}},
  {"op":"update","id":"e_enqueue","patch":{"label":"发送请求","refs":[
    {"code":"send_multipart","src":"examples/workshop/sender.ts:24","side":"发送"},
    {"code":"recv_multipart","src":"examples/workshop/desk.ts:12","side":"接收"}
  ]}}
]
```

- `refs` 最多 6 项。每项 `code` 是不超过 80 个 Unicode 字符的源码名，`src` 可选，`side` 可选 `发送` 或 `接收`；一个位置没有源码名时可将 `code` 写为 `""`。不能含控制字符。
- `src` 为仓库根目录起的相对路径和正行号，最多 200 个 Unicode 字符，例如 `examples/workshop/desk.ts:12`。使用 `/` 分隔，不允许绝对路径、空路径段、`.`、`..`、反斜杠或控制字符。
- 兼容旧的节点/边 `code`（字符串或最多 6 个字符串）和 `src` 字段：读取时生成 `refs`，每个旧源码名生成一项，位置沿用旧 `src`；只有旧 `src` 时生成空源码名的一项。原字段也保留。若同时提供 `refs` 和旧字段，显示 `refs`；旧客户端单独更新 `code` 或 `src` 时重新生成 `refs`。
- `lesson.sourceRepo` 对整个会话生效，未指定时不生成 GitHub 源码链接。它由 GitHub 的 `owner`、`repo` 和 7–40 位十六进制 `commit` 组成；`owner` 最多 39 位，只能包含字母、数字和单个连字符，首尾不能是连字符。`set.lesson.sourceRepo: null` 删除仓库设置。push 的 `add`、`update`、`set` 和完整课程都会严格校验；同一批操作中的非法字段即使随后被更改或删除，也会返回 400，整步不写入。
- 「显示源码名」默认关闭，选择存在浏览器 localStorage。模块图不显示源码引用；链路图源码路径本身打开固定提交的 GitHub 文件与行号，旁边仅有复制图标，没有独立 GitHub 文字入口或 IDE 打开/设置入口。
- 复制按钮复制原始 `路径:行号`；剪贴板不可用或被拒绝时选中文字供手动复制。发送/接收侧多项引用分别跳转和复制。旧课程若链路节点没有 refs，仅沿显式 module 关联显示已有“所属模块源码”，不推测细节行号。

`kind: "note"` 的节点可填 `role: "legend" | "scope" | "note"`。`legend` 的内容放进当前图的图例，`scope` 的内容放在目录中 `step` 对应章节的开头，`note` 仍留在画布上。显式 `role` 优先，未填写时默认 `note`，并兼容旧课程：首行恰好是「图例」按 `legend` 处理，首行以「范围」结尾按 `scope` 处理。其他节点不按此规则迁移。

迁出的说明不参与布局，指向它们的边不显示；课程数据和原文不变。说明支持 Markdown 和换行。推送的 `role` 只接受上述三个值；读取旧数据时忽略非法值。

### 并行标记 `parallel`（可选）

节点和分组可填写 `parallel: {"kind": "pool|loop|thread", "n"?: 正整数, "label"?: 字符串}`。`n` 是不超过 `Number.MAX_SAFE_INTEGER` 的正整数；`label` 为 1–80 个 Unicode 字符，不能全是空白。

```json
[
  {"op":"update","id":"g_media_pool","patch":{"parallel":{"kind":"pool","n":8}}},
  {"op":"update","id":"g_render_pool","patch":{"parallel":{"kind":"pool","label":"renderer_num_workers"}}},
  {"op":"add","node":{"id":"main_thread","label":"主线程","parallel":{"kind":"thread"}}},
  {"op":"update","id":"g_loop","patch":{"parallel":{"kind":"loop"}}}
]
```

- `pool` 显示线程图标和数量徽标；除明确填写 `n: 1` 外，空间允许会在节点后画两层卡边，卡边放不下时只留数量徽标。`n: 8` 显示 `×8`，`n: 1` 显示 `×1`；只给 `label` 时显示 `×label`。同时填写 `n` 和 `label` 时徽标显示 `label`，`n` 仍用于判断是否画卡边。都没填时显示 `×?`。
- `thread` 显示线程图标；`loop` 显示一个带暂停符号和 `await` 的矢量角标，不画环或等待队列。角标避开节点、标题、文字和连线，组内没有空间时移到组外；其他装饰放不下时省略。
- 本地 push 对节点和分组的 `add`、`update` 逐项严格检查；失败返回 HTTP 400，整步不写入。例如 `{"kind":"pool","n":0}` 返回 `{"ok":false,"error":"分组 g_media_pool 的 parallel.n 必须是正整数"}`；`parallel` 对象、`kind` 和 `label` 非法时错误也会注明字段名。云端 Worker 只读，push 返回 405。
- 读取旧磁盘数据时，非法 `parallel` 会被静默丢弃，不写回磁盘。旧课没有任何 `parallel` 字段时，前端会从节点和分组文字推断；只要整课任一张图的节点或分组填写了有效 `parallel`，整课停止推断，只画显式标记。
- 推断默认开启。打开页面时加 `?parallelInfer=0`，或在浏览器执行 `localStorage.setItem('dlParallelInfer', '0')` 后刷新，可关闭推断；恢复默认可移除该参数并执行 `localStorage.removeItem('dlParallelInfer')` 后刷新。显式字段不受这两个开关影响。


### 有序演示 `demo`

步骤和子点均可保存 `demo: [{"edge":"边ID","reverse":true,"direction":"outbound"}]`。push 整步可写顶层 `demo` 或 `narration.demo`，同时给时顶层优先；子点写 `points[].demo`。响应、磁盘与云端导出保留该字段，不能只改重复的顶层 `steps` 而漏改 `lesson.steps`。

- `edge` 必须是现有边 ID；未知边、非数组路径、非法项或非法方向会报错，不降级为自动猜路径。每项只保留有效的 edge、reverse、direction 字段。
- 数组顺序就是交接顺序，允许同边重复。`reverse` 可选布尔值，默认 false；它相对实际箭头折线反向，与 `edge.back` 无关。`direction` 可选 `outbound | return | both | unknown`；显式 demo 缺省为 unknown。函数返回可物理反向但仍属于业务去程。
- `demo: []` 明确禁播。子点不继承整步 demo；仅当当前对象没有 demo 时，才按该对象的 focus 推导：显式当前图边按 focus 顺序去重；否则单节点取直接邻边，多节点取两端均在 focus 的边，组不展开。节点推导使用课程边顺序。图例、范围说明及相关边、其他图的边不播放。
- 2026-11-10 起删除「演示当前取景」：PC/Pad 和 compact 都按当前步/子点的完整选择路径演示，不再按取景裁剪。取景改为讲解正文里的蓝色链接，点击切换画布取景，不自动播放。详情见 [演示状态](step-motion-state.md)，可读性与概览边界见 [章节标准](chapter-standard.md#focus-和边)。 同日稍后连整步/子点演示按钮也删除（见下）。

### 子要点 `points`（可选）

存储位置：`steps[].points`（`steps[].narration` 仍是字符串，不变）。push 时写 `narration.points` 或顶层 `points` 都行（同时给以顶层为准）。

```json
"points": [
  { "id": "sched", "title": "调度器", "text": "**Scheduler** 决定批次（Markdown）", "more": "为什么这样设计，以及例外情况。", "focus": ["sched"] },
  { "id": "edge",  "title": "入口→调度器", "text": "", "focus": ["e_entry_sched"] }
]
```

push 校验（不合格返回 `{ok:false, error}`，整步不写入）：

- `points` 必须是数组，最多 30 个
- `id` 必填，`^[A-Za-z0-9_-]{1,40}$`，同一步内不重复
- `title` 必填非空字符串
- `text` 可选字符串（Markdown），缺省 `""`
- `more` 可选字符串（Markdown）。子点正文下方的「分析」默认展开，使用与正文相同的 Markdown 渲染；空字符串或全空白时不显示入口。
- 兼容旧稿：`text` 中独占一行的 `---补充---` 把正文和分析分开，只识别第一条分隔线，支持行首尾空格及 Windows 换行。若同时提供 `more`，分隔线前仍是正文，分析采用显式 `more`，包括空字符串；旧分隔线后的内容不显示。存储的 `text` 原文不会改写。
- `gist` 可选字符串：子点或本步的一句话要点。新 push 限单行、最多 20 个 Unicode 字符，非法值返回 400；读取旧课程时原样保留已有字符串。笔记视图已于 2026-11-10 删除；2026-11-13 起讲解卡也不再渲染「本步结论」灰框。字段继续保留（协议不变），旧数据照常读取。
- `focus` 可选字符串数组，缺省 `[]`；**不存在的元素 id 会被静默丢掉**（与步骤 focus 一致）
- 不带 points 的步骤显示与以前完全一样

磁盘直写也支持 `steps[].points`，热更照旧；磁盘版是宽松清洗：非法项丢弃、缺 id 补 `p1/p2…`、缺 title 补「第 N 点」、focus 过滤不存在的 id。

前端交互：

- 点大步骤：跳到该步，整步高亮（同以前）
- 点子要点：更新讲解并保持手选图，仅当前图 focus 高亮。PC/Pad 普通点按可读性交接分段，目录重选回到第一段；点大步骤标题回到整步。跨图焦点提示顶部手选，不自动跳图。
- focus 可写节点、分组或连线 id；子要点显式点名连线时，加粗连线自身，其他高亮直接改变元素自身的描边或底色。focus 为空 = 保持整步高亮
- 子要点徽标显示点号（悬停可见「第 N 步 · k」）
- 切换步骤、子点或会话后，分析恢复展开；同一会话中当前子点原地更新时保留开合状态。长内容在卡片内滚动，不改变镜头。
- 方向键 ↓/→：整步 → 第 1 点 → … → 最后一点 → 下一步（整步）；↑/←：第 k 点 → 第 k-1 点 → 第 1 点再按回整步 → 上一步（整步，不跳到其最后一点）
- 方向键 ↓ 跳到下一章的第一个子要点；↑ 从章内返回本章第一个子要点，已在章首时跳到上一章第一个子要点。←/→ 按顺序切换子要点，可跨章，首尾不循环。选中章节标题或模块图入口时，→ 进入本章第一个子要点，← 进入上一章最后一个子要点。没有普通子要点的章节，↑/↓ 停在章节标题，←/→ 会跳过；输入控件聚焦时不拦截方向键。

```bash
curl -s -XPOST $B/api/session/push -H 'content-type: application/json' -d '{
  "narration": {
    "title": "2 调度",
    "text": "整体：请求经调度器分给 worker。",
    "points": [
      {"id":"sched","title":"调度器","text":"**Scheduler** 决定批次。","focus":["sched"]},
      {"id":"edge","title":"入口 → 调度器","text":"请求从入口进来。","focus":["e_entry_sched"]},
      {"id":"workers","title":"Worker","text":"- 执行\n- 回传","focus":["w1","w2"]}
    ]
  },
  "ops": [
    {"op":"add","node":{"id":"sched","label":"Scheduler","shape":"rectangle","color":"violet","step":2}},
    {"op":"add","node":{"id":"w1","label":"Worker 1","shape":"ellipse","color":"green","step":2}},
    {"op":"add","node":{"id":"w2","label":"Worker 2","shape":"ellipse","color":"orange","step":2}},
    {"op":"add","edge":{"id":"e_entry_sched","from":"entry","to":"sched","step":2}},
    {"op":"add","edge":{"id":"e_s_w1","from":"sched","to":"w1","step":2}},
    {"op":"add","edge":{"id":"e_s_w2","from":"sched","to":"w2","step":2}}
  ],
  "focus": ["sched","w1","w2"],
  "source": "学习"
}'
```

### SSE `lesson-updated` payload

```json
{ "sessionId": "...", "stepId": 2, "title": "输入处理", "stepCount": 2, "reason": "push|disk|reload|new" }
```

前端收到后会 `GET /api/session/current` 更新画布与步骤卡；**若当前步号仍合法则保留**，否则夹到合法范围。

## curl（在已确认的本地隔离环境执行）

以下示例会写本地会话和 current 指针。测试应使用独立 `RUN_DIR`，后端进程显式设 `TURING_CLOUD_SYNC=0`；`test: true` 使测试会话跳过云同步/导出，但不能代替环境隔离或外部写入授权。

```bash
B=http://127.0.0.1:8787
# 若本线后端 PORT 不同，先将 B 改为实际端口，不连接其他工作区服务。

# 1. 新开会话
curl -s -XPOST $B/api/session/new -H 'content-type: application/json' \
  -d '{"title":"合成工坊模块图测试","test":true}'

# 2. 推第一步（带 ops）
curl -s -XPOST $B/api/session/push -H 'content-type: application/json' -d '{
  "narration": {
    "title": "1 Entrypoints",
    "text": "请求从 OpenAI 兼容 HTTP / 离线入口进来，是整条链路的起点。"
  },
  "ops": [
    {"op":"add","node":{"id":"entry","label":"Entrypoints","shape":"rectangle","color":"blue","step":1}}
  ],
  "focus": ["entry"],
  "source": "学习"
}' | tee /tmp/dl-sess-p1.json

# 3. 推第二步（再加一块）
curl -s -XPOST $B/api/session/push -H 'content-type: application/json' -d '{
  "narration": {
    "title": "2 输入处理",
    "text": "Tokenizer / 输入处理器把请求变成引擎能调度的内部表示。"
  },
  "ops": [
    {"op":"add","node":{"id":"input","label":"输入处理","shape":"rectangle","color":"violet","step":2}},
    {"op":"add","edge":{"id":"e_entry_input","from":"entry","to":"input","label":"请求","step":2}}
  ],
  "focus": ["input","e_entry_input"],
  "source": "学习"
}' | tee /tmp/dl-sess-p2.json

# 4. 读当前会话
curl -s $B/api/session/current | tee /tmp/dl-sess-cur.json
node -e 'const d=require("/tmp/dl-sess-cur.json");console.log(d.ok,d.sessionId,d.steps&&d.steps.length,d.steps&&d.steps.map(s=>s.title+"|"+s.narration.slice(0,20)))'

# 5. SSE（另开终端，Ctrl+C 结束）
curl -N $B/api/events
```

## 只读预览指定会话（不动 current 指针）

- 页面：`http://127.0.0.1:5180/?session=<sessionId>`，只读显示该会话；后端 current-session 指针不变。
- 接口：`GET /api/session/current?session=<sessionId>`（id 须匹配 `^[\w-]{1,80}$`，只读）。
- 用途：测试会话验证、截图，不影响正在推送的会话。

## 布局（2026-11-03 起：ELK 按组聚类）

- flow 布局改用 elkjs layered，按分组自底向上递归：每个组内部单独排，子组当定尺寸块参与上层排布 → 兄弟组不重叠、外框必包内框、组标题有独立顶带。
- 跨组连线在每级祖先组内连到边界再出组，由 ELK 正交布线，基本不穿无关组。
- 默认从上到下（`TB`）；层次按边的方向排列，同层孩子按 step 和数组顺序排列。
- `diagrams[].direction` 可覆盖课程方向，`groups[].direction` 可覆盖该组内部方向。可选值为 `TB`（上到下）、`LR`（左到右）、`BT`（下到上）、`RL`（右到左）。不指定时，组用所在图的方向，图用 `lesson.direction`，课程也没写时用 `TB`。
- 顶层组默认按最早 step 从上到下排列。设置 `lesson.rootDirection: "right"` 可让顶层组横向排列；无组的旧课程显式写 `right` 时，根节点也横向排列。图上显式指定方向时，根节点跟随图方向。
- 节点长文字只在显示层软换行（约 360px/20px 字号），**数据不变**；作者不必手动加 `\n`。
- 布局确定：同样的 nodes/edges/groups 得到同样的坐标。增量推送时旧节点可能有位移（分组长大会推开别的块）。
- sequence 布局不变；没有 groups 时整图用一层 ELK。ELK 失败时回退旧 dagre。
- 给作者的建议：把相关节点放进组（组 = 一块区域）；注释类长文本节点尽量挂在它解释的组里，而不是顶层。

方向示例：

```json
{
  "direction": "TB",
  "diagrams": [
    {"id":"module","title":"模块图"},
    {"id":"flow","title":"链路图","direction":"LR"}
  ],
  "groups": [
    {"id":"request","diagram":"module","children":["entry","handler"],"step":1,"direction":"LR"}
  ]
}
```

模块图默认从上到下，其中 `request` 组从左到右；链路图从左到右。方向字段非法时会报出图或组的 id、允许值和收到的值。

### 样式：边 / 分组的线型与颜色（2026-11-03 起，可选）

- 颜色枚举（与节点同一套）：`blue` `violet` `green` `yellow` `red` `gray`
- 线型枚举：`solid` `dashed` `dotted`
- 边 `edges[]`：`style`（默认 solid）、`color`（默认灰 #64748b；标签同色）
- 分组 `groups[]`：`color`（边框+标题着色、浅色底）、`style`（边框线型，默认 solid）、`band`（0–99 整数，`rootDirection` 缺省或为 `"down"` 时有用：同 band 的无依赖顶层组可以同行）
- 前端按语义重映射（旧数据也适用，`window.__dlRawLines=true` 可临时看连线的原始线型）：
  - 连线：只有 **红色 + 非 solid** 画虚线（表示跨进程消息），其余一律实线
  - 组：solid（或不写）= 外层模块/进程框，保留一个实线框；dashed/dotted = 内层分组（线程、线程池、通道），不画描边，只画淡底色块 + 左上小标题；嵌套越深底色略深（每层 8%）
  - 只包一个节点的组拍平：不画组块，组名作为小标签显示在节点上方，布局不变
- 建议约定：进程/模块组用 solid；跨进程连线用红色非实线；按模块分色
- 校验错误示例：`边 e 的 style 只能是 solid / dashed / dotted（收到 "dash"）`、`分组 g 的 band 必须是 0–99 的整数（收到 -1）`

### 总图在上、细节图在下：`rootDirection`（可选）

- `lesson.rootDirection`：`"down"`（默认，顶层组按顺序纵向排列）或 `"right"`（顶层组横向排列）。未填写该字段的旧课程也采用默认纵向排列。
- down 模式下可用 `band` 分行，同 band 的无依赖顶层组同行；未指定 band 时，顶层组按最早 step 顺序纵向排列。组间依赖与 band 顺序冲突时，按边的方向排列。
- push 里用 op 设置：`{"op":"set","lesson":{"rootDirection":"right"}}`；`"rootDirection":null` 恢复默认。`set.lesson` 允许 `rootDirection` 和 `legend`。
- 非法值：`rootDirection 只能是 right / down（收到 "up"）`

示例：

```json
{"narration":{"title":"细节 1：请求进入","text":"…"},
 "ops":[
  {"op":"set","lesson":{"rootDirection":"down"}},
  {"op":"add","group":{"id":"g_detail1","label":"【细节图】请求进入","children":["d1_0","d1_1"],"color":"violet","style":"dashed","band":1}},
  {"op":"add","edge":{"id":"x1","from":"ov_x","to":"d1_0","label":"展开","style":"dashed","color":"violet"}}],
 "focus":["g_detail1"]}
```

### 直接写盘的校验

直接改 `run/sessions/<id>.json` 也会被 watcher 校验；不合法时前端保留上一版，后端日志写 `[session-watch] 会话 X 校验失败（前端保留上一版）：…`，`GET /api/session/current` 返回 `lessonError` 字段。写完请 GET 一次确认 `lessonError` 为空。

### 画布点击 → 讲解（前端行为）

- 点节点 / 边（线或标签）/ 组（只认边框附近 8px 或组标题，组内空白不算）：跳到对应步或子要点并高亮，在右侧面板或 compact 底部卡片中显示讲解。
- 反查顺序：子要点 `focus` → 步骤 `focus` → 元素的 `step`（引入步）。多处命中时子要点优先、再按步号/点序最早；其余以 chip 列出可切换
- 镜头不缩放；被点元素在可视区内就不动，出屏才平移
- 宽屏讲解放在右侧面板内，不覆盖画布；compact 继续使用底部卡片。位移小于 4px 才算点击。
- 宽屏点空白（包括点无讲解引用的非边元素）只清高亮，保留当前步/子点的讲解与标签，不移动镜头；compact 仍关闭底部卡片。× 和 Esc 行为不变。
- **对数据的要求**：想让某元素点了能跳到某个子要点，就把它写进该子要点的 `focus`；focus 只写组 id 时，点组内节点不会反查到那个子要点（会退到节点自己的 focus/step）
- 子要点编号显示为 `N.k`（第 N 步第 k 点）；画布上的 ① 等建议只当稳定资源编号，边标签写清去向

### 布线修正 + 跳线（2026-11-03 20:00 起，LAYOUT_VERSION rec-elk-v4-route）

- ELK 结果之后跑 `src/lib/routeFix.ts` `fixRoutes`：只挑「压住非端点方块」或「穿过与两端都无关的组」的边，在稀疏正交网格上 A*（长度 + 拐弯 + 交叉 + 共线重叠代价）重布；候选=整条重布 / 只重布出问题那段（保留 ELK 前后缀），取代价小者。其余边保持 ELK 原样。
- 标签：压方块或互压时沿折线找空位。剩余交叉：toSkeleton 用 `addBridges` 在水平段上画小半圆跳线（仅显示）。
- z 序兜底：组 → 连线 → 节点（实心底）→ 连线标签，残留压块的线段被方块盖住（日/夜同）。
- 作者 **不用改数据**；DSL 不变。libavoid-js（LGPL）只做过调研对比，未进代码。
- 指标（改前→改后，公开样例及其他测试图）：线压方块 9/13/13→0/0/0；穿无关组 0/2/2→0；标签压块 0→0；交叉 17/23/23→23/32/32（剩余画跳线）；画布不变；整套布局 <0.9s。

## 查看端 UI（2026-11-04 更新）

- 非 compact 时，右侧面板从窗口顶部 12px 延伸到底部 12px，目录和讲解是同一列（2026-11-10 起，见 decisions.md）：每步一节，节头即目录项，当前项内嵌讲解，整列连续滚动并带动画布；「展开全部」展开每一步。标题、进度、子点切换、图例、展开全部和日夜切换在列顶。
- 点目录行、画布元素、上下步按钮或讲解内的子点会打开对应讲解。按 Esc 从讲解切回目录；点 × 清空讲解并回到目录。收起按钮把整个面板收成小按钮，收起状态存于 localStorage `draw-learn-toc-collapsed`。
- 拖动面板左边缘或用左右方向键调整宽度，默认 360px，范围为 280px 至窗口宽度的 60% 与 720px 中较小值；宽度存于 localStorage `draw-learn-panel-w`。镜头避开面板和收起后的小按钮；拖完不会立即重新适配，下一次跳转使用新宽度。
- compact（窗口宽小于 700px 或高小于 520px）继续使用目录抽屉和底部讲解卡片。

## 与旧接口的关系

- `/api/lesson`、`/api/lesson/edit`、`/api/chat`：一次性生成/改图，GPT 可回复；**不要**用它们写发布端的讲解稿
- `/api/lesson/latest`：任一端点最近一次结果（含 session/push）
- 发布端主路径请用 `/api/session/*`

## 讲解内链接（2026-11-03 20:20 起）

narration、points[].text 和 points[].more 里可写标准 Markdown 链接跳到画布元素：

```
[显示文字](node:<id>)            # id = 节点 / 组 / 边 的 id
[显示文字](node:<id1>,<id2>)     # 多个 id，逗号分隔，不能有空格
```

- 点击：相机移到这些元素，目标元素按当前选中样式立即常亮；不切换当前步骤，讲解继续显示。
- 普通 `http(s)://` 链接不变，新窗口打开。
- 校验（服务端）：
  - **POST /api/session/push**：本次推送这一步的 narration 和每个子点 text、more 里，`node:` 后的每个 id 必须存在于推送后的 nodes/groups/edges；否则 400，不写盘。错误示例：`讲解链接校验失败：第 5 步子点 2（p1_coro）text 的链接「入口协程」引用了不存在的 id：loop2`；`node:` 后为空也报错（`…node: 后没有 id`）。
  - **磁盘直写 / 重载**：不拦截画面，server.log 打 `[session-watch] … 讲解链接有未知 id`；`GET /api/session/current` 返回 `linkErrors: string[]`（全课检查，格式同上）。
- 前端：未知 id 的链接降级为普通文字（不可点）；部分 id 未知时只聚焦已知的那些。
- 链接文字里不要再嵌套 `[]`；id 不能含 `)`、空格。

## 术语解释

`lesson.glossary` 是可选术语表。术语 id 只允许小写字母、数字、`-` 和 `_`；每项的 `title` 和 `md` 都必须是非空字符串，`md` 是 Markdown。讲解、子点和目录导语里用 `[显示文字](term:术语id)` 引用；术语解释里也能使用 `term:` 和 `node:` 链接。

例如，第一次推送时可以把术语表放在请求顶层：

```json
{
  "narration": { "title": "创建进程", "text": "调用 [spawn](term:spawn)。" },
  "glossary": {
    "spawn": { "title": "spawn", "md": "**创建子进程**，再交由操作系统调度。" }
  }
}
```

也可以在 `ops` 里写 `{ "op": "set", "lesson": { "glossary": { ... } } }`。这两种方式都是**整表替换**；追加或修改术语时要带上仍需保留的全部条目。一次 push 只能使用其中一种方式，不传则沿用已有术语表。传 `{}` 可以清空，但仍被引用的术语不能删除。

- push 会检查本步 narration、每个 `points[].text` 的 `term:` 引用。替换术语表时还会检查此前讲解和所有术语解释中的 `term:` 引用。id 不存在、id 格式或条目结构有误时返回 400，错误信息包含对应 id，整步不写盘。
- 引用式 Markdown 链接同样校验；代码块和行内代码里的示例不当作链接。磁盘直写时，未知术语会列在 `linkErrors`；前端把未知术语显示为不可点击的文字。
- 点击术语会打开解释，不切步、不改变高亮或镜头。点外面、按 Esc 或点关闭按钮收起；解释中的 `node:` 链接仍按画布链接的规则定位。

## 步骤 kind / 子点 role（2026-11-03 20:20 起，可选，兼容旧数据）

- `steps[].kind`: `"module"`（界面叫「模块图」）| `"detail"`（界面叫「链路图」）。schema 值不变。push 时写在 `narration.kind` 或顶层 `kind`；其他值 400。缺省按标题推断：含「总图」或「模块图」→ module，否则 detail。
- `points[].role`: `"overview"` | 不填。push 时其他值 400；磁盘数据非法值静默丢弃。缺省时标题含「在总图/模块图里的位置」「总图位置 / 模块图位置」也当 overview（旧数据兼容）。
- 展示：
  - 目录行 = UI 编号（1、2…；子点 1.1、1.2…，overview 点不计号）+ 短标题 + kind 小标签（模块图=蓝，链路图=灰）；module 行左侧有蓝色色条。
  - 标题展示层会去掉旧前缀「总图 ① 」「细节 3 · 」「模块图 2：」「链路图 1 · 」「模块 2：」（原文不改）。建议作者直接写客观短名 + kind，不要把类别塞进标题。
  - role=overview 的点不进普通子点行，显示在该步下方的「◎ 模块图」chip（多个时「模块图 1/2」）；点击才 focus，方向键遍历时跳过它。讲解里显示「N · 模块图位置」。旧标题里的「总图」在界面上一律显示成「模块图」，建议新数据直接写「模块图位置」。

## 高亮时调暗其他部分（已删除，2026-11-10）

- 2026-11-03 起试验的「调暗其他部分」已整体删除：高亮时其他元素保持原透明度，`draw-learn-dim-others` 不再读取。高亮本身不变。纯展示，作者不用改数据。
- 非 compact 的讲解位于右侧面板内，画布可视区扣掉面板或收起按钮的实际占用。

## 边可点 + 线型图例 lesson.legend（2026-11-03 20:40 起）

边可选 `seq: { "n": 1, "dir": "去程" | "回程", "label": "本次交接说明" }`，用于本图主线的交接顺序，与课程步骤号分开。`n` 是正安全整数，`label` 是 1–120 个 Unicode 字符的非空单行字符串；对象只允许这三个字段。push 的 add/update 对每次操作严格校验，`seq: null` 清除；旧数据中的数字序号原样保留，但不参与主线展示。其他无效的 `seq` 会丢弃。序号允许在不同图中独立使用，也允许同一序号对应多条边。

- 悬停边：指针变手 + tooltip「起点 → 终点：label」（无 label 时只有「起点 → 终点」）。
- 点边：讲解顶部显示「线型样例 起点 → 终点」+ label（无 label 显示「这条线没有标注」），下面照常是它所属步/子点的讲解（多处讲到时底部 chip 切换）；没有任何讲解提到它时只显示边信息并高亮这条线。
- **布线**：ELK 跨组边经过组端口时可能长距离兜圈（f8 的 ov_e_mp_zin 有 10 个拐点）。现在长度超过直线距离的 1.8 倍 + 600，或拐点 ≥ 7 的边会用 A* 再算一次，新路线代价低 20% 以上就替换（LAYOUT_VERSION rec-elk-v5-detour）。f8：交叉 32→27，穿方块 0。
- **可选 lesson.legend**：`[{ "style": "solid|dashed|dotted"（缺省 solid）, "color": "blue|violet|green|yellow|red|gray"（可省=默认灰蓝）, "label": "含义（≤80 字）" }]`，最多 20 条。
  - 写法：push 的 ops 里加 `{"op":"set","lesson":{"legend":[...]}}`，传 `null` 删除；非法值 400（报出 `legend[i].style/color/label`）。磁盘数据里的非法条目会被静默丢掉。
  - 展示：左上角可折叠的「图例」（localStorage `draw-learn-legend-open`）只列本图用到的连线和分组样式，拍平的单节点组不计入。视觉相同的条目合并，保留声明的含义和数量；未声明的条目标为「未声明含义」。

## 讲解内容组织（2026-11-03 22:00 起）

- 子点激活时（点目录子点、方向键、点节点映射到子点、点模块图 chip）：讲解显示子点标题和 `point.text`。
  - 顶部有一行小号面包屑「第 N 步 · 步骤标题」，点它回到整步视图。
  - `step.narration` 移到目录的章节行下、子点行前，显示「导语 ▸ / 导语 ▾」。默认折叠，按章节记住本次页面内的开合状态；开合不切步、不移动镜头，正文 Markdown 链接照常可点。
- 整步激活时：讲解显示步骤标题和 `narration`，下面列出子点清单（N.k 标题；overview 点显示为「◎ 模块图」chip），点哪个跳到哪个（效果同目录）。
- 所以 `narration` 只写章节导语，`point.text` 只写子点自己的内容，两者不要重复。
- 2026-11-10 起界面不再有演示按钮（「演示当前子点 / 演示整步」已删除）。`demo` 字段仍保留在协议里，供课程流的讲解动作（teaching frames）播放。

## 连线高亮与图例位置（22:00 起）

- 被点名的连线直接加粗本身（2→4、亮色），不画额外光晕或框。
- 边 label 自动放置时避开组框边线（≥28px）和组标题区。
- 线型图例位于左上的独立悬浮面板，可以收起成小按钮（状态记在 localStorage `draw-learn-legend-open`）。

## 一节课多张图：diagrams

`lesson.diagrams?: {id, title, kind?, direction?}[]`，最多 12 张；id 为 `^[A-Za-z0-9_-]{1,32}$`，全课唯一；title 必填非空且 ≤40 字，**由作者定名**（如「模块图」「链路图」），切换标签和大纲图名标签只原样显示 title，界面不自动拼接「第几节」「范围」之类文字；kind 可为 `module` / `detail`，direction 可覆盖课程方向（见「布局」）。省略或空数组等价于 `[{"id":"main","title":"图"}]`。单图不显示切换器和大纲图名标签，沿用全图常显行为。

```json
"diagrams": [
  {"id":"module","title":"模块图","kind":"module"},
  {"id":"flow","title":"链路图","kind":"detail"}
]
```

### 元素归属、严格推送与磁盘回落

- `node.diagram` 缺省为第一张图；`group.diagram` 缺省为第一个 child 所在图（递归推断），空组取第一张。组的全部 children 必须同图。
- `edge.diagram` 缺省为 from 节点所在图。from/to 必须同图，显式 diagram 必须与端点一致。跨图对应关系用讲解里的 `[对应模块](node:module_node)` 表达。sequence 注释的 lane 也须同图。
- push 对元素、步骤、子点、图例的未知 diagram 严格返回 HTTP 400；错误注明元素 id / 第几步 / 第几个子点及其 id 和未知图 id。跨图边、跨图组也返回 400；失败不提交这步。
- 磁盘读取（GET、reload、watcher）和前端 validate 对未知 diagram 回落到第一张图并 `console.warn`，不写回磁盘。图声明本身非法或回落后仍有跨图边/组等结构错误时，继续沿用 lessonError / 保留上一版画面的机制。
- `legend[]` 的每项可带 `diagram`；缺省对全部图生效。界面按当前图实际使用的连线和分组样式显示图例，未使用的声明不显示。

### 回程边 back（可选）

- `edges[].back: true` 标记回程边（结果交回、失效通知等逆着主流程走的边）。布局时这条边不参与决定上下顺序，画出来箭头仍从 from 指向 to。缺省或 `false` 为普通边；非布尔值 400。
- 主流程从上到下排，回程边若不标，ELK 会把它的终点排到起点下面，打乱模块顺序。例如验收台向登记台发送回执时，应显式标记回程方向。
- 主流程从上到下排，回程边若不标，ELK 会把它的终点排到起点下面，打乱模块顺序。例如验收台向登记台发送回执时，应显式标记回程方向。

### 模块归属 module（可选）

- 节点 `nodes[].module` 和分组 `groups[].module` 可填写另一张图里的节点或分组 id。目标不要求图的 `kind` 一定是 `module`。
- 节点或组自己有 `module` 时用自己的值；否则向上找最近一层有 `module` 的祖先组。元素被多个组引用时，和布局一样沿第一个父组继承。没有归属时不显示标签。删除自己的值后，仍可继承祖先组的归属。
- push 在整批 ops 应用完后检查：目标必须存在，不能是自己，也不能与来源在同一张图。目标可以在同一批后续 op 中创建；失败返回 400，整批不写盘。例如 `节点 fastapi 的 module 指向不存在的 "ov_foo"`。读取磁盘时非法归属静默丢弃，不写回磁盘。
- 有归属的组在标题右侧显示模块标签。节点与所在组的生效归属相同时不重复显示；归属不同时单独显示。标签取目标标题第一行，去掉开头的 `【…】` 前缀，超过 14 个字符时截断并加省略号；颜色来自目标元素的色板。标签不影响布局。
- 悬停标签可看归属；鼠标或触屏点按标签会切到目标所在图并定位、高亮目标，当前步骤和子点不变。

作者只需补充这些字段。例如已有图和元素时，在 push 的 `ops` 中使用实际的 `update.id` / `update.patch` 格式：

```json
[
  {"op":"update","id":"g_render_pool","patch":{"module":"ov_g2a_pool2"}},
  {"op":"update","id":"g_mm_pool","patch":{"module":"ov_g2b_pool3"}},
  {"op":"update","id":"g_media_pool","patch":{"module":"ov_g3_pool1"}},
  {"op":"update","id":"g_core_input","patch":{"module":"ov_t_in"}},
  {"op":"update","id":"g_core_main","patch":{"module":"ov_t_main"}},
  {"op":"update","id":"fastapi","patch":{"module":"ov_http"}},
  {"op":"update","id":"client","patch":{"module":"ov_0client"}}
]
```

新增节点或组时也可在 `add.node` / `add.group` 中填写 `module`。更新时传 `{"op":"update","id":"fastapi","patch":{"module":null}}` 删除该字段。

### 笔记字段（`gist` / `takeaway`）

- 章节可填 `steps[].gist`，子点可填 `steps[].points[].gist`，各为单行、最多 20 个 Unicode 字符。
- 节点、边和分组可填 `takeaway`，各为单行、最多 12 个 Unicode 字符。分组的结论显示在组标题下方。
- push 时章节要点写在顶层 `gist` 或 `narration.gist`，同时填写时顶层优先；子点要点写在对应 `points` 项中。元素结论通过 `add` 或 `update` 的元素字段传入。
- push 对类型、换行和长度严格校验；`null` 或空字符串清除该可选字段。旧课程中的 `gist` 字符串原样保留，非法 `takeaway` 会被忽略，其他内容继续读取。
- 阅读时只显示当前焦点关联的 `takeaway` 结论。本图有 `seq` 时，连线上的圈号和图例里的交接顺序来自边的数据。
- 2026-11-10 按产品要求删除「笔记视图」及其主线、重播、PNG/PDF 导出；字段和校验不变，旧课程照常读取。2026-11-13 起讲解卡不再渲染 `gist` 对应的「本步结论 / Takeaway」灰框（直接访问和嵌入都不显示）；节点、边、组上的 `takeaway` 字段规则不变。

### 步骤与子点的图推断：stepDiagram

共享函数 `stepDiagram(lesson, step, point?)`：point 显式 diagram → point.focus 中第一个存在元素的图 → 整步推断；整步为显式 diagram → step.focus 中第一个存在元素的图 → 该步新增元素（`element.step === step.id`）涉及的图中按 diagrams 声明顺序取第一张 → 第一张图。focus 可包含节点、组或边。

这里的推断只确定讲解的目标图，不授权自动切换当前手选图。目录、子点、正文链接、模块标签和历史返回保持当前图；跨图引用提示读者在顶部手选。模块图不显示源码引用，链路图路径直接打开固定 GitHub 文件/行号，旁边仅保留复制图标。

push 可用顶层 `diagram` 或 `narration.diagram` 指定 step.diagram（同时填写顶层优先）；points 每项可直接写 diagram。通常不必指定，让 focus 推断即可。图的 kind 和步骤 kind 独立。

### 图操作：add / update / remove / move

```json
{"op":"add","diagram":{"id":"flow","title":"链路图","kind":"detail"}}
{"op":"update","diagram":"flow","patch":{"title":"请求链路","kind":"detail","direction":"LR"}}
{"op":"remove","diagram":"flow"}
{"op":"move","ids":["g_request"],"diagram":"flow"}
```

- `add.diagram` 只接受一个图对象，不能同时带 node/edge/group。空课首次 add 建立第一张图；已有内容或步骤的旧课首次 add 会保留隐式 main 并追加新图。
- `update.diagram` 用 **diagram 字段** 区分图操作，元素更新仍用 **id 字段**。两者不能同时出现。图 patch 只允许 title/kind/direction，不能改图 id；组的 `update.patch.direction` 同样可设置方向。
- `remove.diagram` 同样与 `remove.id` 互斥；只允许空图，非空时 400 并列出剩余元素。步骤/子点/图例若仍显式引用被删图，也会触发未知 diagram 校验。删完全部空图后回到隐式 main。
- `move.ids` 为非空节点/组 id 数组，目标图必须存在。组连同所有后代移动，两端均在移动集合中的边跟随。若会造成跨图边，400 列出全部相关边。单独移走组内子元素前，须先通过 update.children 把它从原组移除（可放同一批 ops）；不会自动拆组。
- 整批 ops 在副本上应用并校验，不提交失败批次。元素 update.patch.diagram 也受同图规则约束，整组迁移建议用 move。

### 多图导航、镜头与显示

- 顶部 `.dl-diagram-tabs`：图名标签，module 蓝点、detail 灰点；只有一张图时不渲染。大纲每个步骤行额外显示所属图名。
- Tab / Shift+Tab 下一张/上一张（循环），1–9 直达第 N 张；多图时捕获 Tab，避免 Excalidraw 只读模式把它变成浏览器焦点导航。输入框、选择框、可编辑区和讲解卡内的 Tab 不拦截，讲解卡内可用 Tab 到分析正文及链接。
- Alt+← 或 Backspace 返回上一处。最多保存 50 处 `{diagram, step, point, 镜头}`；讲解链接焦点也随历史还原。历史和每张图的 scrollX/scrollY/zoom 只保存在当前页面内存，不新增 localStorage key；换会话清空。
- 点步骤/子点/模块图 chip、方向键、画布相关讲解 chip 时按 stepDiagram 切图，然后定位、高亮、打开讲解。同图画布点击继续采用出屏才平移；跨图则对准讲解焦点。
- `node:a,b` 不切换讲解步骤，按第一个存在 id 的图切图并定位，其他图的目标不绘制高亮。
- 手动切图还原该图镜头；首次进入按当前可见元素适配总览。手动切图清空临时链接焦点；当前讲解不在该图时，讲解回到这张图上次看过的步和子点（第一次去为第一步），按课程存在 localStorage `draw-learn-diagram-pos:<课程>`（2026-11-10）。当前步的焦点不在该图时不画高亮。
- 与单图一致采用全图模式：每张图始终显示该图全部元素，切步只改高亮，不裁切可见性；图里没有任何元素时显示空状态「这张图还没有内容」。布局始终用该图完整内容，切步不重排。
- 各图独立 ELK + routeFix；布局 key 包含布局版本、图 id 和该图几何内容 hash，改一张图不让其他图重排。会话加载时预建各图 Excalidraw 元素，切换只更新场景。
- `window.__dlDiag = {current, list, lastSwitchMs}`：current 为图 id，list 为 `{id,title,kind?}[]`；lastSwitchMs 从触发切图到同步 updateScene 返回计时，不包含后续镜头动画或浏览器绘制。缓存命中目标 <50ms。

### 拆分测试会话脚本

`RUN_DIR=<临时目录> node scripts/split-diagrams.mjs <GET返回.json> <新sessionId>`。按顶层组创建步的 stepKind 分到 module/flow（默认标题为「模块图」「链路图」，可用 MODULE_TITLE / FLOW_TITLE 覆盖），后代跟随顶层组；游离节点按自身创建步分图。同图边保留，跨图边丢弃，引用被丢弃边的 node: 链接降级为纯文本。step/point 不写 diagram。

输出为 `$RUN_DIR/sessions/<新sessionId>.json`（与服务端一致，权限 600），报告为同目录 `<新sessionId>.split-report.md` 并打印。报告包含每图数量、丢弃边详情、focus 跨图的步骤/子点。不会改 current-session 指针，也不会覆盖已有输出；输入必须为单图。


## 语义分镜 frames

步骤与子点各自支持 `frames: [{id,title,text,focus,anchor?}]`；push 时整步可传顶层 frames 或 narration.frames，子点使用 points[].frames。id 为本选择内唯一的 1–40 字符标识；title、Markdown text 非空；focus 为存在、同图且可视的对象 ID 数组；anchor 为 focus 内的单个可视节点 ID。每组 1–12 景。概览与子点不继承彼此分镜，缺省只做兼容的可读对象定位，空数组报错（与 demo:[] 禁播不同）。每景文字会显示在讲解界面，长线不自动生成中间教学镜头。完整示例、降级边界及验收见 [导航与语义分镜](lessons/pedagogical-navigation.md)。
