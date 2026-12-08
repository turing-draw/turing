// A local, synthetic test session. It is intercepted by the browser and never sent to a server.
const lesson = {
  title: '事件循环与协程',
  direction: 'TB',
  nodes: [
    { id: 'receive', label: '接收请求', color: 'blue', step: 1 },
    { id: 'execute', label: '执行协程', color: 'violet', step: 1 },
    { id: 'resume', label: '等待结果后恢复', color: 'violet', step: 1 },
    { id: 'finish', label: '返回响应', color: 'green', parallel: { kind: 'loop' }, step: 1 },
  ],
  edges: [
    { id: 'receive-execute', from: 'receive', to: 'execute', label: '调度', step: 1 },
    { id: 'execute-resume', from: 'execute', to: 'resume', label: '等待 I/O', step: 1 },
    { id: 'resume-finish', from: 'resume', to: 'finish', label: '完成', step: 1 },
  ],
  groups: [
    { id: 'event-loop', label: '事件循环', color: 'violet', children: ['execute', 'resume'], parallel: { kind: 'loop' }, step: 1 },
  ],
  steps: [{ id: 1, title: '事件循环', narration: '协程等待 I/O 时让出执行，结果返回后继续。', focus: [] }],
};

export const eventloopFixture = {
  ok: true, sessionId: 'eventloop-await-test', title: lesson.title, lesson,
  updatedAt: '2026-11-04T00:00:00Z', snapshot: null, lessonError: null, test: true,
};
