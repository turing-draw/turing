// 全部是合成素材；不读取学习会话。
export function stepMotionFixture() {
  const node = (id, diagram = 'main', extra = {}) => ({ id, label: id.toUpperCase(), shape: 'rectangle', step: 1, diagram, ...extra });
  const edge = (id, from, to, extra = {}) => ({ id, from, to, step: 1, ...extra });
  const point = (id, focus) => ({ id, title: id, text: `${id} 的合成讲解。`, ...(focus === undefined ? {} : { focus }) });
  return {
    ok: true, test: true, sessionId: 'step-motion-fixture', updatedAt: '2099-01-01T00:00:00.000Z', layouts: {},
    lesson: {
      title: '演示路径隔离测试', direction: 'TB',
      diagrams: [{ id: 'main', title: '主图', kind: 'module' }, { id: 'other', title: '另图', kind: 'detail' }],
      nodes: [node('a'), node('b'), node('c'), node('d'), node('isolated'), node('x', 'other'), node('y', 'other'),
        node('legend', 'main', { kind: 'note', role: 'legend' }),
        node('scope', 'main', { kind: 'note', label: '第一节范围' })],
      edges: [edge('ab', 'a', 'b'), edge('ba', 'b', 'a', { back: true }), edge('bc', 'b', 'c'), edge('cd', 'c', 'd'),
        edge('xy', 'x', 'y'), edge('to-legend', 'a', 'legend'), edge('from-scope', 'scope', 'b')],
      groups: [{ id: 'group-ab', children: ['a', 'b'], step: 1 }],
      steps: [
        { id: 1, title: '第一步', narration: '整步包含 AB 和 BC。', diagram: 'main', focus: ['ab', 'bc'], points: [
          point('overlap', ['ab']), point('separate', ['cd']), point('empty', []), point('missing'),
          point('nodes', ['b', 'c']), point('single', ['d']), point('other-graph', ['xy']),
        ] },
        { id: 2, title: '第二步', narration: '用于检查切步时的清理。', diagram: 'main', focus: ['bc'] },
      ],
    },
  };
}
