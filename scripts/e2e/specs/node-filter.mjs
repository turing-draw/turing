import { cameraSettled, canvasPoint, pointerClick, waitNarration, uiSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';

// 方案 B（11-11 09:35）：点框 → 卡片讲它在这一步最贴近的子点；出现在 ≥2 步时底部横条筛选，
// 左侧胶囊「框名 · N 步 ×」，卡片箭头和方向键只在这几步之间走；×、空白、Esc 退出。
// 只在 1 步的框直接定位；不在任何步骤的框只显示自身标签；卡片里没有「相关讲解」按钮。
export const name = 'node-filter';
export const tier = 'fast';
export const timeoutMs = 180000;

async function fixture() {
  const steps = [
    { id: 1, title: '模块交接', narration: '枢纽把请求交给下游。', focus: ['hub', 'one', 'e_hub_one'], points: [
      { id: 'p1wide', title: '枢纽和下游', focus: ['hub', 'one', 'e_hub_one'], text: '两个模块一起完成交接。' },
      { id: 'p1hub', title: '枢纽本身', focus: ['hub'], text: '枢纽负责分发。' }] },
    { id: 2, title: '链路细节', narration: '链路里的两段处理。', demo: [], focus: ['fa', 'fb', 'e_fa_fb'], points: [
      { id: 'p2a', title: '前段处理', focus: ['fa', 'fb', 'e_fa_fb'], text: '前段把数据交给后段。' },
      { id: 'p2hub', title: '枢纽在链路里', focus: ['fa', 'fb', 'e_fa_fb', 'hub'], text: '枢纽的调用落在这两段上。' }] },
    { id: 3, title: '回到模块', narration: '下游收尾。\n\n' + '下游逐项检查并记录结果。\n\n'.repeat(40), analysis: '收尾的设计依据。', focus: ['one', 'hub'], points: [
      { id: 'p3', title: '下游收尾', focus: ['one', 'hub'], text: '下游完成收尾并通知枢纽。' }] },
  ];
  for (let id = 4; id <= 9; id++) steps.push({ id, title: `后段 ${id}`, narration: `第 ${id} 段说明。`, focus: id === 9 ? ['fb', 'wide'] : ['fb'] });
  steps[1].focus.push('wide');
  return sessionResponseWithLayouts({ sessionId: 'test-node-filter', test: true, updatedAt: '2099-01-01T00:00:00Z', lesson: {
    title: '点框筛选', direction: 'LR',
    diagrams: [{ id: 'main', title: '模块', short: '模块', kind: 'module' }, { id: 'flow', title: '链路', short: '链路', kind: 'detail' }],
    nodes: [
      { id: 'hub', label: 'Hub\n分发请求', diagram: 'main', step: 1 }, { id: 'one', label: '下游', diagram: 'main', step: 1 },
      { id: 'lonely', label: '孤立说明\n只在图上标注', diagram: 'main', step: 1 },
      { id: 'fa', label: '前段', diagram: 'flow', step: 2 }, { id: 'fb', label: '后段', diagram: 'flow', step: 2 }, { id: 'wide', label: 'VeryLongComponentNameForFilterChip', diagram: 'flow', step: 2 }],
    edges: [{ id: 'e_hub_one', from: 'hub', to: 'one', label: '交给', diagram: 'main', step: 1 }, { id: 'e_fa_fb', from: 'fa', to: 'fb', label: '数据', diagram: 'flow', step: 2 }],
    steps,
  } });
}
const state = page => page.evaluate(() => {
  const card = document.querySelector('.dl-pr-card');
  return { step: card?.dataset.step ?? null, point: card?.dataset.point ?? null, diagram: window.__dlDiag?.current,
    count: document.querySelector('.dl-pr-count')?.textContent ?? '', title: document.querySelector('.dl-pr-title')?.textContent ?? '',
    chip: document.querySelector('.dl-pr-filter')?.textContent ?? null,
    hits: [...document.querySelectorAll('.dl-pr-dot.hit')].map(d => d.textContent), dim: document.querySelectorAll('.dl-pr-dot.dim').length,
    refs: document.querySelectorAll('.dl-pop-refs, .dl-pop-ref').length,
    flow: (document.querySelector('.canvas-wrap')?.getAttribute('data-edge-flow') ?? '').split(' ').filter(Boolean).sort().join(' ') };
});
const until = (page, check, message) => page.waitForFunction(check, null, { timeout: 8000 }).catch(error => { throw new Error(message, { cause: error }); });
// 点横条进入该步第一个子点（桌面/iPad 连续滑动，11-11 21:39）；只核对到了哪一步。
const atStep = (page, step) => until(page, `document.querySelector('.dl-pr-card')?.dataset.step === '${step}'`, `应到第 ${step} 步`);
const at = (page, step, point) => until(page, `document.querySelector('.dl-pr-card')?.dataset.step === '${step}' && document.querySelector('.dl-pr-card')?.dataset.point === '${point}'`, `应到 ${step}:${point}`);

export async function run(h) {
  const data = await fixture();
  for (const [viewport, touch] of [[{ width: 1440, height: 900 }, false], [{ width: 1180, height: 820 }, true]]) {
    const label = touch ? 'iPad' : '桌面';
    const page = await h.openPage({ viewport, touch, fixture: data });
    await page.locator('.dl-pr-card').waitFor({ state: 'visible' }); await waitNarration(page); await cameraSettled(page);
    const tapNode = async id => { await cameraSettled(page); await pointerClick(page, await canvasPoint(page, id), touch); };
    // 跨图后卡片会随镜头重新定位：等镜头停稳再点，免得机器忙时点到移动中的按钮旁边。
    // 2026-11-11：卡片 ↑/↓ 只在本步子点间走；筛选站之间用 ←/→（触屏点横条带号的圆）。
    const hop = async dir => { await cameraSettled(page);
      if (!touch) return page.keyboard.press(dir > 0 ? 'ArrowRight' : 'ArrowLeft');
      const steps = await page.locator('.dl-pr-dot.hit').evaluateAll(els => els.map(el => el.dataset.step));
      const cur = await page.locator('.dl-pr-card').getAttribute('data-step');
      await page.locator(`.dl-pr-dot.hit[data-step="${steps[steps.indexOf(cur) + dir]}"]`).tap(); };
    const next = () => hop(1), prev = () => hop(-1);

    // 1. 点 Hub（出现在 1/2/3 步）：讲它在第 1 步最贴近的子点 p1hub，横条筛选 3 站，其余 6 步变淡。
    await tapNode('hub'); await at(page, 1, 'p1hub');
    let s = await state(page);
    assert.equal(s.chip?.replace(/\s+/g, ' ').trim(), 'Hub · 3 步', `${label}胶囊`);
    assert.deepEqual(s.hits, ['1', '2', '3'], `${label}相关步骤带号`);
    assert.equal(s.dim, 6, `${label}其余步骤变淡`);
    assert.equal(s.count, 'Hub · 1/3 · 第 1 步', `${label}卡片副标题写清位置`);
    assert.equal(s.refs, 0, `${label}卡片没有相关讲解按钮`);
    assert.equal(s.flow, 'e_hub_one', `${label}点中框连着的线流动（沿用 #147）`);
    if (!touch) {
      await page.keyboard.press('ArrowLeft'); await uiSettled(page); await at(page, 1, 'p1hub');
      // 筛选中 ↑/↓ 在本步子点间走，筛选保留。
      await page.keyboard.press('ArrowUp'); await at(page, 1, 'p1wide');
      assert.deepEqual((await state(page)).hits, ['1', '2', '3'], `${label}筛选中上下键保留筛选`);
      await page.keyboard.press('ArrowDown'); await at(page, 1, 'p1hub');
    }
    const chipBox = await page.locator('.dl-pr-filter').boundingBox(), dotsBox = await page.locator('.dl-pr-dots').boundingBox();
    assert.ok(chipBox.x + chipBox.width <= dotsBox.x + 1, `${label}胶囊在横条左侧`);
    if (touch) { const x = await page.locator('.dl-pr-filter-x').evaluate(el => { const r = el.getBoundingClientRect(), b = getComputedStyle(el, '::before'); return r.width - parseFloat(b.left) - parseFloat(b.right); }); assert.ok(x >= 44, `${label}× 点击区 ≥44px：${x}`); }

    // 1b. 点流动虚线（13:20）：先选指向的框，再点同一条线换到源头，之后两端来回切。点击区在线上，不落到框。
    const linePoint = () => page.evaluate(() => {
      const path = document.querySelector('.dl-edge-flow-hit[data-edge="e_hub_one"]');
      if (!path) return null;
      const len = path.getTotalLength(), m = path.getScreenCTM();
      for (let i = 0; i <= 18; i++) { const f = 0.5 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.025;
        const q = path.getPointAtLength(len * f), x = m.a * q.x + m.c * q.y + m.e, y = m.b * q.x + m.d * q.y + m.f;
        if (document.elementFromPoint(x, y)?.tagName === 'CANVAS' && path.isPointInStroke(q)) return { x, y };
      }
      return null;
    });
    const chipText = () => page.evaluate(() => document.querySelector('.dl-pr-filter')?.textContent?.replace(/\s+/g, ' ').trim() ?? null);
    for (const want of ['下游 · 2 步', 'Hub · 3 步', '下游 · 2 步']) {
      await cameraSettled(page);
      let pt = await linePoint();
      // iPad 上卡片可能正好盖住这条线：把画布往下挪一点再找（只挪镜头，不改选中）。
      for (let tries = 0; !pt && tries < 4; tries++) {
        await page.evaluate(dy => { const st = window.__dlApi.getAppState(); window.__dlApi.updateScene({ appState: { scrollY: st.scrollY + dy / st.zoom.value } }); }, 180);
        await uiSettled(page); pt = await linePoint();
      }
      assert.ok(pt, `${label}流动虚线有可点的位置（第 ${want} 次前；${await page.evaluate(() => { const p = document.querySelector(".dl-edge-flow-hit"), m = p.getScreenCTM(), q = p.getPointAtLength(p.getTotalLength() / 2), x = m.a * q.x + m.c * q.y + m.e, y = m.b * q.x + m.d * q.y + m.f, e = document.elementFromPoint(x, y); return JSON.stringify([Math.round(x), Math.round(y), e?.className?.baseVal ?? e?.className, innerWidth, innerHeight]); })}）`);
      if (!touch) {
        // 鼠标停在流动虚线上不弹悬停说明（会盖住卡片）。
        await page.mouse.move(pt.x, pt.y); await uiSettled(page);
        assert.equal(await page.locator('.dl-edge-tip').evaluate(el => el.hidden), true, `${label}流动虚线上没有悬停说明`);
      }
      await pointerClick(page, pt, touch);
      await until(page, `document.querySelector('.dl-pr-filter')?.textContent?.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(want)}`, `${label}点虚线后应选中 ${want}（实际 ${await chipText()}）`);
    }
    await tapNode('hub'); await at(page, 1, 'p1hub');

    // 2. 下一站跨到链路图：第 2 步里包含 Hub 的子点，自动切图，筛选保留。
    await next(); await at(page, 2, 'p2hub');
    s = await state(page);
    assert.equal(s.diagram, 'flow', `${label}跨图跳转切到链路图`);
    assert.equal(s.count, 'Hub · 2/3 · 第 2 步');
    assert.deepEqual(s.hits, ['1', '2', '3'], `${label}跨图后筛选仍在`);
    // 3. 再下一站回到模块图，到头停住。
    await next(); await at(page, 3, 'p3');
    s = await state(page);
    assert.equal(s.diagram, 'main', `${label}回到模块图`);
    if (!touch) { await page.keyboard.press('ArrowRight'); await uiSettled(page); await at(page, 3, 'p3'); }
    await prev(); await at(page, 2, 'p2hub');
    // 4. 点带号的圆直接去那一站，筛选保留；点变淡的步骤退出筛选。
    await page.locator('.dl-pr-dot[data-step="1"]').click(); await at(page, 1, 'p1hub');
    assert.deepEqual((await state(page)).hits, ['1', '2', '3'], `${label}点带号圆保留筛选`);
    await page.locator('.dl-pr-dot[data-step="5"]').click(); await atStep(page, 5);
    s = await state(page);
    assert.equal(s.chip, null, `${label}点其他步骤退出筛选`);
    assert.equal(s.dim, 0);

    // 5. × 退出：卡片留着，横条恢复全部步骤，键盘 ↑↓ 恢复逐个子点。
    await page.locator('.dl-pr-dot[data-step="1"]').click(); await atStep(page, 1);
    await tapNode('hub'); await at(page, 1, 'p1hub');
    await page.locator('.dl-pr-filter-x').click();
    s = await state(page);
    assert.equal(s.chip, null, `${label}× 退出筛选`);
    assert.deepEqual(s.hits, []);
    assert.equal(s.count, '第 1 步 · 子点 2/2', `${label}恢复子点进度`);
    await page.locator('.dl-pr-card').click(); await page.keyboard.press('ArrowUp'); await at(page, 1, 'p1wide');

    // 6. 空白处 / Esc 退出筛选并关闭卡片。
    await tapNode('hub'); await at(page, 1, 'p1hub');
    if (touch) await pointerClick(page, await canvasPoint(page, null), true);
    else await page.keyboard.press('Escape');
    await page.locator('.dl-pr-card').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.dl-pr-filter, .dl-pr-dot.hit, .dl-pr-dot.dim').count(), 0, `${label}关闭后横条恢复`);

    // 7. 只在 1 步的框（下游出现在 1、3 步；前段只在第 2 步）：前段直接定位第 2 步最贴近的子点，不进筛选。
    await tapNode('one'); await at(page, 1, 'p1wide');
    assert.equal((await state(page)).chip?.replace(/\s+/g, ' ').trim(), '下游 · 2 步');
    // 手动切到另一张图（离开筛选里的步骤）：退出筛选，箭头回到普通子点导航。
    await page.locator('.dl-diagram-tab[data-diagram="flow"]').click();
    await until(page, `!document.querySelector('.dl-pr-filter') && document.querySelector('.dl-pr-card')?.dataset.step !== '1'`, `${label}手动切图退出筛选`);
    await page.locator('.dl-diagram-tab[data-diagram="main"]').click(); await cameraSettled(page);
    await page.locator('.dl-pr-dot[data-step="2"]').click(); await atStep(page, 2);
    // 切步后（demo 为空）这一步框之间的线照样流动。
    await until(page, `document.querySelector('.canvas-wrap')?.getAttribute('data-edge-flow') === 'e_fa_fb'`, `${label}切步后框间线流动（不依赖 demo）`);
    await tapNode('fa'); await at(page, 2, 'p2a');
    s = await state(page);
    assert.equal(s.chip, null, `${label}只在 1 步的框不进筛选`);
    assert.equal(s.count, '第 2 步 · 子点 1/2');

    // 8. 不在任何步骤里的框：只显示框自身的标签，不跳步。
    // 当前是带分析的第 3 步概览：孤立框的卡片仍只显示它自己的标签。
    await page.locator('.dl-pr-dot[data-step="3"]').click(); await atStep(page, 3);
    await page.locator('#dl-reader-body').evaluate(el => { el.scrollTop = 160; });
    await until(page, `Math.abs(document.querySelector('#dl-reader-body').scrollTop - 160) <= 2`, `${label}正文可滚动`);
    await uiSettled(page);
    await tapNode('lonely');
    await until(page, `document.querySelector('.dl-pr-title')?.textContent === '孤立说明'`, `${label}孤立框显示标签`);
    s = await state(page);
    assert.equal(s.step, '3', `${label}孤立框不跳步`);
    assert.equal(s.count, '图上标注');
    assert.equal(s.chip, null);
    assert.equal((await page.locator('#dl-reader-body').innerText()).trim(), '只在图上标注', `${label}正文只有标签其余行`);
    // 关掉标签卡再回到第 3 步：阅读位置仍是 160，没被标签卡覆盖。
    if (touch) await pointerClick(page, await canvasPoint(page, null), true); else await page.keyboard.press('Escape');
    await page.locator('.dl-pr-card').waitFor({ state: 'hidden' });
    await page.locator('.dl-pr-dot[data-step="3"]').click(); await atStep(page, 3);
    await until(page, `Math.abs(document.querySelector('#dl-reader-body').scrollTop - 160) <= 2`, `${label}孤立框卡片不覆盖阅读位置`);
    // 9. 窄一些的窗口里，进入筛选后胶囊挤窄横条：当前步（第 9 步）仍露在横条里。
    if (!touch) {
      await page.setViewportSize({ width: 820, height: 1180 });
      await page.locator('.dl-pr-dot[data-step="9"]').click(); await atStep(page, 9);
      await tapNode('wide'); await at(page, 9, '');
      assert.ok((await state(page)).chip?.includes('2 步'), `${label}长框名进入筛选`);
      await until(page, `(() => { const d = document.querySelector('.dl-pr-dots').getBoundingClientRect(), o = document.querySelector('.dl-pr-dot[data-step="9"]').getBoundingClientRect(); return o.left >= d.left - 1 && o.right <= d.right + 1; })()`, `${label}进入筛选后当前步仍可见`);
    }
    await page.close();
  }
}
