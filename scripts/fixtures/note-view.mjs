import content from './note-content.json' with { type: 'json' };

// 组合自写的纸卡工坊测试图和笔记短句，不使用真实课程。
export function noteViewFixture(original) {
  const fixture = structuredClone(original);
  fixture.test = true;
  fixture.sessionId = 'note-view-fixture';
  delete fixture.layouts;
  const lesson = fixture.lesson;
  for (const step of lesson.steps) {
    step.gist = content.stepGists[step.id];
    // 第一章使用独立的七个合成子点，覆盖旧稿替换后的顺序。
    if (step.id === 1) step.points = [];
  }
  for (const sample of content.points) {
    const step = lesson.steps.find(item => item.id === sample.step);
    if (!step) throw new Error(`找不到第 ${sample.step} 章`);
    step.points ||= [];
    let point = step.points.find(item => item.id === sample.id);
    if (!point) { point = { id: sample.id, title: sample.title, text: '', focus: [] }; step.points.push(point); }
    Object.assign(point, { gist: sample.gist, focus: sample.focus, ...(sample.diagram ? { diagram: sample.diagram } : {}) });
  }
  for (const sample of content.takeaways) {
    const item = [...lesson.nodes, ...lesson.edges, ...(lesson.groups || [])].find(element => element.id === sample.id);
    if (!item) throw new Error(`找不到结论的图元素 ${sample.id}`);
    item.takeaway = sample.takeaway;
  }
  lesson.nodes.find(item => item.id === 'station_002').refs = [
    { code: 'Workshop.registerOrder', src: 'examples/workshop/stations.ts:12' },
  ];
  lesson.nodes.find(item => item.id === 'station_045').refs = [{ code: '', src: 'examples/workshop/stations.ts:12' }];
  lesson.edges.find(item => item.id === 'link_107').refs = [{ code: 'Workshop.transferCard', src: 'examples/workshop/stations.ts:12' }];
  fixture.steps = lesson.steps;
  return fixture;
}

export { content as noteContent };
