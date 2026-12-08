# 图灵 Turing

**图灵是一块画板，用来拆解复杂结构，并按步骤演示。基于 Excalidraw。**
A canvas for breaking down complex structures and walking through them step by step,
built on Excalidraw.

- Demo: <https://demo.turing.cztcode.com/>
- Website: <https://turing.cztcode.com/>

## CLI 快速开始 / CLI Quick Start

Requires Node.js 22+.

```sh
npm i -g turing-draw
turing guide                      # Authoring method, Lesson DSL schema & example JSON
turing validate ./diagram.json    # Validate structure, diagrams, node: and term: links
turing draw ./diagram.json        # Start local 127.0.0.1 viewer + live SSE relay & print URL
```

See [cli/README.md](cli/README.md) and [cli/SKILL.md](cli/SKILL.md) for AI agent integration (OpenClaw, Codex, Claude Code).

## 特性 / Features

- 多张图：模块图 / 链路图切换，分步演示与讲解、子要点、Markdown 与 `node:` 链接定位到图元素。
  Multiple diagrams, step-by-step walkthroughs and explanations, sub-points, Markdown narration with `node:` links to diagram elements.
- ELK 分组布局（dagre 回退）、焦点高亮、连线卡片、可拖动讲解卡、日夜主题，触屏友好。
  Grouped ELK layout with dagre fallback, focus highlights, edge cards, draggable cards, light/dark themes, touch-friendly.
- 共享内容格式（代码里仍叫 `Lesson DSL`）校验内容结构与链接；Node 后端预计算布局。
  A shared content format (`Lesson DSL` in code) validates content structure and links; the Node backend precomputes layouts.
- 本地 SSE 热更新；可选部署到 Cloudflare Workers（只读页面 + 图解流）。
  Live updates over SSE locally; optional Cloudflare Workers deployment (read-only viewer and diagram stream).

## 快速开始 / Quick start

Requirements: Node 24+ and the pnpm version pinned in `packageManager` (`corepack enable`).

```sh
pnpm install --frozen-lockfile
# terminal 1: local backend, mock provider, no cloud sync
TURING_CLOUD_SYNC=0 RUN_DIR=../run LLM_PROVIDER=mock pnpm run server
# terminal 2: viewer
pnpm run dev
```

Open <http://127.0.0.1:5180/>. Content is pushed through the
[session API](docs/session-api.md); `?session=<id>` opens a specific session.

Build a static cloud bundle with the public sample explainer:

```sh
pnpm run build:cloud
```

## 内容格式 / Content format

Content is JSON: `nodes`, `edges`, `groups`, `diagrams` and `steps`
(each step has `narration`, `focus` and optional `points`).
See [`src/static/turing-self.json`](src/static/turing-self.json),
where Turing breaks down its own architecture with diagrams and steps.
Validation lives in [`src/lib/lesson.mjs`](src/lib/lesson.mjs).

## 测试 / Tests

```sh
pnpm run lint
pnpm exec tsc --noEmit -p .
VERIFY_PART=unit pnpm run verify          # unit tests + builds + ELK browser check
pnpm run build:cloud && node scripts/e2e/run.mjs <spec ...>
pnpm run verify                           # everything, including the fast e2e tier
```

Browser tests need Playwright Chromium (`pnpm exec playwright install chromium`).
No credentials are required.

## 部署 / Deployment

Cloudflare Workers configuration lives in `wrangler*.jsonc`; see
[docs/cloud.md](docs/cloud.md) and [docs/workers-builds.md](docs/workers-builds.md).
Account, KV and Durable Object IDs in this repository are placeholders — use
your own. Never commit tokens or publish keys.

## 目录 / Layout

| Path | Purpose |
|---|---|
| `src/` | Viewer (React + Vite), shared content format (`Lesson DSL` in code), layout, rendering |
| `server/` | Local backend: sessions, SSE, AI providers, layout precompute |
| `worker/` | Cloudflare Worker and diagram stream Durable Object |
| `scripts/` | Tests, e2e harness, build, export and deployment tools |
| `docs/` | Design notes and protocol docs |

## 许可 / License

Code: [MIT](LICENSE) © CZT0. Third-party components keep their own licenses —
notably **elkjs (EPL-2.0)** and the bundled fonts (mostly OFL-1.1); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Contributions: see [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).
