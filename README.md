<p align="center">
  <a href="https://turing.cztcode.com/">
    <img src="public/favicon.svg" width="68" height="68" alt="Turing logo" />
  </a>
</p>

<h1 align="center">Turing</h1>

<p align="center">
  <strong>Give AI a whiteboard. What words can't explain, it draws.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/turing-draw"><img src="https://img.shields.io/npm/v/turing-draw?color=6965db&label=turing-draw" alt="npm version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
  <a href="https://turing.cztcode.com/"><img src="https://img.shields.io/badge/website-turing.cztcode.com-6965db" alt="Website" /></a>
</p>

<p align="center">
  <a href="https://turing.cztcode.com/">Website</a> ·
  <a href="https://demo.turing.cztcode.com/?lang=en">Interactive Demo</a> ·
  <a href="https://vllm.turing.cztcode.com/">vLLM Walkthrough</a> ·
  <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://demo.turing.cztcode.com/?lang=en">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/preview-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/preview-light.png" />
      <img src="docs/assets/preview-light.png" alt="Turing interactive Excalidraw canvas with step-by-step narration card" width="100%" />
    </picture>
  </a>
</p>

---

Turing turns an AI agent's explanation of a codebase, protocol, paper, or workflow into an interactive, hand-drawn Excalidraw canvas paired with step-by-step narration. Instead of scrolling through a long wall of text, you step through the structure visually—highlighting each handoff, focusing the camera automatically, and clicking inline `node:` or `term:` links right inside the explanation card.

## Quick Start (with Your AI Agent)

Install the CLI (requires **Node.js 22+**):

```sh
npm i -g turing-draw
```

Paste this prompt into **OpenClaw, Codex, or Claude Code**:

> Use Turing to explain how this project runs using one concrete input. First install `npm i -g turing-draw` if needed, then run `turing guide`. Trace the key handoffs and one condition that changes the outcome, validate with `turing validate --strict`, draw it with `turing draw`, open the diagram to check readability, and send me the link.

The agent drafts the diagram JSON, checks schema/layout quality with `turing validate --strict`, starts a local preview server bound strictly to `127.0.0.1`, and hands you a browser URL. Everything stays local (`~/.turing/`).

### CLI Commands

```sh
turing guide                                        # Breakdown rules, ELK layout budget, and workflow
turing guide --example                              # 2-diagram, 15-node, 3-step reference JSON
turing guide --schema                               # Full Lesson DSL schema and field limits
turing validate ./diagram.json --strict             # Validate schema, links, and layout diagnostics
turing draw ./diagram.json --id my-topic            # Start local 127.0.0.1 server, push diagram, print URL
turing draw ./diagram.json --id my-topic --watch    # Live-update open browser tabs on every file save
turing list                                         # List saved local diagrams
turing status                                       # Check local server status
turing stop                                         # Stop the local background server
```

## Live Examples

- **[Turing Explaining Turing](https://demo.turing.cztcode.com/?lang=en)** ([中文版](https://demo.turing.cztcode.com/)) — Multi-diagram self-explainer bundled from [`src/static/turing-self.en.json`](src/static/turing-self.en.json) / [`src/static/turing-self.json`](src/static/turing-self.json).
- **[vLLM Architecture Walkthrough](https://vllm.turing.cztcode.com/)** — Multi-process HTTP/SSE and ZMQ breakdown streamed live over Cloudflare Durable Objects.

## What's Inside

- **Multi-diagram storytelling**: Switch between high-level module maps and detailed flow diagrams, navigate steps and sub-points with keyboard arrows, and follow clickable `node:` / `term:` references.
- **Deterministic hand-drawn layout**: Hierarchical grouped ELK layout (with dagre fallback), orthogonal edge rerouting (`routeFix`), automatic label overlap avoidance, and focus-aware camera framing.
- **Built-in authoring quality bar**: `turing guide` encodes diagram structure and row-width budgets; `turing validate --strict` catches dropped fields, broken links, wide rows, and unfocused beats before rendering.
- **Local-first with optional Cloudflare deployment**: Runs locally over SSE with zero accounts or cloud keys, or deploys to your own Cloudflare Worker + Durable Object for public shareable live streams.

## Development

Requirements: **Node.js 24+** and the `pnpm` version pinned in `package.json` (`corepack enable`).

```sh
pnpm install --frozen-lockfile
pnpm run lint                      # ESLint, Stylelint, UI i18n, and guardrail checks
pnpm exec tsc -b                   # TypeScript 7 strict type check
VERIFY_PART=unit pnpm run verify   # Unit tests + production build + ELK browser check
pnpm run build:cli                 # Bundle standalone turing-draw CLI package into dist-cli/
pnpm run build:stream              # Build stream viewer assets into dist-stream/
```

For browser E2E tests, install Chromium once (`pnpm exec playwright install chromium`) and run:

```sh
pnpm run build:cloud && node scripts/e2e/run.mjs <spec ...>
```

No external credentials are required for development or tests.

## Repository Layout

| Path | Role |
|---|---|
| `cli/` | `turing-draw` CLI entrypoint, local single-port daemon, authoring guide, and quality linter |
| `src/` | Interactive viewer (React + Vite + Excalidraw), Lesson DSL validation, ELK layout, and camera player |
| `worker/` | Cloudflare Worker & Durable Object live diagram stream relay (`turing-stream-production`) |
| `server/` | Local Node HTTP/SSE relay and layout precomputation worker |
| `scripts/` | Test suites, Playwright E2E harness, mutation checks, and CLI/Worker build scripts |
| `docs/` | Protocol specs, authoring standards, and deployment guides |

## Deployment (Optional)

To host a public live-stream viewer on your own Cloudflare account, see [docs/workers-builds.md](docs/workers-builds.md) and [docs/course-stream-protocol.md](docs/course-stream-protocol.md). Account and namespace IDs in `wrangler*.jsonc` are placeholders—never commit tokens or publish keys.

## License & Acknowledgments

Code is licensed under the [MIT License](LICENSE). Built on open-source [Excalidraw](https://github.com/excalidraw/excalidraw) (MIT), [elkjs](https://github.com/kieler/elkjs) (EPL-2.0), and bundled hand-drawn fonts (`Excalifont` & `Xiaolai`, SIL OFL 1.1). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for full details.

Contributions: [CONTRIBUTING.md](CONTRIBUTING.md) · Security: [SECURITY.md](SECURITY.md)
