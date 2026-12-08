# turing-draw

**Give AI a whiteboard. What words can't explain, it draws.**

`turing-draw` is the CLI for [Turing](https://turing.cztcode.com/) — an Excalidraw-based interactive canvas that lets your AI agent (OpenClaw, Codex, Claude Code, and others) break down complex codebases, papers, protocols, or workflows into step-by-step hand-drawn diagrams in your local browser.

- Website: <https://turing.cztcode.com/>
- Live demo: <https://demo.turing.cztcode.com/>
- Source: <https://github.com/turing-draw/turing>

## Install

Requires Node.js 22 or newer.

```sh
npm i -g turing-draw
```

## Use with your AI agent

Paste this prompt into OpenClaw, Codex, or Claude Code:

> Use Turing to explain how this project runs using one concrete input. First install `npm i -g turing-draw` if needed, then run `turing guide`. Trace the key handoffs and one condition that changes the outcome, validate with `turing validate --strict`, draw it with `turing draw`, open the diagram to check readability, and send me the link.

## Commands

```sh
turing guide                                  # Compact breakdown rules, layout budget, and workflow
turing guide --example                        # 2-diagram, 15-node, 3-step reference JSON
turing guide --schema                         # Full Lesson DSL schema & constraints
turing validate ./diagram.json --strict       # Validate schema, links, and authoring diagnostics
turing draw ./diagram.json --id my-topic      # Start local server (127.0.0.1), push diagram, print URL
turing draw ./diagram.json --id my-topic --watch  # Live-update browser on every file edit
turing list                                   # List saved local diagrams
turing status                                 # Check local server status
turing stop                                   # Stop the local background server
```

Local preview runs strictly on `127.0.0.1`. Your diagrams stay on your machine (`~/.turing/`).

## License

MIT — built on the open-source Excalidraw (MIT).
