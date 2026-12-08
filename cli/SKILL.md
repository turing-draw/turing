---
name: turing-draw
description: >-
  Break down complex codebases, architectures, papers, protocols, or workflows into step-by-step
  hand-drawn Excalidraw diagrams using the Turing CLI (`turing-draw`). Use when the user asks to
  visualize, explain with diagrams, or walk through a complex system in Turing.
---

# Turing Diagram Authoring Skill

Use the `turing` CLI (`npm i -g turing-draw`) to turn real source code or complex systems into clear, verifiable, step-by-step Excalidraw diagrams in the user's local browser.

## Execution Order

1. **Read the compact guide first** (read `--example` when authoring multi-diagram/frames for the first time, `--schema` when checking fields):
   ```sh
   turing guide
   ```
2. **Draft 3–7 plain-text handoff lines from real code BEFORE writing JSON**:
   - Fix one concrete version/commit, input, initial state, and endpoint; name the tracked object(s).
   - For each handoff, record: `who owns what -> under what condition -> hands to whom -> what changed vs what has NOT happened yet [file:line]`.
   - Include at least one real branch condition that changes the outcome and one invariant (queue indices, actual compiler output tree, or observable protocol states).
   - Cite only verified files/lines in the target commit; omit `refs` and mark inferences when unverified.
3. **Keep diagrams compact and scannable**:
   - Default to `direction: "TB"` and `rootDirection: "down"`, with 2–3 top-level `band` rows and short 2–3 node groups in `LR` (aim for <=3 short nodes across an entire band row).
   - Keep node labels to 1–2 short lines (`<=12` CJK or `<=20` ASCII chars/line); keep `takeaway` to `<=12` single-line chars; keep multi-diagram `title` short and set distinct `short`.
   - Mark return/retry edges with `back: true` (keeping true `from → to`). Focus 1–2 adjacent handoffs (2–5 direct nodes) per sub-point or frame.
4. **Validate strictly and fix warnings**:
   ```sh
   turing validate ./diagram.json --strict
   ```
5. **Draw locally, inspect, and iterate**:
   ```sh
   turing draw ./diagram.json --id <topic-slug>
   ```
   Verify the overview and a branch card (visibility, no clipped focus nodes, clickable `node:` / `term:` links) before sending the URL. On follow-ups, edit the same JSON (keeping IDs) and re-run `turing draw ./diagram.json --id <topic-slug>` so open tabs redraw in place.
