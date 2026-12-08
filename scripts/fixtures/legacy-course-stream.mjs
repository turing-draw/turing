// Synthetic legacy shapes only. No external course, account or runtime session.
export function legacyCourseStreamFixture({ withCodes = false } = {}) {
  const hops = Array.from({ length: 27 }, (_, i) => ({
    edge: `edge-${i % 18}`, step: i % 17 + 1, label: `Authored handoff ${i + 1}`,
    ...(withCodes ? { code: `Explanation ${i + 1}: ${'source context '.repeat(20)}\nKeep this second line.` } : {}),
    ...(i % 2 ? { reverse: i % 4 === 1 } : {}),
  }));
  const demo = hops.map((hop, i) => ({ edge: hop.edge,
    ...(hop.reverse === undefined ? {} : { reverse: hop.reverse }),
    direction: ['outbound', 'return', 'both', 'unknown'][i % 4],
  }));
  return { sessionId: 'synthetic-legacy-course', lesson: {
    title: 'Synthetic legacy course', layout: 'flow', direction: 'LR', rootDirection: 'down',
    sourceRepo: { owner: 'example-org', repo: 'synthetic', commit: '1234567' },
    diagrams: [{ id: 'route', title: 'Route', kind: 'detail', flows: [{ id: 'request', title: '27 handoffs', hops }] },
      { id: 'other', title: 'Other', kind: 'module' }],
    nodes: [
      ...Array.from({ length: 19 }, (_, i) => ({ id: `node-${i}`, label: `Node ${i}`, diagram: 'route', step: 1,
        ...(i === 0 ? { code: ['legacySend', 'legacyWait'], src: 'synthetic/send.py:12', takeaway: 'Start here' } : {}),
        ...(i === 1 ? { code: 'oldName', src: 'synthetic/old.py:1', refs: [{ code: 'preferred', src: 'synthetic/new.py:2', side: '接收' }] } : {}),
      })),
      { id: 'other-a', label: 'Other A', diagram: 'other', step: 1 },
      { id: 'other-b', label: 'Other B', diagram: 'other', step: 1 },
    ],
    edges: [
      ...Array.from({ length: 18 }, (_, i) => ({ id: `edge-${i}`, from: `node-${i}`, to: `node-${i + 1}`, diagram: 'route', step: 1,
        seq: i === 0 ? 1 : { n: i + 1, dir: i % 2 ? '回程' : '去程', label: `Sequence ${i + 1}` },
        ...(i === 0 ? { src: 'synthetic/edge.py:23' } : {}),
      })),
      { id: 'other-edge', from: 'other-a', to: 'other-b', diagram: 'other', step: 1 },
    ],
    groups: Array.from({ length: 14 }, (_, i) => ({ id: `group-${i}`, label: `Source group ${i}`, children: [`node-${i}`], diagram: 'route', step: 1,
      ...([1, 2, 4, 5, 8, 9, 10, 12, 13].includes(i) ? { refs: [{ code: `GroupSource${i}`, src: `synthetic/group-${i}.py:34` }] } : {}),
      takeaway: 'Group note' })),
    glossary: { handoff: { title: 'Handoff', md: 'A synthetic explanation.' } },
    legend: [{ diagram: 'route', style: 'solid', label: 'Authored route' }],
    steps: [
      { id: 1, title: 'Start', narration: 'Original **Markdown**.', focus: ['node-0', 'group-1'], source: 'Synthetic author',
        gist: 'Step gist', analysis: 'Step analysis', kind: 'detail', diagram: 'route', demo,
        frames: [{ id: 'frame-1', title: 'First beat', text: 'Explain this handoff.', focus: ['node-0'], anchor: 'node-0' }],
        points: [{ id: 'point-1', title: 'Details', text: 'Original point\n---补充---\nLegacy analysis', more: 'Explicit analysis',
          gist: 'Point gist', focus: ['node-1'], diagram: 'route', demo: structuredClone(demo),
          frames: [{ id: 'point-frame', title: 'Point beat', text: 'Explain the receiver.', focus: ['node-1'] }] }],
      },
      ...Array.from({ length: 16 }, (_, i) => ({ id: i + 2, title: `Step ${i + 2}`, narration: `Explanation ${i + 2}.`, focus: [`node-${i + 2}`] })),
    ],
  } };
}
