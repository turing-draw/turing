# 功能地图（给写测试的人和试用 agent）

写新 e2e 前先看这里。PC/Pad 默认用画布讲解弹框；compact 保留原卡片和目录抽屉。所有 fixture 只在本地回放，不连云端、不需要 secret。

| 功能 | 入口 / 操作 | 选择器 / 钩子 | 代码 | spec |
|---|---|---|---|---|
| 快捷键说明 | 设置 → 快捷键 / Shortcuts（默认收起，点开列表）；只列真实生效的操作，Mac 显示 ⌘，嵌入模式不列滚轮 | `.dl-shortcuts-toggle[aria-expanded]`、`#dl-shortcuts .dl-shortcut[data-key]` | src/main.tsx（ShortcutList）、src/lib/i18n.mjs | settings-shortcuts |
| 界面语言 | 设置 → 语言 / Language → 中文 / English；即时切换，刷新保留；未设置时跟随浏览器首选语言 | `#dl-language-label`、`[role=radio]`、`html[lang]`、`turing.locale` | src/lib/i18n.mjs、src/lib/i18n.tsx、src/main.tsx | ui-i18n、scripts/test-ui-i18n.mjs |
| 讲解弹框 | 默认打开；点节点/热点；点空白或 Esc 关闭；显式导航重开 | `.dl-pr-card[role=dialog][data-step][data-point][data-tag]`（标题行不放上下箭头、无关闭按钮）、`__dlPick.sceneHit` | src/main.tsx、src/lib/canvasPick.ts | popup-reader、select |
| 正文阅读位置 | 正文常驻卡内滚动；按「步:子点:图」记忆，切子点往返、关闭再开都回到上次位置 | `.dl-pr-body` scrollTop、`data-more` 渐隐 | src/main.tsx（lectureScroll、restoreNarrationScroll、markScrollMore） | popup-scroll-restore |
| 连续滑动（桌面/iPad） | 本步子点在卡内竖排成一条，滑过段落边界自动换当前子点（进度、圆点、高亮跟着变）；卡片按本步 focus 并集选位、整步不动，新高亮仍在可见区时不平移画布；手机保持逐个子点 | `.dl-pr-sec[data-point]`、`.dl-pr-sec.on`、`.dl-pr-count` | src/main.tsx（deckRef、onReaderBodyScroll、sectionTop、deckProgTop） | popup-scroll-restore、popup-reader、learning-position |
| 锚点与高亮避让 | 当前动作/frame/point focus；大于画布宽或高 45% 时右下角无尖角 | `.dl-pr-card[data-side][data-oversized]`、`__dlApi`、`__dlViewInsets` | src/lib/popupPosition.ts、src/main.tsx | popup-reader、scripts/test-popup-position.mjs |
| 平移与缩放 | 画布手势逐帧跟随；锚点离屏隐藏，回屏恢复 | `.dl-pr-card` 的 visibility/inert、`__dlApi.getAppState()` | src/main.tsx | popup-reader |
| 缩放控件 | 桌面/平板在左下角，手机（宽 <700 或高 <520，含嵌入）整体在左上角；依次显示「看全图」、−、只读百分比、＋；加减按 1.2 倍缩放（0.1–30），点百分比不重置；嵌入支持时末尾保留全屏按钮，手动缩放后不自动取景；触控目标 ≥44px、抽屉打开时按原规则隐藏，chrome=0 隐藏整栏 | `.dl-zoom .dl-code-toggle`、`.dl-zoom-step`、`.dl-zoom-value`、`.dl-fs-toggle`、`__dlApi.getAppState()` | src/main.tsx、src/style.css、src/lib/i18n.mjs | minimal-ui、mobile-layout、embed、settings-shortcuts、sharp |
| 看全图居中 | 桌面有卡/无卡/重新打开、平板横竖屏、手机横竖屏、embed 与 step=0 总览；从场景折点投影和实际可见控件矩形独立计算，两轴中心偏差 <2% 视口，整图不被控件遮挡；重复点按和改尺寸保持居中 | `.dl-zoom .dl-code-toggle`、`.dl-pr-card`、`.dl-pop`、`.dl-zoom`、`.dl-pr-bar`、`.dl-diagram-tabs`、`.dl-compact-tools` | src/main.tsx（syncViewInsets、fitAll）、scripts/e2e/fit-geometry.mjs | fit-center（phantom-card、top-aligned 两条变异）、mobile-layout、embed |
| 完整正文 | 没有展开按钮：标题下直接是完整 Markdown，最大高度约视口 45%（桌面 ≤440px、iPad ≤400px），卡内滚动、底部渐隐；摘要只给读屏 | `#dl-reader-summary`（视觉隐藏）、`.dl-pr-body[data-more]` | src/main.tsx、src/style.css | popup-reader、point-more |
| 子点分析 | 分析作为普通段落接在正文后面，无标签、不单独成块、无开关（11-11 09:28）；原位更新不移动镜头 | `.dl-pop-body`（`readerText` 合并） | src/lib/lesson.mjs、src/main.tsx | point-more、chapter-navigation |
| 步骤导航 | ←→ 切大步（落到该步第一个子点；筛选中只在相关步骤间走）；↑↓ 在本步普通子点间切换，到头停住、不跨步，不滚动正文；右侧竖排圆点同义；同步内切换正文上下滑入；快捷键不在横条圆点上留焦点轮廓。讲解卡标题行不放上下箭头。 | `.dl-pr-vdots`、`.dl-pr-count`（第 N 步 · 子点 x/y） | src/main.tsx、src/lib/learningNav.mjs | steps-keys、popup-reader、chapter-navigation、popup-toc-mobile |
| 点框筛选（方案 B） | 点框：讲它所在步骤里包含它、focus 最少的子点；≥2 步时横条筛选，左侧胶囊「框名 · N 步 ×」，←→ 只在这几步间走（可跨图），↑↓ 和卡片箭头仍在本步子点间走、筛选保留；×、空白、Esc、点其他步骤退出；1 步直接定位；不在任何步骤只显示标签；无「相关讲解」按钮；点流动虚线先选它指向的框，再点同一条线换到源头的框，之后两端来回切（实线不在流动层、不受影响）；孤立框标签卡不写阅读位置；换会话清空筛选 | `.dl-pr-filter`、`.dl-pr-filter-x`、`.dl-pr-dots.filtered`、`.dl-pr-dot.hit` / `.dim`、`.dl-pr-count`（框名 · k/N · 第 N 步） | src/lib/nodeFilter.mjs、src/main.tsx | node-filter |
| 点线不乱跳 | 当前步含这条边就留在当前步；流动线的笔画和标签都 hop 到框；框的站不含当前步时只选中框、显示胶囊、不换步；再点同一条线在两端间切；只在一步出现且当前步不含它时仍定位到那一步；相邻流动线取最近一条 | `.dl-pr-filter`、`.dl-pr-card[data-step]`、`.dl-edge-flow-hit` | src/main.tsx、src/lib/nodeFilter.mjs、src/lib/canvasPick.ts | line-click-jump |
| 底部胶囊与目录 | 目录入口、步骤点；目录不带编号，选中后关闭 | `.dl-pr-bar`、`.dl-pr-toc-btn`、`.dl-pr-dot[aria-current=step]`、`.dl-pr-toc .dl-toc-row[data-step][data-point]` | src/main.tsx | popup-reader、learning-position |
| 目录长标题 | 打开目录，查看步骤/子点完整换行与缩进 | `.dl-toc-sub .dl-toc-text` | src/style.css | chapter-details、preview-p1 |
| 无障碍 | 非模态 dialog 的 labelledby/describedby；打开不抢焦点，Tab 可进入，关闭后合理还焦；画布可聚焦 | `.canvas-wrap[tabindex="0"]`、`.dl-pr-card`、按钮 focus-visible | src/main.tsx、src/style.css | popup-reader |
| 取景与正文链接 | 点正文里的取景链接；保留子点、镜头和每图位置记忆 | `.dl-view-link[data-frame]`、`.dl-point-frame-text`、`__dlFrames` | src/lib/viewLinks.ts、src/main.tsx | ui-simplify、route-continuation、semantic-overview、authored-course-1440/1024/820、learning-position |
| 取景几何 | 当前段主体完整、标签 ≥12 CSS px；独立投影核对安全区 | `__dlFrames`、`__dlViewInsets`、`__dlApi` | src/lib/player.ts、src/lib/pointFraming.ts | subpoint-framing-*（4 个视口）、framing-context、framing-summary、course-overview-entrances、demo-viewport |
| 实时讲解动作 | 手动开始并逐帧继续；切点/切步/切图/关闭停止并清理运动 | `.dl-teaching`、`__dlMotion.active()`、`__dlMotion.lastFrame()` | src/lib/TeachingActions.tsx、src/lib/flowMotion.ts | scripts/test-teaching-actions-browser.mjs、scripts/test-step-motion.mjs |
| PC/Pad 与 compact 布局 | 1440×900、1180×820、1024×768；390×844 保持可用 | `.dl-pr-card`、`.dl-pr-bar`、`.dl-pop`、`.dl-toc-fab`、`.canvas-wrap` | src/style.css | layout、popup-reader、ch1-mobile |
| 手机正文与画布 | 393×852、360×780、852×393 触摸视口；首屏/铺满完整取景、焦点避让卡片、首段可读、两行标题、44px 控件、抽屉中英/主题切换；大范围焦点优先完整显示，图中对象逐个定位到可读字号 | `.dl-pop-scroll`、`.dl-pop-read`、`.dl-pop-object`、`.dl-focus-menu`、`.dl-compact-tools`、`.dl-toc-language` | src/main.tsx、src/lib/player.ts、src/style.css | mobile-layout、ch1-mobile |
| 高亮框呼吸灯 | 讲解打开时，点中的框/当前步或子点高亮的框边框亮暗循环（1.8s 缓入缓出）；取消选中、关掉讲解即停；减少动态效果时静态加粗；连线流动规则不变 | `.dl-breathe`、`.canvas-wrap[data-breathe]` | src/lib/breathe.ts、src/lib/player.ts（onHighlights）、src/main.tsx、src/style.css | scripts/test-breathe-browser.mjs |
| 暗色 | 右上角「设置」菜单里的夜间模式开关（右上角只放设置和连接状态）；默认跟系统，手动选择保留 | `.theme-toggle`、`html[data-theme]`、Excalidraw appState.theme | src/main.tsx | dark、popup-reader |
| 连接状态 | 四态可点重连；compact 在目录 FAB 左侧，与图选择条不重叠，三种手机尺寸、中英双语验证；抽屉打开隐藏顶部控件，关闭恢复 | `.dl-stream-status`、`.dl-stream-status-mark`、`.dl-stream-slot`、`.dl-compact-tools` | src/main.tsx | scripts/test-stream-status-marker.mjs、scripts/test-course-stream-browser.mjs |
| 术语解释 | 点正文里的术语，Esc/外侧关闭；与讲解弹框共用 `.dl-float`（--float-* 变量：底色、细描边阴影、圆角、标题层级、SVG 关闭、尾巴、夜间配色） | `.dl-term-link[data-term-id]`、`.dl-term-popover.dl-float[data-side]` | src/main.tsx、src/style.css | glossary、scripts/test-glossary.mjs |
| 源码、图例、调暗已删除 | 点带 refs 的节点也没有源码入口，不加图例/调暗 | 无 `.dl-source-card`、`.dl-legend*`、`.dim-toggle` | src/main.tsx | source-removed、ui-simplify、scripts/test-panel-content.mjs |
| 右栏已删除 | 不再支持 reader=panel、三态阅读列、滚动跟随、拖宽、迷你目录 | 无 `.dl-panel`、`.dl-reader`、`.dl-panel-resize`、`.dl-expand-all`、`.dl-toc-mini` | src/main.tsx、src/style.css | popup-reader |
| 说明旁注 | 图例/范围说明不上画布；其他旁注保留 | `__dlApi` | src/lib/noteRole.ts | notes-off-canvas |
| 交接序号 | 看全图查看序号 | `[data-edge-seq]` | src/lib/SequenceLayer.tsx | note-sequence |
| 无课程措辞 | 正文、目录、读屏属性都检查 | 正文/aria-label/title | src/main.tsx | no-course-wording、popup-reader |
| 缩放后清晰与无报错 | 滚轮缩放、完整主路径 | `__dlDirectDraw`、canvas、console/pageerror | scripts/patch-excalidraw-idle.mjs | sharp、console |

辅助操作集中在 `helpers.mjs`：`openCourseToc`/`pickToc` 每次打开目录再选，`waitNarration` 显式进入全文。`harness.mjs` 保留真实鼠标/触摸输入和统一报错收集，可通过 `recordVideo` 录屏。截图与约 15 秒 H.264 视频用 `scripts/shots-popup-reader.mjs`；术语对比图单独使用现有 synthetic glossary fixture，其他截图回放真实正文。

调试钩子：`__dlApi`、`__dlPick`、`__dlDiag`、`__dlFrames`（index/count/label/text/set）、`__dlViewInsets`（实际镜头占位）、`__dlFrameInsets`（稳定取景计划占位）、`__dlDirectDraw`。每个 spec 在 `mutation-cases.mjs` 至少有一条变异。`node scripts/e2e/mutants.mjs --check` 检查映射；实际 kill 验证需运行 `node scripts/e2e/mutants.mjs <功能>`。

删除的 reader-column、reader-modes、panel-resize 专测已移除；unified-panel 的相邻导航/焦点契约迁入 popup-reader 和 steps-keys，compact 交互由 ch1-mobile 保留。正文/分析/Markdown/术语/图模式/取景/实时更新断言继续保留，改为真实的弹框入口。
| 极简界面（11-11） | 左下角图标+tooltip、卡内标题同字号、连线流动虚线（切步时 = focus 显式边 ∪ 两端都在 focus 框里的边，不依赖 demo）、横条无滚动条且最小滚动、箭头在右上角、无关闭按钮、外观分段切换、状态点在左上角 | `[data-tip]`、`.dl-edge-flow-dash`、`[data-edge-flow]`、`.dl-pr-dots`、`.dl-seg`、`.dl-status-slot` | src/main.tsx、src/lib/edgeFlow.ts、src/style.css | minimal-ui |
