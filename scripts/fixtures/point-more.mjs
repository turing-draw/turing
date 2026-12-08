// 克隆浏览器 fixture；不访问或改写正在使用的课程。
export function pointMoreFixture(base) {
  const data = structuredClone(base);
  data.sessionId = 'point-more-fixture';
  data.test = true;
  data.updatedAt = '2099-01-01T00:00:00.000Z';
  const points = data.lesson.steps[0].points;
  const target = data.lesson.nodes[0].id;
  points[0].title = '请求先进入调度队列';
  points[0].text = '请求先交给 **调度器**，再进入执行队列。';
  points[0].more = [
    '**设计依据**：调度循环可以独立安排计算，入口仍能接收新请求。',
    '- 入口只负责接收与转交。\n- 调度器按可用资源安排执行。',
    `需要时可以回到[画布节点](node:${target})查看位置。`,
    '当队列积压时，新请求会等待下一轮调度。',
    '当计算资源不足时，调度器会推迟部分请求。',
    '已经开始执行的请求继续按照已有状态推进。',
    '例外情况会保留在同一张卡片里，方便读完主线后查阅。',
    '最后一段：资源恢复后，等待的请求会重新参与调度。',
  ].join('\n\n');
  points[1].title = '旧格式扩展';
  points[1].text = '旧格式的主线。\n---补充---\n**旧格式说明**：这是分隔线后的内容。';
  delete points[1].more;
  points[2].title = '没有扩展';
  points[2].text = '这一点只有正文。';
  delete points[2].more;
  points[3].title = '显式扩展优先';
  points[3].text = '优先级主线。\n---补充---\n不应展示的旧说明';
  points[3].more = '**显式说明**优先。';
  points[4].title = '空扩展';
  points[4].text = '空扩展主线。\n---补充---\n不应展示的旧说明';
  points[4].more = '';
  const next = data.lesson.steps[1].points[0];
  next.id = points[0].id;
  next.title = '下一步的同名子点';
  next.text = '下一步正文。';
  next.more = '下一步的扩展说明。';
  return data;
}
