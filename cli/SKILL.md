---
name: turing-draw
description: >-
  Break down complex codebases, architectures, papers, protocols, or workflows into step-by-step
  hand-drawn Excalidraw diagrams using the Turing CLI (`turing-draw`). Use when the user asks to
  visualize, explain with diagrams, or walk through a complex system in Turing.
---

# Turing Diagram Authoring Skill

Use the `turing` CLI (installed via `npm i -g turing-draw`) to draw, validate, and live-update interactive step-by-step diagrams in the user's local browser.

## Quick Flow

1. **Ensure the CLI is available** (`turing --version`). If missing, install with `npm i -g turing-draw` (or run via `npx turing-draw`).
2. **Read the authoritative schema & method** when starting a session:
   ```sh
   turing guide
   ```
3. **Break down the material first**:
   - Pick one concrete, representative scenario (a request, command, state transition, or pipeline).
   - Keep node labels short (1–3 lines); use `groups` for process/module boundaries; put detailed explanation in `steps[].narration` / `points[].text` (facts) and `analysis` / `more` (trade-offs & citations).
   - Limit each sub-point's direct `focus` to ~5 nodes/groups plus connecting edges so auto-framing stays legible.
   - Bind prose to canvas objects using `[Label](node:<id>)` and glossary definitions using `[Term](term:<key>)`.
   - Match the user's language (Chinese or English).
4. **Write the Lesson JSON and validate**:
   ```sh
   turing validate ./diagram.json
   ```
   Fix any reported schema, diagram, `node:`, or `term:` link errors before drawing.
5. **Render locally and return the link**:
   ```sh
   turing draw ./diagram.json --id <topic-slug>
   ```
   This starts the local single-port Turing server (`127.0.0.1`, data never leaves the machine) and prints a browser URL such as `http://127.0.0.1:4789/?stream=<topic-slug>`. Send that URL to the user.
6. **Handle follow-up questions in place**:
   - Edit the same JSON file (add/expand nodes, groups, edges, or steps while preserving existing IDs).
   - Re-run `turing draw ./diagram.json --id <topic-slug>` — already-open browser tabs redraw in place over SSE without refreshing.
