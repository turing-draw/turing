// 仅在内存里改写浏览器测试素材，不读写学习会话。
export function mobileLongTextFixture(base) {
  const data = structuredClone(base);
  data.sessionId = 'ch1-mobile-synthetic';
  data.test = true;
  data.updatedAt = '2099-01-01T00:00:00.000Z';
  const step = data.lesson.steps[0];
  const node = data.lesson.nodes.find(item => item.id === 'station_002') ?? data.lesson.nodes[0];
  const longLink = `这是用于检查同行排版和换行的很长节点链接${'文字'.repeat(18)}`;
  step.title = '手机讲解卡的合成测试步骤';
  step.narration = [
    `首段开始：正文中的[${longLink}](node:${node.id})前后都应保持相同行距。`,
    '第二段说明：无论文字多长，读者都可以继续向下阅读，画布上的图保持可见。',
    '第三段说明：长正文、链接和下一段之间的内容都不能被固定按钮挡住。',
    '末段结束：这一句话是整步正文的最后一段。',
  ].join('\n\n');
  step.points[0].title = '手机子点的合成长正文';
  step.points[0].text = [
    `子点首段：先看[${longLink}](node:${node.id})，再继续阅读后面的文字。`,
    '子点第二段包含多行文字，用来检查触摸滚动和键盘阅读。',
    '继续阅读：长正文测试需要让正文自身超过可视区域，不能依赖源码提示或其他附加控件撑高。逐段读完当前请求的处理过程，再查看图上对应的节点和连线。',
    '再次检查：滚动只发生在正文区域，固定的前后导航继续可见；阅读按钮应推进到后续内容，最后停在正文末尾，方便继续选择下一子点。',
    '子点末段：这句话是子点主线的结尾。',
  ].join('\n\n');
  return data;
}
