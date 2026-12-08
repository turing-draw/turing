// 完全合成的三张测试图，不读取或复制学习会话。
export function sequenceFixture() {
  const names = ['合成起点', '入口', '处理器', '发送端', '接收端', '队列', '输出端', '接收器', '合成终点'];
  const labels = ['提交合成请求', '整理输入', '准备发送', '传送请求', '放入队列', '生成测试结果', '返回结果', '交付结果'];
  const nodes = names.map((label, index) => ({ id: `a${index}`, label, shape: 'rectangle', color: 'blue', diagram: 'a', step: 1 }));
  nodes.push(
    { id: 'scope-a', label: '范围\n合成条件：单次测试，不代表真实课程。', kind: 'note', role: 'scope', diagram: 'a', step: 1 },
    { id: 'legend-a', label: '图例\n回程补充：合成结果沿测试路径返回。', kind: 'note', role: 'legend', diagram: 'a', step: 1 },
    { id: 'b0', label: 'مُرسل', diagram: 'b', step: 2 }, { id: 'b1', label: '受信側', diagram: 'b', step: 2 },
    { id: 'b2', label: 'מקבל', diagram: 'b', step: 2 },
    { id: 'c0', label: '空序号起点', diagram: 'c', step: 3 }, { id: 'c1', label: '空序号终点', diagram: 'c', step: 3 },
    { id: 'legend-c', label: '图例\n回程补充：此合成图未声明回程边。', kind: 'note', role: 'legend', diagram: 'c', step: 3 },
  );
  const edges = labels.map((label, index) => ({ id: `ae${index + 1}`, from: `a${index}`, to: `a${index + 1}`,
    diagram: 'a', step: 1, ...(index === 3 ? { color: 'red', style: 'dashed' } : {}),
    seq: { n: index + 1, dir: index < 5 ? '去程' : '回程', label } }));
  edges.push(
    { id: 'be1', from: 'b0', to: 'b1', diagram: 'b', step: 2, seq: { n: 1, dir: '去程', label: 'إرسال الطلب' } },
    { id: 'be2', from: 'b1', to: 'b2', diagram: 'b', step: 2, seq: { n: 2, dir: '回程', label: 'תשובת ניסיון' } },
    { id: 'ce1', from: 'c0', to: 'c1', diagram: 'c', step: 3 },
  );
  const steps = [
    { id: 1, title: '合成章节甲', gist: '合成主线', narration: '合成测试。', focus: ['ae1'] },
    { id: 2, title: '合成章节乙', gist: '多语言测试', narration: '合成测试。', focus: ['be1'] },
    { id: 3, title: '合成章节丙', gist: '空序号测试', narration: '合成测试。', focus: ['ce1'] },
  ];
  const lesson = { title: '合成课程：主线验收', direction: 'TB', diagrams: [
    { id: 'a', title: '合成总图', direction: 'BT' }, { id: 'b', title: '多语言图', direction: 'RL' },
    { id: 'c', title: '空序号图', direction: 'LR' },
  ], nodes, edges, steps, legend: [{ diagram: 'a', style: 'dashed', color: 'red', label: '合成跨进程' }],
  sourceRepo: { owner: 'example', repo: 'demo', commit: 'a1b2c3d' } };
  return { ok: true, test: true, sessionId: 'synthetic-note-sequence', updatedAt: '2099-01-01T00:00:00.000Z', lesson, steps };
}
