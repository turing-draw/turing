export const EXAMPLE_LESSON = {
  title: 'How Turing Paints Cached Diagrams First, Then Applies Live Updates',
  layout: 'flow',
  direction: 'TB',
  rootDirection: 'down',
  sourceRepo: {
    owner: 'turing-draw',
    repo: 'turing',
    commit: 'd3704f6dc2263f2b2a0b7986b372e82025e9d749',
  },
  diagrams: [
    { id: 'module', title: 'Architecture', short: 'Arch', kind: 'module', direction: 'TB' },
    { id: 'flow', title: 'Live update', short: 'Flow', kind: 'detail', direction: 'TB' },
  ],
  groups: [
    {
      id: 'g_mod_relay',
      label: 'Relay Process',
      takeaway: 'Keeps latest',
      children: ['m_relay', 'm_store'],
      color: 'blue',
      style: 'solid',
      band: 1,
      diagram: 'module',
      step: 1,
    },
    {
      id: 'g_mod_browser',
      label: 'Browser Tab',
      takeaway: 'Per-stream',
      children: ['m_viewer', 'm_idb', 'g_mod_render'],
      color: 'violet',
      style: 'solid',
      band: 2,
      diagram: 'module',
      step: 1,
    },
    {
      id: 'g_mod_render',
      label: 'Render Pipeline',
      children: ['m_layout', 'm_canvas'],
      color: 'green',
      style: 'dashed',
      direction: 'LR',
      diagram: 'module',
      step: 1,
    },
    {
      id: 'g_fl_boot',
      label: 'Open stream',
      module: 'm_viewer',
      children: ['f_restore', 'f_ctx', 'f_sse'],
      color: 'blue',
      style: 'solid',
      direction: 'TB',
      band: 1,
      diagram: 'flow',
      step: 1,
    },
    {
      id: 'g_fl_apply',
      label: 'Apply B',
      module: 'm_idb',
      children: ['f_verify', 'f_save', 'f_paint'],
      color: 'green',
      style: 'solid',
      direction: 'LR',
      band: 2,
      diagram: 'flow',
      step: 1,
    },
    {
      id: 'g_fl_fail',
      label: 'Write failure',
      module: 'm_idb',
      children: ['f_quota', 'f_keep_old', 'f_pause'],
      color: 'red',
      style: 'dashed',
      direction: 'LR',
      band: 3,
      diagram: 'flow',
      step: 1,
    },
  ],
  nodes: [
    // Diagram 1: module (6 visual nodes)
    {
      id: 'm_relay',
      label: 'StreamRelayCore\nepoch · seq · SSE',
      shape: 'rectangle',
      color: 'blue',
      diagram: 'module',
      step: 1,
      refs: [{ code: 'replayable', src: 'worker/stream-relay-core.mjs:61' }],
    },
    {
      id: 'm_store',
      label: 'Retained Snapshot\nLast verified rev',
      shape: 'rectangle',
      color: 'blue',
      diagram: 'module',
      step: 1,
      takeaway: 'Offline OK',
      refs: [{ code: 'persist', src: 'worker/stream-relay-core.mjs:44' }],
    },
    {
      id: 'm_viewer',
      label: 'Stream Viewer\ncontext → SSE',
      shape: 'rectangle',
      color: 'violet',
      diagram: 'module',
      step: 1,
      refs: [{ code: 'startCourseStreamViewer', src: 'src/lib/course-stream-viewer.mjs:10' }],
    },
    {
      id: 'm_idb',
      label: 'IndexedDB Cache\n(owner, stream)',
      shape: 'rectangle',
      color: 'violet',
      diagram: 'module',
      step: 1,
      refs: [{ code: 'createCourseCache', src: 'src/lib/course-cache.mjs:10' }],
    },
    {
      id: 'm_layout',
      label: 'ELK Layout\nWorker + fixRoutes',
      shape: 'rectangle',
      color: 'green',
      diagram: 'module',
      step: 1,
      refs: [{ code: 'prepareLayout', src: 'src/lib/groupLayout.ts:109' }],
    },
    {
      id: 'm_canvas',
      label: 'Excalidraw Canvas\ntoSkeleton scene',
      shape: 'rectangle',
      color: 'green',
      diagram: 'module',
      step: 1,
      refs: [{ code: 'toSkeleton', src: 'src/lib/toSkeleton.ts:80' }],
    },

    // Diagram 2: flow (9 visual nodes — concise 2-line labels, true concurrent convergence)
    {
      id: 'f_restore',
      label: 'Restore A\nCached IndexedDB',
      shape: 'rectangle',
      color: 'blue',
      diagram: 'flow',
      step: 1,
      refs: [{ code: 'restoreCache', src: 'src/lib/course-stream-viewer.mjs:66' }],
    },
    {
      id: 'f_ctx',
      label: 'Check scope\nGET /context',
      shape: 'rectangle',
      color: 'blue',
      diagram: 'flow',
      step: 1,
      refs: [{ code: 'startCourseStreamViewer', src: 'src/lib/course-stream-viewer.mjs:85' }],
    },
    {
      id: 'f_sse',
      label: 'Open SSE\nReceive rev B',
      shape: 'rectangle',
      color: 'blue',
      diagram: 'flow',
      step: 1,
      refs: [{ code: 'connectCourseStream', src: 'src/lib/course-stream-connection.mjs:13' }],
    },
    {
      id: 'f_verify',
      label: 'Verify B\nSchema + SHA-256',
      shape: 'rectangle',
      color: 'green',
      diagram: 'flow',
      step: 1,
      refs: [{ code: 'createCourseStreamState', src: 'src/lib/course-stream-state.mjs:35' }],
    },
    {
      id: 'f_save',
      label: 'Store B\nWrite IndexedDB',
      shape: 'rectangle',
      color: 'green',
      diagram: 'flow',
      step: 1,
      refs: [{ code: 'createCourseCache', src: 'src/lib/course-cache.mjs:10' }],
    },
    {
      id: 'f_paint',
      label: 'Paint B\nKeep step & view',
      shape: 'rectangle',
      color: 'green',
      diagram: 'flow',
      step: 1,
      refs: [{ code: 'prepareLayout', src: 'src/lib/groupLayout.ts:109' }],
    },
    {
      id: 'f_quota',
      label: 'Quota error\nBlocked / full',
      shape: 'rectangle',
      color: 'red',
      diagram: 'flow',
      step: 1,
      refs: [{ code: 'connectCourseStream', src: 'src/lib/course-stream-connection.mjs:115' }],
    },
    {
      id: 'f_keep_old',
      label: 'Keep A\nCanvas intact',
      shape: 'rectangle',
      color: 'yellow',
      diagram: 'flow',
      step: 1,
    },
    {
      id: 'f_pause',
      label: 'Pause stream\nstorage-error',
      shape: 'rectangle',
      color: 'red',
      diagram: 'flow',
      step: 1,
      refs: [{ code: 'connectCourseStream', src: 'src/lib/course-stream-connection.mjs:119' }],
    },
  ],
  edges: [
    // Diagram 1: module
    { id: 'me_persist', from: 'm_relay', to: 'm_store', label: 'save / reload', color: 'blue', style: 'solid', diagram: 'module', step: 1 },
    { id: 'me_sub', from: 'm_viewer', to: 'm_relay', label: 'GET context / events', color: 'red', style: 'dashed', diagram: 'module', step: 1, back: true },
    { id: 'me_sse', from: 'm_relay', to: 'm_viewer', label: 'SSE snapshot', color: 'red', style: 'dashed', diagram: 'module', step: 1 },
    { id: 'me_cache', from: 'm_viewer', to: 'm_idb', label: 'read / write rev', color: 'violet', style: 'solid', diagram: 'module', step: 1 },
    { id: 'me_lay', from: 'm_viewer', to: 'm_layout', label: 'verified lesson', color: 'violet', style: 'solid', diagram: 'module', step: 1 },
    { id: 'me_draw', from: 'm_layout', to: 'm_canvas', label: 'boxes & routes', color: 'green', style: 'solid', diagram: 'module', step: 1 },

    // Diagram 2: flow (Restore A and Check scope converge independently into Open SSE)
    { id: 'fe_rest_sse', from: 'f_restore', to: 'f_sse', label: 'cache check done', color: 'blue', style: 'solid', diagram: 'flow', step: 1 },
    { id: 'fe_ctx_sse', from: 'f_ctx', to: 'f_sse', label: 'scope verified', color: 'blue', style: 'solid', diagram: 'flow', step: 1 },
    { id: 'fe_sse_verify', from: 'f_sse', to: 'f_verify', label: 'rev B snapshot', color: 'red', style: 'dashed', diagram: 'flow', step: 1 },
    { id: 'fe_verify_save', from: 'f_verify', to: 'f_save', label: 'hash ok', color: 'green', style: 'solid', diagram: 'flow', step: 1 },
    { id: 'fe_save_paint', from: 'f_save', to: 'f_paint', label: 'persisted', color: 'green', style: 'solid', diagram: 'flow', step: 1 },
    { id: 'fe_save_err', from: 'f_save', to: 'f_quota', label: 'write error', color: 'red', style: 'dashed', diagram: 'flow', step: 1 },
    { id: 'fe_err_keep', from: 'f_quota', to: 'f_keep_old', label: 'abort apply', color: 'red', style: 'solid', diagram: 'flow', step: 1 },
    { id: 'fe_err_pause', from: 'f_keep_old', to: 'f_pause', label: 'emit status', color: 'red', style: 'solid', diagram: 'flow', step: 1 },
    { id: 'fe_retry_ctx', from: 'f_pause', to: 'f_ctx', label: 'manual retry', color: 'yellow', style: 'dashed', diagram: 'flow', step: 1, back: true },
  ],
  glossary: {
    course_revision: {
      title: 'courseRevision',
      md: 'A 256-bit SHA-256 digest (64 hex chars) of the canonicalized `lesson`. Publisher, relay, and browser compute the same digest to verify integrity.',
    },
    scope: {
      title: 'Stream Scope (ownerId, streamId)',
      md: 'The `(ownerId, streamId)` pair confirmed by `GET /context`. IndexedDB isolates cached diagrams per scope; an explicit 401/403 revokes the cached view.',
    },
  },
  steps: [
    {
      id: 1,
      kind: 'module',
      diagram: 'module',
      title: 'Relay retains the latest snapshot while the browser caches per stream',
      narration: 'Scenario (Turing commit `d3704f6`): a returning tab already holds cached `rev A` in IndexedDB while the relay serves newer `rev B`.\n\n- **Relay Process**: [StreamRelayCore](node:m_relay) broadcasts SSE snapshots and keeps the last accepted full diagram in [Retained Snapshot](node:m_store).\n- **Browser Tab**: [Stream Viewer](node:m_viewer) reads and writes [IndexedDB Cache](node:m_idb), then passes verified lessons to [ELK Layout](node:m_layout) and [Excalidraw Canvas](node:m_canvas).',
      analysis: 'Retaining one verified snapshot on both relay and browser avoids empty screens when the publisher exits or the network lags.',
      focus: ['g_mod_relay', 'm_viewer', 'm_idb', 'me_sse', 'me_sub'],
      points: [
        {
          id: 'mod_relay_role',
          title: 'Relay persists one full snapshot so readers work without a live publisher',
          text: '[StreamRelayCore](node:m_relay) saves each accepted snapshot to [Retained Snapshot](node:m_store). When a new browser connects, the relay replays that snapshot even if the publisher is offline.',
          more: 'No revision history or credentials are stored; rolling back simply republishes an older file.',
          focus: ['m_relay', 'm_store', 'me_persist'],
        },
        {
          id: 'mod_browser_role',
          title: 'Browser checks scope, persists to IndexedDB, then renders on a Worker',
          text: '[Stream Viewer](node:m_viewer) verifies [scope](term:scope) with the server, stores [courseRevision](term:course_revision) in [IndexedDB Cache](node:m_idb), and sends the lesson to [ELK Layout](node:m_layout) and [Excalidraw Canvas](node:m_canvas).',
          focus: ['m_viewer', 'm_idb', 'm_layout', 'm_canvas', 'me_cache', 'me_lay', 'me_draw'],
        },
      ],
    },
    {
      id: 2,
      kind: 'detail',
      diagram: 'flow',
      title: 'Cached rev A renders first if valid; rev B paints only after IndexedDB persists it',
      narration: 'Follow one refresh with cached `rev A` and server `rev B`. Startup overlaps local cache restore with scope confirmation, subscribes only after both succeed, and commits `rev B` to IndexedDB before passing it to the renderer.',
      analysis: 'In this path, `rev B` is persisted before being handed to the renderer, separating storage acceptance from canvas drawing.',
      focus: ['g_fl_boot', 'g_fl_apply'],
      points: [
        {
          id: 'fl_overview_pos',
          role: 'overview',
          diagram: 'module',
          title: 'Module Map position: relay-to-browser update handoff',
          text: 'Expands the path from [StreamRelayCore](node:m_relay) through [Stream Viewer](node:m_viewer) into [IndexedDB Cache](node:m_idb) and [ELK Layout](node:m_layout).',
          focus: ['m_relay', 'm_viewer', 'm_idb', 'm_layout', 'me_sse', 'me_cache', 'me_lay'],
        },
        {
          id: 'fl_happy_path',
          title: 'Overlap cache restore with scope check, then verify, persist, and paint rev B',
          text: 'Three beats separate when `rev A` becomes visible, when SSE opens, and when `rev B` replaces `rev A`.',
          focus: ['f_restore', 'f_ctx', 'f_sse', 'f_verify', 'f_save', 'f_paint'],
          frames: [
            {
              id: 'show_cached_a',
              title: 'Paint cached rev A while confirming server scope',
              text: 'When a prior owner is recorded, [Restore A](node:f_restore) offers `rev A` (if valid, same generation, and no newer picture painted) while [Check scope](node:f_ctx) queries `GET /context`. A 401/403 revokes the cached view.',
              focus: ['f_restore', 'f_ctx'],
              anchor: 'f_restore',
            },
            {
              id: 'open_stream_b',
              title: 'Open SSE only after scope and cache restore both finish',
              text: '[Check scope](node:f_ctx) confirms `(ownerId, streamId)` and [Restore A](node:f_restore) completes without storage error; both converge at [Open SSE](node:f_sse) to receive `rev B`.',
              focus: ['f_restore', 'f_ctx', 'f_sse', 'fe_rest_sse', 'fe_ctx_sse'],
              anchor: 'f_sse',
            },
            {
              id: 'persist_paint_b',
              title: 'Verify digest, persist rev B, then redraw in place',
              text: '[Verify B](node:f_verify) validates schema and [courseRevision](term:course_revision), [Store B](node:f_save) commits to IndexedDB, and [Paint B](node:f_paint) redraws without losing step or camera.',
              focus: ['f_verify', 'f_save', 'f_paint', 'fe_verify_save', 'fe_save_paint'],
              anchor: 'f_save',
            },
          ],
        },
      ],
    },
    {
      id: 3,
      kind: 'detail',
      diagram: 'flow',
      title: 'When IndexedDB write fails on quota, Turing keeps rev A and pauses updates',
      narration: 'Change one condition: `rev B` passes validation, but [Store B](node:f_save) fails with quota exhaustion or a blocked database. The viewer aborts applying `rev B` instead of silently running uncached.',
      analysis: 'Not all cache errors pause the stream: `cache-conflict` and `cache-corrupt` trigger a full resync, whereas quota/blocked/timeout surface `storage-error` (`src/lib/course-stream-connection.mjs:115`).',
      focus: ['f_save', 'g_fl_fail', 'fe_save_err'],
      points: [
        {
          id: 'fl_storage_error',
          title: 'Abort applying rev B, keep rev A visible, and surface storage-error',
          text: '[Store B](node:f_save) rejects with [Quota error](node:f_quota), so [Keep A](node:f_keep_old) leaves `rev A` intact on screen and [Pause stream](node:f_pause) stops live updates.',
          focus: ['f_save', 'f_quota', 'f_keep_old', 'f_pause', 'fe_save_err', 'fe_err_keep', 'fe_err_pause'],
        },
        {
          id: 'fl_manual_retry',
          title: 'Manual retry re-enters startup scope check via back edge',
          text: 'Clicking retry sends [Pause stream](node:f_pause) back to [Check scope](node:f_ctx) along [manual retry](node:fe_retry_ctx). Marking that edge `back: true` preserves top-to-bottom stage order.',
          focus: ['f_pause', 'f_ctx', 'fe_retry_ctx'],
        },
      ],
    },
  ],
};

const CORE_PROMPT = `## 1. Six Rules for High-Signal Project Breakdowns

1. **Name one predictable outcome first.** Fix the target version/commit, one concrete input, initial state, and endpoint. Name the tracked object(s) carried through the whole diagram.
2. **Draft 3–7 plain-text handoff lines BEFORE writing JSON.** Each line states: \`who owns what -> under what condition -> hands to whom -> what changed vs what has NOT happened yet [file:line]\`. Distinguish call, accept, persist, and visible-to-reader.
3. **Change one real condition and state an invariant.** Show both the main path and a branch that changes the outcome (hit vs miss, valid vs error). Give concrete state: indices for queues, actual output tree for compilers, observable states on both sides for protocols.
4. **One question per diagram; every arrow = a real handoff.** Express ownership with \`groups\`, concurrent startup with converging edges, and array/table indices in cards or a dedicated mini-panel — never invent fake edges for layout or partition borders.
5. **Cite only verified code.** Pin \`sourceRepo: { owner, repo, commit }\` and \`refs: [{ code, src: "rel/path:line" }]\` to files that exist in that exact commit. If unverified, omit \`refs\` and label inferences explicitly — never fabricate placeholder SHAs or paths.
6. **Validate strictly, then inspect the real screen.** Run \`turing validate <file> --strict\` and fix all warnings. After \`turing draw\`, open the overview and a branch card to check legibility, card overlap, and clickable \`node:\` / \`term:\` links before sending the URL.`;

const LAYOUT_BUDGET = `## 2. Layout & Rendering Budget (ELK + Excalidraw Truth)

| Area | Default Rule | Watch Out / When to Adjust |
|---|---|---|
| **Diagrams** | Start with 1 diagram for 1 question. Split into \`kind: "module"\` + \`kind: "detail"\` when readers need both ownership and inner execution. | Use \`role: "overview"\` sub-points to link back to module map, and \`group.module\` to map detail groups to module IDs. No cross-diagram edges. |
| **Direction & Bands** | Root \`direction: "TB"\`, \`rootDirection: "down"\`, 2–3 top-level \`band\` rows; use \`direction: "LR"\` inside short 2–3 node groups. | Never put a long chain in root \`LR\` (5 nodes stretch to ~5.6:1). Don't stack all layers internally as \`TB\` (clips bottom). \`band\` is ignored on nested groups or \`rootDirection: "right"\`. |
| **Row Width Budget** | Draft **<=3 short visual nodes across an entire band row** (including side-by-side sibling groups). | 4 nodes need visual check; >=5 wide nodes in one band row clip edges on 1440px screens — switch a sibling group to \`TB\` or move it to another band. |
| **Labels & Takeaway** | 1–2 short lines/node (**<=12 CJK or <=20 ASCII chars/line**): line 1 = object, line 2 = key state. Put long symbols in \`refs.code\` or cards. | \`takeaway\` MUST be single-line **<=12 Unicode chars** or normalization silently drops it. \`diamond\` inflates 1.75x, \`ellipse\` 1.42x — default to \`rectangle\`. |
| **Tabs & Lines** | Keep multi-diagram \`title\` short (4–8 CJK or 1–3 English words) AND set distinct \`short\` for narrow tabs. | Set \`step: 1\` on diagram elements so full canvas stays stable. Mark return/retry edges \`back: true\` (true \`from → to\`). Static edges render solid in \`from\` node's color; viewer has no standalone \`legend\` panel. |
| **Focus & Frames** | 1–2 adjacent handoffs (2–5 direct nodes) per sub-point or frame; set \`anchor\` to the primary node. | \`node:\` links only locate elements in the **current diagram**. Match the user's language; separate facts (\`narration\`/\`text\`) from trade-offs (\`analysis\`/\`more\`). |`;

const WORKFLOW_SECTION = `## 3. CLI Workflow

1. Draft the 3–7 handoff lines from real source code, then write \`./diagram.json\` (bare Lesson \`{ title, direction, nodes, edges, groups, steps }\` or \`{ sessionId, title?, lesson }\`, <=1 MiB).
   - Need a 2-diagram reference JSON? Run \`turing guide --example\`.
   - Need full field & limit specs? Run \`turing guide --schema\`.
2. Validate structure, links, and quality diagnostics:
   \`turing validate ./diagram.json --strict\`
3. Render locally (\`127.0.0.1\`, data stays local) and get the browser URL:
   \`turing draw ./diagram.json --id <topic-slug>\`
4. Inspect overview + a branch card. On follow-ups, edit the same JSON (keep IDs) and re-run \`turing draw ./diagram.json --id <topic-slug>\` (or \`--watch\`) to redraw open tabs in place.`;

const SCHEMA_SECTION = `## Full Lesson DSL Schema & Constraints

Input root: bare Lesson \`{ title, nodes, edges, steps, ... }\` OR session envelope \`{ sessionId, title?, lesson }\`.
Limits: publish envelope <= 1 MiB (1,048,576 UTF-8 bytes), max 12 diagrams, max 30 points/step, max group nesting depth 5, max 12 frames per step/point, \`takeaway\` single-line <= 12 Unicode chars.

Top-level Lesson fields:
- \`title\` (string, required)
- \`layout\` (\`"flow" | "sequence"\`, default \`"flow"\`)
- \`direction\` (\`"TB" | "LR" | "RL" | "BT"\`, default \`"TB"\`)
- \`rootDirection\` (\`"down" | "right"\`, default \`"down"\`)
- \`diagrams\` (optional array <=12): \`{ id, title (<=40 chars; keep short for desktop tabs), short? (string, narrow tabs), kind?: "module"|"detail", direction?, flows? }\`
- \`nodes\` (required array): \`{ id, label, step?, diagram?, module?, shape?: "rectangle"|"ellipse"|"diamond", color?: "blue"|"violet"|"green"|"yellow"|"red"|"gray", kind?: "note", role?: "note"|"scope"|"legend", takeaway? (<=12 chars), refs?: [{ code, src?, side? }], lane?, at?, parallel? }\`
- \`groups\` (optional array): \`{ id, label?, takeaway? (<=12 chars), module?, children: string[], step?, diagram?, color?, style?: "solid"|"dashed"|"dotted", direction?, band?: 0..99, refs?, parallel? }\`
- \`edges\` (required array): \`{ id, from, to, label?, takeaway? (<=12 chars), step?, diagram?, color?, style?: "solid"|"dashed"|"dotted", back?: boolean, seq?: { n, dir?, label? }, refs? }\`
- \`steps\` (required array): \`{ id: number, title, narration?, analysis?, focus?: string[], kind?: "module"|"detail", diagram?, points?: Point[], frames?: Frame[], demo?: DemoHop[], html?, html_en?, gist? }\`
  - \`Point\`: \`{ id, title, text, more?, focus?: string[], role?: "overview", diagram?, frames?: Frame[], demo?: DemoHop[], html?, html_en?, gist? }\`
  - \`Frame\`: \`{ id (1–40 chars [A-Za-z0-9_-]), title, text, focus: string[], anchor?: string }\`
  - \`DemoHop\`: \`{ edge: string, reverse?: boolean, direction?: "outbound"|"return"|"both" }\` (used by TeachingActions; current viewer has no step play button while focused edges still animate flow)
- \`glossary\` (optional map): \`{ [key]: { title, md } }\`
- \`legend\` (optional array): \`[{ style?, color?, label }]\` (stored in data; viewer has no standalone legend panel)
- \`sourceRepo\` (optional): \`{ owner, repo, commit }\` (GitHub owner/repo + 7–40 hex commit SHA)

Validation & \`--strict\` diagnostics:
- Unique IDs; edges connect nodes in the same diagram with \`step >= max(from.step, to.step)\`; \`node:<id>\` & \`term:<key>\` must exist; no secret-like JSON keys (\`token\`, \`secret\`, \`password\`, \`apiKey\`, \`cookie\`, etc.).
- \`turing validate\` warnings: \`input-normalized\` (dropped takeaway/module/focus/diagram/duplicate step/truncated points), \`target-off-canvas\`, \`multiple-group-parents\`, \`band-ignored\`, \`band-row-wide\`, \`tab-title-long\`, \`local-focus-wide\`, \`no-node-links\`, \`label-heavy\`.
- \`--strict\` exits non-zero on schema errors or \`strict\`-severity warnings; \`advisory\` warnings still exit 0.`;

export function renderGuide(section = 'default') {
  if (section === 'method') return `${CORE_PROMPT}\n`;
  if (section === 'layout') return `${LAYOUT_BUDGET}\n`;
  if (section === 'schema') return `${SCHEMA_SECTION}\n`;
  if (section === 'example') return `${JSON.stringify(EXAMPLE_LESSON, null, 2)}\n`;
  if (section === 'workflow') return `${WORKFLOW_SECTION}\n`;
  if (section === 'full') {
    return `# Turing Complete Authoring Reference\n\n${CORE_PROMPT}\n\n${LAYOUT_BUDGET}\n\n${WORKFLOW_SECTION}\n\n${SCHEMA_SECTION}\n\n## Reference Example JSON (2 Diagrams, 15 Nodes, 3 Steps)\n\n\`\`\`json\n${JSON.stringify(EXAMPLE_LESSON, null, 2)}\n\`\`\`\n`;
  }
  return `# Turing Authoring Guide\n\n${CORE_PROMPT}\n\n${LAYOUT_BUDGET}\n\n${WORKFLOW_SECTION}\n`;
}
