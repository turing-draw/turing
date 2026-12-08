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

> Please use Turing to explain things to me with diagrams. First install its CLI with `npm i -g turing-draw`, then run `turing --help` and `turing guide` to learn the commands and diagram format. From now on, when I ask about something complex, break it into boxes and arrows with the `turing` CLI, draw it step by step, and send me the link.

## Commands

```sh
turing guide                                  # Print authoring guide, Lesson DSL schema, and example JSON
turing validate ./diagram.json                # Validate structure, diagrams, node: and term: links
turing draw ./diagram.json --id my-topic      # Start local server (127.0.0.1), push diagram, print URL
turing draw ./diagram.json --id my-topic --watch  # Live-update browser on every file edit
turing list                                   # List saved local diagrams
turing status                                 # Check local server status
turing stop                                   # Stop the local background server
```

Local preview runs strictly on `127.0.0.1`. Your diagrams stay on your machine (`~/.turing/`).

## License

MIT — built on the open-source Excalidraw (MIT).
