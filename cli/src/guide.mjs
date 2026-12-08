export const EXAMPLE_LESSON = {
  title: 'How a Request Enters an API Gateway',
  direction: 'LR',
  groups: [
    { id: 'edge_layer', label: 'Edge Layer', children: ['client', 'gateway'], color: 'blue', step: 1 },
    { id: 'app_layer', label: 'Backend Service', children: ['router', 'worker', 'store'], color: 'green', step: 2 },
  ],
  nodes: [
    { id: 'client', label: 'Client\nHTTP request', shape: 'rectangle', color: 'blue', step: 1 },
    { id: 'gateway', label: 'API Gateway\nAuth + rate limit', shape: 'rectangle', color: 'blue', step: 1 },
    { id: 'router', label: 'Router\nMatch handler', shape: 'diamond', color: 'violet', step: 2 },
    { id: 'worker', label: 'Handler\nRun business logic', shape: 'rectangle', color: 'green', step: 2 },
    { id: 'store', label: 'Database\nPersist state', shape: 'ellipse', color: 'yellow', step: 2 },
  ],
  edges: [
    { id: 'e_req', from: 'client', to: 'gateway', label: 'HTTPS request', step: 1 },
    { id: 'e_fwd', from: 'gateway', to: 'router', label: 'verified call', color: 'red', style: 'dashed', step: 2 },
    { id: 'e_dispatch', from: 'router', to: 'worker', label: 'dispatch', step: 2 },
    { id: 'e_write', from: 'worker', to: 'store', label: 'read / write', step: 2 },
  ],
  glossary: {
    rate_limit: {
      title: 'Rate Limit',
      md: 'Caps how many requests a caller can send in a time window so downstream workers stay healthy.',
    },
  },
  steps: [
    {
      id: 1,
      title: 'Gateway verifies caller identity and quota',
      narration: 'Every external call enters through [API Gateway](node:gateway) before reaching internal services.',
      focus: ['client', 'gateway', 'e_req'],
      points: [
        {
          id: 'auth_check',
          title: 'Terminate TLS and enforce rate limits',
          text: '[Client](node:client) sends an HTTPS request to [API Gateway](node:gateway), which checks credentials and applies a [rate limit](term:rate_limit).',
          more: 'Centralizing authentication at the edge prevents every backend service from re-implementing token checks.',
          focus: ['client', 'gateway', 'e_req'],
        },
      ],
    },
    {
      id: 2,
      title: 'Router dispatches the call to a backend handler',
      narration: 'Verified traffic crosses the network boundary into the backend service and reads or writes persistent state.',
      analysis: 'Separating routing from handlers keeps cross-cutting concerns out of domain logic.',
      focus: ['gateway', 'router', 'worker', 'store', 'e_fwd', 'e_dispatch', 'e_write'],
      points: [
        {
          id: 'route_handoff',
          title: 'Forward across process boundary to Router',
          text: '[API Gateway](node:gateway) sends the verified call over [the cross-boundary edge](node:e_fwd) to [Router](node:router).',
          focus: ['gateway', 'router', 'e_fwd'],
        },
        {
          id: 'execute_and_persist',
          title: 'Handler executes logic against Database',
          text: '[Router](node:router) invokes [Handler](node:worker), which updates state in [Database](node:store).',
          focus: ['router', 'worker', 'store', 'e_dispatch', 'e_write'],
        },
      ],
    },
  ],
};

const METHOD_SECTION = `## 1. How to Break Down Complex Material for Turing

- Match the user's language (Chinese or English) for titles, labels, and narration.
- Start from one concrete, representative scenario (a request, command, pipeline, or state transition). Do not dump an entire codebase into one unreadable graph.
- Diagram first, words second: put structure (components, queues, ownership, handoffs) on the canvas; put prose explanations inside step/point cards, never inside huge node labels.
- Keep node labels crisp (1–3 short lines). Use groups to show process, layer, or module boundaries.
- Make every step and sub-point state a concrete conclusion in declarative prose (no rhetorical questions). State actor, action, and output.
- Separate facts from trade-offs: put what happens in \`narration\` / \`text\`, and why / trade-offs / source citations in \`analysis\` / \`more\`.
- Focus discipline: highlight at most ~5 related nodes/groups per sub-point, plus the connecting edges, so labels remain legible when auto-framed.
- Bind text to canvas with Markdown links: \`[Label](node:<id>)\` highlights/locates a node, group, or edge; \`[Term](term:<key>)\` opens a glossary popover.
- Stay faithful to source material. Mark simplifications or inferences clearly instead of inventing behavior.
- On follow-up questions: edit the same JSON file (add/expand nodes, groups, edges, or steps while preserving existing IDs) and run \`turing draw <file> --id <same-id>\` so the open browser redraws in place.`;

const SCHEMA_SECTION = `## 2. Lesson DSL Schema (Validated by \`turing validate\`)

Input file may be a bare Lesson object \`{ title, nodes, edges, steps, ... }\` OR a session envelope \`{ sessionId, title?, lesson }\`. Max wire size: 1 MiB.

Top-level Lesson fields:
- \`title\` (string, required): diagram title.
- \`direction\` ("LR" | "TB" | "RL" | "BT", optional, default "LR"): layout direction.
- \`layout\` ("flow" | "sequence", optional, default "flow").
- \`diagrams\` (array, optional, max 12): \`{ id, title (<=40 chars), short?, kind?: "module"|"detail", direction? }\`. Elements default to the first diagram; edges and group children cannot cross diagrams.
- \`nodes\` (array, required): \`{ id, label, step?, shape?: "rectangle"|"ellipse"|"diamond", color?: "blue"|"violet"|"green"|"yellow"|"red"|"gray", diagram?, kind?: "note", role?: "note"|"scope"|"legend", refs?: [{ code?, src?, side? }] }\`.
- \`groups\` (array, optional): \`{ id, label?, children: string[], step?, color?, style?: "solid"|"dashed"|"dotted", direction?, diagram? }\`. Children are node/group IDs in the same diagram, acyclic, max nesting depth 5.
- \`edges\` (array, required): \`{ id, from, to, label?, step?, color?, style?: "solid"|"dashed"|"dotted", back?: boolean, diagram?, seq?: { n, dir?, label? }, refs? }\`. Use \`color: "red", style: "dashed"\` for cross-process / network boundaries.
- \`steps\` (array, required): \`{ id: number, title, narration?, analysis?, focus?: string[], diagram?, points?: Point[], demo?: [{ edge, reverse?, direction? }] }\`.
  - \`Point\`: \`{ id, title, text, more?, focus?: string[], role?: "overview", diagram?, demo? }\` (max 30 points/step).
- \`glossary\` (object, optional): \`{ [key]: { title, md } }\` referenced via \`[word](term:key)\`.
- \`legend\` (array, optional): legend entries explaining colors/line styles.
- \`sourceRepo\` (object, optional): \`{ owner, repo, commit }\` (GitHub owner/repo and 7–40 hex commit SHA) for clickable source links in \`refs\`.

Strict validation rules:
- Every \`id\` must be unique; edges must reference existing nodes in the same diagram and cannot appear in an earlier \`step\` than their endpoints.
- Every \`node:<id>\` and \`term:<key>\` link in Markdown must exist.
- Avoid secret-like JSON property names (\`token\`, \`secret\`, \`password\`, \`apiKey\`, \`cookie\`, etc.) as object keys.`;

const WORKFLOW_SECTION = `## 3. CLI Workflow

1. Write the Lesson JSON to a file (e.g. \`./turing-diagram.json\`).
2. Validate structure & links:
   \`turing validate ./turing-diagram.json\`
3. Render locally and get the browser URL (starts local relay + viewer automatically, data stays on this machine):
   \`turing draw ./turing-diagram.json --id my-topic\`
4. Send the returned \`http://127.0.0.1:<port>/?stream=my-topic\` link to the user.
5. On follow-up questions, update \`./turing-diagram.json\` and run \`turing draw ./turing-diagram.json --id my-topic\` again — open tabs redraw in place over SSE.
   (Or run \`turing draw ./turing-diagram.json --id my-topic --watch\` to stream every file save automatically.)`;

export function renderGuide(section = 'all') {
  const exampleText = `## 4. Minimal Valid Example JSON\n\n\`\`\`json\n${JSON.stringify(EXAMPLE_LESSON, null, 2)}\n\`\`\``;
  if (section === 'method') return `${METHOD_SECTION}\n`;
  if (section === 'schema') return `${SCHEMA_SECTION}\n`;
  if (section === 'example') return `${JSON.stringify(EXAMPLE_LESSON, null, 2)}\n`;
  if (section === 'workflow') return `${WORKFLOW_SECTION}\n`;
  return `# Turing Authoring Guide\n\n${METHOD_SECTION}\n\n${SCHEMA_SECTION}\n\n${WORKFLOW_SECTION}\n\n${exampleText}\n`;
}
