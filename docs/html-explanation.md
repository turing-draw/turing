# HTML 讲解卡内容规范

步骤 `steps[]` 与子点 `steps[].points[]` 可选填 `html`（自包含 HTML 文档字符串）和 `html_en`（英文文档）。中文用 `html`；界面选英文时优先用非空 `html_en`，未提供时沿用 `html`。现有课程 Markdown 没有英文字段，本功能不改变原正文语言。

每份 HTML 上限 **200 KiB（204800 个 UTF-8 字节）**，中文等字符按实际字节数计算。当前语言文档超限时输出不含正文的控制台警告并显示 Markdown，不改用另一语言的 HTML。缺省、空白或非字符串也显示 Markdown。读盘和推送保留合法字符串原文；大小限制在展示入口执行，旧课程不受影响。

保留步骤的 `narration` / `analysis`、子点的 `text` / `more`，说明同样的事实和操作。HTML 显示时，下方「阅读文字版 / Read text version」可展开 Markdown，供偏好文字或使用辅助技术的读者阅读。HTML 控件使用 `<button>` 等有语义的元素，并提供可读名称。不要把课程事实仅放在动画里。

`POST /api/session/push` 中，整步 HTML 可放在 `narration.html` / `narration.html_en`，也可用顶层 `html` / `html_en`（顶层优先）。子点用 `points[].html` / `html_en`。这些字段不影响既有 `focus`、`demo`、`frames`。

## 离线沙箱与交互

HTML 跑在两层 `srcdoc` iframe 里，两层都是 `sandbox="allow-scripts"`（opaque origin，没有 `allow-same-origin`）：

- **外壳层**（宿主自己的代码，不含作者内容）：CSP `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-src 'none'; base-uri 'none'; form-action 'none'`（作者层的 srcdoc 会继承这条策略并叠加自己的，所以外壳要放行作者层允许的内联脚本、样式和 `data:` / `blob:` 图片）。它只做两件事：在宿主和作者层之间转发 `turing-html` 消息；作者层第二次 load 时卸掉它并告诉宿主。
- **作者层**：作者 HTML 前先注入 CSP 和桥脚本：

```text
default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```

只用内联脚本、内联 CSS、内联 SVG 和 `data:` / `blob:` 图片。不使用外部字体、CDN、fetch、XHR、WebSocket、外部脚本、嵌套 iframe、表单提交或导航。

隔离由浏览器强制，不靠作者自觉：

- 没有 `allow-same-origin`：读不到宿主和外壳的 DOM、cookie、存储。
- 没有 `allow-top-navigation*`：改 `top.location` 抛 SecurityError，宿主页不会被跳走；沙箱里的导航只能作用于自己和子孙，所以也跳不走外壳层（`parent.location` 同样抛错）。
- 没有 `allow-popups` / `allow-forms`：`window.open` 返回 null，表单不能提交。
- 作者层的 CSP 挡住所有 URL 子资源和 HTTP 类连接（fetch、XHR、WebSocket、图片、字体、外部脚本、嵌套 iframe 的外部地址；WebRTC 见下）；两层都 `no-referrer`。
- **作者层自己导航自己**（`location.href=…`、`open(url,'_self')`、`meta refresh`，目标是 http(s)、`data:` 或 `blob:`）：子框架的导航按**父文档**（外壳层）的 `frame-src 'none'` 检查，请求发出前就被拒绝，作者层 CSP 管不到也改不了这条规则。浏览器换上错误页时外壳层会发现第二次 load，卸掉作者层并通知宿主，宿主改显示 Markdown 并打控制台警告。宿主自己也数外壳层的 load，第二次同样回退（纵深防御）。
- **WebRTC**：ICE/STUN 走 UDP，CSP 管不到（Chromium 不认 `webrtc 'block'`，会忽略并警告），沙箱和 Permissions-Policy 也没有对应开关。桥脚本在作者脚本之前删掉作者文档 window 上所有 `RTC*` / `webkitRTC*` 接口，直接写的 `new RTCPeerConnection` 会失败。浏览器测试用本地 UDP 端口充当 STUN 服务器，断言收不到包；去掉这段防护时测试失败。**这只是缓解，不是隔离**：作者另建一个嵌套 `srcdoc` iframe，里面是全新的全局对象，内联脚本照样能连 STUN。测试会把这一路的包数打印出来，但不做断言。
- 宿主 URL 不外露：srcdoc 默认继承宿主页 URL 作为基础 URL，作者脚本用 `document.baseURI` 就能读到 `session`、`stream` 等参数。两层都在 CSP 之前放 `<base href="about:blank">`，嵌套 srcdoc 也会继承这个空白基础 URL；`document.referrer` 因 `no-referrer` 为空。浏览器测试带合成查询参数，断言三层都读不到。
- DNS 预取：作者层加了 `x-dns-prefetch-control: off`，`<link rel=dns-prefetch>` 不会触发查询。
- 普通链接点击被桥 `preventDefault`，不会触发导航。
- 宿主只接受 `event.source` 为外壳层窗口的消息；作者层直接发给 `top` 的消息会被丢弃。

**剩余风险**（这一层的边界，不承诺比它更多）：
- 以上都是在 Chromium（Playwright 自带版本）里实测的。Safari、Firefox 只靠同样的标准行为，没有自动化验收，尤其 WebRTC 的删除和嵌套 frame 的隔离。
- **页面沙箱不能保证零外连**：HTTP(S) 和导航由浏览器强制挡住；WebRTC（UDP）只能缓解，用嵌套 `srcdoc` 就能绕过。所以「离线」的意思是：正常写法的讲解不会、也不能加载任何外部资源，但存心作恶的作者脚本仍可能经 WebRTC 往外发数据。需要严格断网时，得用有出站网络隔离的运行环境，不能只靠页面沙箱。
- 框内能看到的只有作者自己的 HTML 和主题、语言、减少动态这几个设置，没有 cookie、会话或宿主内容，所以就算外连成功，泄露面也只有讲解原文。

这里只承载受审核的课程作者内容，仍请不要写 `location` 跳转或 `meta refresh`：被拦下后读者只会看到 Markdown 文字版。

- `data-node="id"`：点击后定位并高亮当前图中存在的节点、组或边，沿用 Markdown `node:` 入口。未知 ID、其他图的 ID 忽略；一次指定一个 ID。
- `data-term="id"`：点击后打开当前课程 `glossary` 中该 ID 的解释，沿用 Markdown `term:` 弹窗；填术语键，不填显示标题。非法 ID 忽略。两种属性同时出现时优先 `data-node`。
- 外层只接收当前 iframe 发出的 `turing-html` 消息，白名单为 `ready`、`height`、`key`、`node`、`term`、`pointer`（框内按下，宿主据此关闭术语浮层）、`navigated`（外壳层发出），并分别校验载荷；课程作者无需自己发消息。
- 方向键与 Esc 转发到现有讲解快捷键；文本输入、选择框和可编辑区域保留方向键，带修饰键的组合不转发。Esc 先关闭术语浮层，再关闭讲解。
- 桥测量正文高度，外层最多显示视口高度的 70%，超出的内容在 iframe 内滚动。建议正文自然排版，不把整体高度绑定到 `100vh`，避免高度反馈；绝对定位画面应在外层容器明确占位。
- 只运行当前步骤或子点的 HTML。切步、切点、切图、换会话或关闭讲解时销毁旧 iframe；连续阅读中相邻子点保留 Markdown。修改当前 HTML 原文会重建 iframe。
- `?embed=1` 使用同一套沙箱和消息校验。
- 课程流（DO 快照、缓存）的字段白名单已包含 `html` / `html_en`；整份课程仍受 4 MiB 上限约束，HTML 多的课程注意总量。

## 主题、语言与减少动态

初始文档和后续变化均提供：

- `<html data-theme="light|dark" lang="zh|en" data-reduced-motion="true|false">`
- CSS 变量 `--turing-bg`、`--turing-fg`、`--turing-accent`
- `window` 的 `turing-context` 事件，`event.detail` 为 `{theme, locale, reducedMotion}`。

默认样式在减少动态模式下关闭 CSS 动画和过渡。作者的 JS 动画也应读取初始 `document.documentElement.dataset.reducedMotion`，并监听 `turing-context` 停止或恢复。主题、减少动态以及沿用同一份 HTML 的语言变化通过消息更新，不重启脚本；切到不同的 `html_en` 文档时会重建。

## 最小示例

```json
{
  "id": "send",
  "title": "发送消息",
  "text": "[输出](node:output)接收[消息](term:message)。",
  "focus": ["output"],
  "html": "<!doctype html><html><body><p>消息送到哪里？</p><button data-node='output'>定位输出</button><button data-term='message'>解释消息</button></body></html>"
}
```

对应图需包含 `output`，术语表需包含 `message`。完整的合成测试会话见 [html-explanation.json](../scripts/fixtures/html-explanation.json)，标记 `test: true`，不用于线上课程。验证命令：

```sh
node scripts/test-html-explanation.mjs
node scripts/test-html-explanation-browser.mjs
npm run build
npm run test:fast
```

浏览器测试使用独立 Vite 缓存、系统分配的端口和 mock API，不连接真实课程服务；`OUT` 可指定截图目录。测试涵盖 PC 1440×900、Pad 1024×768 / 820×1180、亮暗主题及嵌入模式，不代表真机 Safari 验收。
