<p align="center">
  <a href="https://turing.cztcode.com/">
    <img src="https://raw.githubusercontent.com/turing-draw/turing/main/public/favicon.svg" width="64" height="64" alt="Turing logo" />
  </a>
</p>

<h1 align="center">turing-draw</h1>

<p align="center">
  <strong>Give AI a whiteboard. What words can't explain, it draws.</strong>
</p>

<p align="center">
  <a href="https://turing.cztcode.com/">Website</a> ·
  <a href="https://demo.turing.cztcode.com/?lang=en">Interactive Demo</a> ·
  <a href="https://vllm.turing.cztcode.com/">vLLM Walkthrough</a> ·
  <a href="https://github.com/turing-draw/turing">GitHub</a>
</p>

`turing-draw` is the CLI for [Turing](https://turing.cztcode.com/) — an Excalidraw-based interactive canvas that lets your AI agent (**OpenClaw, Codex, Claude Code**, and others) break down complex codebases, papers, protocols, or workflows into step-by-step hand-drawn diagrams in your local browser.

## Install

Requires **Node.js 22+**.

```sh
npm i -g turing-draw
```

## Use with Your AI Agent

Paste this prompt into OpenClaw, Codex, or Claude Code:

> Use Turing to explain how this project runs using one concrete input. First install `npm i -g turing-draw` if needed, then run `turing guide`. Trace the key handoffs and one condition that changes the outcome, validate with `turing validate --strict`, draw it with `turing draw`, open the diagram to check readability, and send me the link.

## Commands

```sh
turing guide                                        # Breakdown rules, layout budget, and workflow
turing guide --example                              # 2-diagram, 15-node, 3-step reference JSON
turing guide --schema                               # Full Lesson DSL schema & constraints
turing validate ./diagram.json --strict             # Validate schema, links, and authoring diagnostics
turing draw ./diagram.json --id my-topic            # Start local server (127.0.0.1), push diagram, print URL
turing draw ./diagram.json --id my-topic --watch    # Live-update browser on every file edit
turing list                                         # List saved local diagrams
turing status                                       # Check local server status
turing stop                                         # Stop the local background server
```

Local preview runs strictly on `127.0.0.1`. Your diagrams stay on your machine (`~/.turing/`).

## License

MIT — built on the open-source [Excalidraw](https://github.com/excalidraw/excalidraw) (MIT).
