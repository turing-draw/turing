<p align="center">
  <a href="https://turing.cztcode.com/">
    <img src="public/favicon.svg" width="68" height="68" alt="图灵 Turing Logo" />
  </a>
</p>

<h1 align="center">图灵 Turing</h1>

<p align="center">
  <strong>给 AI 一块画板，讲不清楚就画出来。</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/turing-draw"><img src="https://img.shields.io/npm/v/turing-draw?color=6965db&label=turing-draw" alt="npm version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
  <a href="https://turing.cztcode.com/"><img src="https://img.shields.io/badge/website-turing.cztcode.com-6965db" alt="官网" /></a>
</p>

<p align="center">
  <a href="https://turing.cztcode.com/">官网</a> ·
  <a href="https://demo.turing.cztcode.com/">在线演示</a> ·
  <a href="https://vllm.turing.cztcode.com/">vLLM 源码拆解示例</a> ·
  <a href="./README.md">English</a>
</p>

<p align="center">
  <a href="https://demo.turing.cztcode.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/preview-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/preview-light.png" />
      <img src="docs/assets/preview-light.png" alt="图灵交互式手绘画板与分步讲解卡片" width="100%" />
    </picture>
  </a>
</p>

---

图灵（Turing）是一块基于 Excalidraw 的交互式讲解画板。当你让 AI 拆解一个代码库、协议、论文或复杂流程时，它不再只输出大段文字，而是生成结构化的手绘图解与分步讲解——自动分组排版、按步骤高亮交接路径、跟随焦点取景，并支持在讲解卡片中点击 `node:` / `term:` 链接直接定位到图上元素。

## 快速开始（配合 AI Agent）

安装 CLI（需要 **Node.js 22+**）：

```sh
npm i -g turing-draw
```

将下面这段提示词直接粘贴给你的 Agent（**OpenClaw、Codex、Claude Code**）：

> 请用图灵（Turing）画图讲清楚这个项目怎么运行。先运行 `npm i -g turing-draw` 安装 CLI，再运行 `turing guide`。用一个具体输入梳理主要步骤和一个会改变画面的条件，过完 `turing validate --strict` 再画出来，打开图看一遍再把链接发给我。

Agent 会梳理交接路径、写出图解 JSON、通过 `turing validate --strict` 检查结构与排版密度，并启动仅监听 `127.0.0.1` 的本地预览服务返回链接。图解数据完全保留在本地（`~/.turing/`）。

### 常用 CLI 命令

```sh
turing guide                                        # 拆解方法、ELK 布局预算与工作流
turing guide --example                              # 双图、15 节点、3 步参考 JSON 示例
turing guide --schema                               # 完整 Lesson DSL 字段与上限规范
turing validate ./diagram.json --strict             # 校验结构、链接与排版质量诊断
turing draw ./diagram.json --id my-topic            # 启动本地 127.0.0.1 服务、推送图解并输出链接
turing draw ./diagram.json --id my-topic --watch    # 监听文件改动，热更新已打开的浏览器标签
turing list                                         # 查看本地已保存的图解列表
turing status                                       # 查看本地后台服务状态
turing stop                                         # 停止本地后台服务
```

## 在线示例

- **[图灵讲图灵（自讲解）](https://demo.turing.cztcode.com/)**（[English](https://demo.turing.cztcode.com/?lang=en)）— 对应仓库内置的 [`src/static/turing-self.json`](src/static/turing-self.json) 与 [`src/static/turing-self.en.json`](src/static/turing-self.en.json)。
- **[vLLM 架构拆解](https://vllm.turing.cztcode.com/)** — 真实多进程 HTTP/SSE 与 ZMQ 调度链路讲解。

## 核心能力

- **多图与分步演示**：支持模块总图与链路细节图切换、方向键逐步/逐子点推进、点框筛选与可点击的 `node:` / `term:` 讲解引用。
- **确定性分组排版**：基于 ELK 的嵌套分组布局（dagre 回退）、正交避障布线（`routeFix`）、连线与标签防重叠，以及贴合焦点避开卡片的自动取景。
- **内置拆解与校验门禁**：`turing guide` 内置 6 条拆解纪律与行宽预算，`turing validate --strict` 在画图前拦截超长 `takeaway`、断链、超宽行与焦点过散。
- **本地优先，可选云端分享**：默认纯本机运行无需账号或密钥；也可按需部署到自己的 Cloudflare Worker + Durable Object 分享实时图解页。

## 本地开发

环境要求：**Node.js 24+** 与 `package.json` 锁定的 `pnpm` 版本（`corepack enable`）。

```sh
pnpm install --frozen-lockfile
pnpm run lint                      # ESLint、Stylelint、UI i18n 与护栏检查
pnpm exec tsc -b                   # TypeScript 7 严格类型检查
VERIFY_PART=unit pnpm run verify   # 单测 + 生产构建 + ELK 浏览器验证
pnpm run build:cli                 # 构建独立 turing-draw CLI 包到 dist-cli/
pnpm run build:stream              # 构建流式预览静态资源到 dist-stream/
```

运行浏览器 E2E 测试需先安装 Chromium（`pnpm exec playwright install chromium`）：

```sh
pnpm run build:cloud && node scripts/e2e/run.mjs <spec ...>
```

开发与测试均不需要任何外部凭据。

## 目录结构

| 目录 | 职责 |
|---|---|
| `cli/` | `turing-draw` CLI 入口、本地单端口守护进程、拆解指南与严格质量校验 |
| `src/` | 前端画板（React + Vite + Excalidraw）、内容校验、ELK 布局与镜头播放器 |
| `worker/` | Cloudflare Worker 与 Durable Object 实时图解流中继 |
| `server/` | 本地 Node HTTP/SSE 中继与布局预计算 Worker |
| `scripts/` | 单测、Playwright E2E 框架、变异测试与构建/发布脚本 |
| `docs/` | 协议规范、写作指南与部署说明 |

## 部署（可选）

如需将实时图解站部署到你自己的 Cloudflare 账户，请阅读 [docs/workers-builds.md](docs/workers-builds.md) 与 [docs/course-stream-protocol.md](docs/course-stream-protocol.md)。仓库配置中的账户与命名空间 ID 均为占位符，请勿提交任何令牌或发布密钥。

## 许可与致谢

本项目代码采用 [MIT 许可](LICENSE)。基于开源白板 [Excalidraw](https://github.com/excalidraw/excalidraw)（MIT）、[elkjs](https://github.com/kieler/elkjs)（EPL-2.0）及内置手写字体（`Excalifont` 与 `Xiaolai`，SIL OFL 1.1），详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

参与贡献：[CONTRIBUTING.md](CONTRIBUTING.md) · 安全反馈：[SECURITY.md](SECURITY.md)
