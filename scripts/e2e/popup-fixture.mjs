import { layoutKey } from '../../src/lib/groupLayoutCore.ts';
import { sessionResponseWithLayouts } from '../../server/session-response.mjs';

export async function popupFixture() {
  return sessionResponseWithLayouts({ sessionId: 'test-popup-reader', test: true, updatedAt: '2099-01-01T00:00:00Z', lesson: {
    title: '一次请求的交接', direction: 'LR',
    nodes: [{ id: 'a', label: '准备输入', step: 1 }, { id: 'b', label: '处理请求', step: 1 }, { id: 'c', label: '返回结果', step: 2 }],
    edges: [{ id: 'ab', from: 'a', to: 'b', label: '输入', step: 1 }, { id: 'bc', from: 'b', to: 'c', label: '结果', step: 2 }],
    glossary: { input: { title: '输入', md: '交给下一个处理对象的数据。' } },
    steps: [
      { id: 1, title: '准备和处理', narration: '准备输入，再把请求交给处理对象。[输入](term:input)是交接的数据。', focus: ['a', 'b', 'ab'],
        frames: [{ id: 'entry', title: '准备输入', text: '先准备输入。', focus: ['a'], anchor: 'a' }, { id: 'processing', title: '开始处理', text: '再处理请求。', focus: ['b'], anchor: 'b' }],
        points: [
          { id: 'prepare', title: '准备输入', focus: ['a', 'b', 'ab'], text: '**准备输入**\n\n把[输入](term:input)整理好，再[交给处理对象](node:b)。摘要足够长时最多显示三行，让读者先了解这一动作的目的。\n\n' + '读取输入并检查数据。\n\n'.repeat(30),
            more: '**设计依据**：先检查，再交接。\n\n- 先准备\n- 再处理',
            frames: [{ id: 'prepare-input', title: '整理输入', text: '准备输入的数据。', focus: ['a'], anchor: 'a' }, { id: 'handoff', title: '交给处理对象', text: '处理对象接收输入。', focus: ['b'], anchor: 'b' }] },
          { id: 'process', title: '处理请求', focus: ['b'], text: '处理对象接收数据并返回结果。' },
          { id: 'overview', role: 'overview', title: '模块图位置', focus: ['a', 'b', 'c'], text: '查看请求的整体走向。' },
        ] },
      { id: 2, title: '读取结果', narration: '接收结果，完成这次交接。', focus: ['c'] },
    ],
  } });
}

// Legacy point without authored frames: the first readable camera subject is
// small, while a second, still-highlighted edge extends far beyond it.
export async function legacyPopupFixture() {
  const fixture = await popupFixture();
  fixture.lesson.steps[0].points.push({ id: 'legacy', title: '两段连续交接', text: '先交接输入，再等待结果。', focus: ['ab', 'bc'] });
  fixture.layouts = { [layoutKey(fixture.lesson)]: {
    nodes: { a: { x: 0, y: 0, width: 100, height: 80 }, b: { x: 240, y: 0, width: 100, height: 80 }, c: { x: 1500, y: 0, width: 100, height: 80 } },
    groups: {}, wrapped: { a: '准备输入', b: '处理请求', c: '返回结果' },
    edges: { ab: { x: 100, y: 40, points: [{ x: 0, y: 0 }, { x: 140, y: 0 }] }, bc: { x: 340, y: 40, points: [{ x: 0, y: 0 }, { x: 1160, y: 0 }] } },
  } };
  return fixture;
}
