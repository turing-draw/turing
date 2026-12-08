# 本地作者推送与浏览器保存

画板的推送模式是独立的 `stream` 应用。作者或 AI 决定原始内容存在文件、Git 还是其他位置；网站不管理这个来源。作者使用 HTTP 上传全量、增量和瞬态讲解，浏览器通过 SSE 接收。浏览器中验证后的图解是这台设备的最后保存版本；服务器（DO storage）另外保留最后一份完整图解，作者不在线时新读者也能看到（2026-11-10 起）。更新连接是可选增强，断开时照常阅读。

## 本地启动

```sh
# 独立回环入口，没有旧课程存储、watcher 或 AI/provider 模块。
PORT=8788 npm run server:stream
# 另一个终端：显式指定本线端口，避免占用其他工作。
BACKEND_PORT=8788 VITE_TURING_MODE=stream VITE_PORT=5188 npm run dev -- --port 5188
```

打开 `http://127.0.0.1:5188/?stream=default`。没有任何图解时页面显示「暂时没有图解」，没有默认内容或旧 KV 回退。该本地入口只允许回环 socket 与严格的 localhost/127.0.0.1/[::1] Host，浏览器 Origin 必须相同；不应用反向代理公开此无云端身份验证的入口。已有通用后端仍可用 `TURING_STREAM_LOCAL=1` 显式打开同一新路由，但新使用方式应优先使用独立入口。

`stream` 构建用 `npm run build:stream`，输出 `dist-stream`，不导出图解样本。云端配置和上线说明见 [Workers Builds](workers-builds.md)，协议见 [协议文档](course-stream-protocol.md)。作者 SDK/CLI 的输入边界和完整命令见 [发布端说明](course-stream-publisher.md)。

## 公开阅读与发布权限

云端新流公开阅读，不需要 Cloudflare Access 登录或发布密钥。浏览器只调用公开的 context、events 和 snapshot-request；只有本地作者通过 HTTPS 请求头携带共享 Bearer 密钥才能上传或维持发布控制流。密钥不进入网页、URL、静态构建或课程缓存。服务器配置固定 owner 与允许的 stream，页面参数只能选择允许的 stream，不能切换 owner 或获得发布权限。

## 浏览器状态

- 启动先按上次服务端确认过的 owner（localStorage `turing-stream-owner:<streamId>`，只在 context 验证成功后写入）打开该范围的 IndexedDB 缓存并显示，再取得 context。context 给出别的 owner 时清掉缓存显示并换范围；401/403/无效 context 撤销缓存显示并删掉该记录。客户端、URL、课程正文不能自报 owner。
- 全量和增量先验证课程结构及内容 SHA-256，再在存储事务成功后成为当前版本。存储配额、权限等失败会明确停止接收，不暗中切为临时内存模式。
- 同一内容全量只重新确认版本，不打断阅读或已排队的有效讲解；正文变化取消旧版本的动作，并保留可继续使用的步骤、图和镜头。
- 断线或切到后台停止瞬态动作，保留最后保存的课程。新设备没有可读缓存时，连上服务器即收到 DO 保留的最后一份课程；服务器不会从 KV 或历史日志补出课程。
- 有课程时默认打开当前步（首次为第 1 步）的讲解，「讲解」标签不禁用；状态只用右上角小标记表示（未连接/可能不是最新），不挂阻塞提示。
- 已建立连接额外监听浏览器 `offline/online`。offline 立即取消动作、关闭 SSE、撤销未完成读取并暂停重试，显示 disconnected；online 只触发重新读取 context，仍须验证身份并收到全量才能恢复实时动作。停止或卸载后移除监听，不会被 online 事件重新启用。
- 每次重新连接都重新取得同源 context，并需要一次全量。序号缺口、epoch 改变、错误增量要求全量；202只表示服务器接收了补全请求，浏览器继续有界退避等待真正内容。
- 服务端确认 owner 改变时，立刻清空前一 owner 的显示，再读取新范围。普通断网不改变 owner，保留当前已保存画面。
- 讲解动作不保存、不重放、不自动播放。入队与每次点击开始/下一步都检查截止时间；过期动作不再移动镜头。关闭、导航、换课、断线和后台都会取消待播动作。

已加载页面断线后可继续阅读；页面重新加载时，只要静态页面能打开，即使 context/事件流不可达，也先显示该 owner/stream 的本机缓存。本轮没有安装离线 Service Worker，因此不承诺整个站点在完全断网的冷启动时仍可打开。

## 验证

- `node scripts/test-course-stream-browser.mjs` 使用真实构建、原生 EventSource、IndexedDB 和回环 HTTP 服务；只用合成课程，不访问外网或旧课程 API。
- `STREAM_MATRIX_CASE=pc-dark|pad-landscape-light|pad-landscape-dark|pad-portrait-light|pc-cpu4|pad-cpu4` 选择补充矩阵，`STREAM_OUT` 可保存本地截图。默认包括 PC 亮色与新 Pad 暗色上下文。
- 浏览器验收和本地核心测试不是 Cloudflare DO runtime 或真实云端发布鉴权验证；后两项必须在隔离预览上另外完成。

### 浏览器离线信号回归

2026-11-07 对隔离公开预览的匿名只读观测（候选 a16a73e）：Playwright `context.setOffline(true)` 后 navigator.onLine=false、document.hidden=false，原生 EventSource 20 秒仍为 OPEN，未触发 error，页面保持 awaiting-snapshot；同期 snapshot-request 已失败为 ERR_INTERNET_DISCONNECTED。恢复 online 也没有重新建立原生 SSE。没有使用发布密钥或发送课程。

独立回环 SSE 每 100ms 发送一帧作对照：setOffline 后 1 秒接收计数从 3 增至 13，仍 OPEN；主动销毁服务端 socket 后才触发 error 并转 CONNECTING。因此 setOffline 不能当作“已经切断现有 SSE”的证明，也不能靠加长等待掩盖此区别。连接器显式处理浏览器离线信号；原生网络 error 路径仍保留。

`test-course-stream-connection.mjs` 覆盖离线创建、未完成 context/补全请求/渲染失效、暂停计时器、online 重新鉴权及完整快照、隐藏与 stop 清理。`test-course-stream-browser.mjs` 仍保留服务端关闭 SSE 的断连测试，并另用真实浏览器 offline/online 事件验证保留课程、取消动作、不重试以及恢复最新全量。测试不等于物理断网、真机 Safari 或完全离线冷启动验收。
