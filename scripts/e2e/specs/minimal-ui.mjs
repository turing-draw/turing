import { cameraSettled, canvasPoint, pointerClick, waitNarration, pickToc, uiSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { popupFixture } from '../popup-fixture.mjs';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';

// 11-11 极简界面：左下角图标 + tooltip、卡内标题同字号、分析无标签、连线虚线流动、
// 底部横条无滚动条且只做最小滚动、箭头在卡片右上角、没有关闭按钮（点空白 / Esc 关闭）。
export const name = 'minimal-ui';
export const tier = 'fast';
export const timeoutMs = 180000;

async function fixture() {
  const base = await popupFixture();
  const lesson = structuredClone(base.lesson);
  lesson.steps[1].narration = '接收结果，完成这次交接。\n\n### 卡内小标题\n\n标题后面的正文段落。';
  lesson.steps[1].analysis = '这段分析直接接在正文后面。';
  for (let id = 3; id <= 40; id++) lesson.steps.push({ id, title: `后续 ${id}`, narration: `第 ${id} 段说明。`, focus: ['c'] });
  return sessionResponseWithLayouts({ sessionId: 'test-minimal-ui', test: true, updatedAt: '2099-01-01T00:00:00Z', lesson });
}
const flowIds = page => page.evaluate(() => (document.querySelector('.canvas-wrap')?.getAttribute('data-edge-flow') ?? '').split(' ').filter(Boolean).sort());
const waitFlow = (page, ids) => page.waitForFunction(ids => {
  const now = (document.querySelector('.canvas-wrap')?.getAttribute('data-edge-flow') ?? '').split(' ').filter(Boolean).sort().join(' ');
  return now === ids.join(' ');
}, [...ids].sort(), { timeout: 8000 });
const stepOf = page => page.evaluate(() => document.querySelector('.dl-pr-card')?.dataset.step ?? null);

async function checkFirstFrame(page, label) {
  await page.waitForFunction(() => window.__dlFrames?.index === 0 && window.__dlFrames?.label === '准备输入' &&
    document.querySelector('.dl-point-frame-text')?.textContent.trim() === '先准备输入。', null, {timeout:8000});
  const actual = await page.evaluate(() => {
    const card = document.querySelector('.dl-pr-card'), frame = window.__dlFrames;
    return [card?.dataset.step, card?.dataset.point || null, frame?.index, frame?.label, document.querySelector('.dl-point-frame-text')?.textContent.trim()];
  });
  assert.deepEqual(actual, ['1', null, 0, '准备输入', '先准备输入。'], label + '打开只讲 a 的作者首景');
  await waitFlow(page, []);
  assert.equal(await page.locator('.dl-edge-flow-dash').count(), 0, label + '单节点首景没有流动虚线');
}

export async function run(h) {
  const data = await fixture();
  for (const [viewport, touch] of [[{ width: 1440, height: 900 }, false], [{ width: 1180, height: 820 }, true]]) {
    const label = touch ? 'iPad' : '桌面';
    const page = await h.openPage({ viewport, touch, fixture: data });
    const card = page.locator('.dl-pr-card');
    await card.waitFor({ state: 'visible' }); await waitNarration(page);

    // 1. 左下角「看全图」和底部「目录」只显示图标，文字放在 tooltip 和 aria-label 里。
    const fit = page.getByRole('button', { name: '看全图', exact: true }), toc = page.locator('.dl-pr-toc-btn');
    assert.equal(await page.locator('.dl-zoom button').count(), 3, `${label}缩放区包含看全图、缩小和放大`);
    assert.deepEqual(await page.locator('.dl-zoom > *').evaluateAll(els => els.map(el => el.getAttribute('aria-label') ?? el.className)),
      ['看全图', '缩小', 'dl-zoom-value', '放大'], `${label}加减按钮分列只读百分比两侧`);
    const zoomValue = page.locator('.dl-zoom-value');
    assert.deepEqual(await zoomValue.evaluate(el => [el.tagName, el.tabIndex, el.getAttribute('role')]), ['SPAN', -1, null], '百分比是不可聚焦的普通文本');
    const camera = () => page.evaluate(() => { const s = window.__dlApi.getAppState(); return [s.scrollX, s.scrollY, Number(s.zoom.value)]; });
    const beforeZoom = await camera();
    assert.equal((await zoomValue.innerText()).trim(), `${Math.round(beforeZoom[2] * 100)}%`, '百分比显示实际缩放');
    if (touch) await zoomValue.tap(); else await zoomValue.click();
    await cameraSettled(page);
    assert.deepEqual(await camera(), beforeZoom, `${label}点按百分比不改变镜头或重置缩放`);
    for (const [text, factor] of [['缩小', 1 / 1.2], ['放大', 1.2]]) {
      const button = page.getByRole('button', { name: text, exact: true });
      assert.equal(await button.getAttribute('data-tip'), text, `${label}「${text}」有文字提示`);
      if (touch) {
        const box = await button.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, `${label}「${text}」点击区至少 44px：${JSON.stringify(box)}`);
      }
      const zoom = (await camera())[2];
      if (touch) await button.tap(); else await button.click();
      await cameraSettled(page);
      const actual = (await camera())[2];
      assert.ok(Math.abs(actual - zoom * factor) < 1e-6, `${label}「${text}」按 1.2 倍调整缩放：${zoom} → ${actual}`);
      assert.equal((await zoomValue.innerText()).trim(), `${Math.round(actual * 100)}%`, `${label}缩放后百分比同步更新`);
    }
    for (const [button, text] of [[fit, '看全图'], [toc, '目录']]) {
      assert.equal((await button.innerText()).trim(), '', `${label}「${text}」只显示图标`);
      assert.equal(await button.getAttribute('aria-label'), text);
      assert.equal(await button.getAttribute('data-tip'), text, `${label}「${text}」有文字提示`);
      assert.equal(await button.locator('svg').count(), 1);
      if (touch) { const box = await button.boundingBox(); assert.ok(box.width >= 44 && box.height >= 44, `${label}「${text}」点击区至少 44px：${JSON.stringify(box)}`); }
    }
    if (!touch) {
      const tip = el => { const s = getComputedStyle(el, '::after'); return { content: s.content, opacity: Number(s.opacity) }; };
      assert.equal((await fit.evaluate(tip)).opacity, 0, '平时不显示提示');
      await fit.hover();
      await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.dl-zoom .dl-code-toggle'), '::after').opacity) === 1, null, { timeout: 3000 });
      assert.equal((await fit.evaluate(tip)).content, '"看全图"', 'hover 显示文字');
      await page.mouse.move(viewport.width / 2, 10);
      await toc.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
      await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.dl-pr-toc-btn'), '::after').opacity) === 1, null, { timeout: 3000 })
        .catch(error => { throw new Error('键盘聚焦应显示提示', { cause: error }); });
      await page.evaluate(() => document.activeElement?.blur());
    }

    // 6. 头部：标题在上、小字进度在下；标题占满标题行可用宽度；没有上下箭头、关闭按钮和底栏。
    assert.equal(await page.locator('.dl-pr-close, .dl-pr-foot, .dl-term-close, .dl-pr-nav, .dl-pr-prev, .dl-pr-next').count(), 0, `${label}没有关闭按钮、底栏和上下切换按钮`);
    const head = await page.evaluate(() => {
      const r = s => document.querySelector(s).getBoundingClientRect();
      const title = r('.dl-pr-title'), count = r('.dl-pr-count'), heading = r('.dl-pr-heading'), body = r('.dl-pr-body');
      return { titleAbove: title.bottom <= count.top + 1, titleUsesRow: heading.right - title.right < 8,
        countUsesRow: heading.right - count.right < 8, titleAboveBody: title.bottom <= body.top + 1 };
    });
    assert.equal(head.titleAbove, true, `${label}标题在上、进度小字在下`);
    assert.equal(head.titleUsesRow, true, `${label}标题占满标题行可用宽度：${JSON.stringify(head)}`);
    assert.equal(head.countUsesRow, true, `${label}进度文字可使用标题行宽度`);
    assert.equal(head.titleAboveBody, true, `${label}标题在正文上方`);

    // 7. 右上角只剩设置；齿轮图标居中（Lucide settings，viewBox 24，中心 12,12）；设置里「外观」是亮色/暗色分段切换，没有「回到第一步」。
    assert.deepEqual(await page.locator('.dl-corner > *').evaluateAll(els => els.map(el => el.className)), ['dl-settings'], `${label}右上角只剩设置`);
    const gear = await page.locator('.dl-settings-btn').evaluate(btn => { const b = btn.getBoundingClientRect(), g = btn.querySelector('.dl-gear').getBoundingClientRect(), p = btn.querySelector('.dl-gear path').getBBox();
      return { dx: Math.abs((b.left + b.right) / 2 - (g.left + g.right) / 2), dy: Math.abs((b.top + b.bottom) / 2 - (g.top + g.bottom) / 2), px: Math.abs(p.x + p.width / 2 - 12), py: Math.abs(p.y + p.height / 2 - 12) }; });
    assert.ok(gear.dx <= 0.6 && gear.dy <= 0.6 && gear.px <= 0.05 && gear.py <= 0.05, `${label}齿轮摆正居中：${JSON.stringify(gear)}`);
    await pointerClick(page, await page.locator('.dl-settings-btn').boundingBox().then(b => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })), touch);
    const menu = page.locator('#dl-settings-menu');
    await menu.waitFor();
    assert.equal(await menu.getByText('外观', { exact: true }).count(), 1);
    assert.equal(await menu.getByText(/回到第一步|夜间模式/).count(), 0, `${label}设置里没有回到第一步和夜间模式`);
    const light = page.getByRole('radio', { name: '亮色', exact: true }), darkRadio = page.getByRole('radio', { name: '暗色', exact: true });
    assert.deepEqual([await light.getAttribute('aria-checked'), await darkRadio.getAttribute('aria-checked')], ['true', 'false']);
    assert.equal((await darkRadio.innerText()).trim(), '', '分段切换只显示图标');
    if (process.env.OUT) await page.screenshot({ path: `${process.env.OUT}/e2e-${touch ? 'ipad' : 'desktop'}-settings.png` });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });

    await checkFirstFrame(page, label);

    // 点中框：与它相连的入边和出边都流动；点卡片内部不关闭。
    await cameraSettled(page);
    await pointerClick(page, await canvasPoint(page, 'b'), touch);
    await waitFlow(page, ['ab', 'bc']);
    const inside = await page.locator('.dl-pr-body').boundingBox();
    await pointerClick(page, { x: inside.x + 20, y: inside.y + 10 }, touch);
    assert.equal(await card.count(), 1, `${label}点卡片内部不关闭`);
    if (process.env.OUT) await page.screenshot({ path: `${process.env.OUT}/e2e-${touch ? 'ipad' : 'desktop'}-node-flow.png` });

    // 点空白：关闭讲解，线恢复实线。
    await cameraSettled(page);
    await pointerClick(page, await canvasPoint(page), touch);
    await card.waitFor({ state: 'detached' });
    assert.deepEqual(await flowIds(page), [], `${label}关闭讲解后恢复实线（点空白）`);
    assert.equal(await page.locator('.dl-edge-flow').evaluate(el => el.style.display), 'none', label + '关闭讲解后恢复实线（图层）');

    // 切步（目录）后这一步的线流动；Esc 关闭后恢复。
    await pickToc(page, 2); await card.waitFor({ state: 'visible' }); await waitNarration(page);
    await waitFlow(page, ['bc']);
    assert.equal(await stepOf(page), '2', '检查第二步的当景动线');
    const dash = page.locator('.dl-edge-flow-dash[data-edge="bc"]');
    assert.equal(await dash.evaluate(el => getComputedStyle(el).animationName), 'dl-edge-flow', `${label}第二步 bc 虚线沿箭头流动`);
    assert.notEqual(await dash.evaluate(el => getComputedStyle(el).strokeDasharray), 'none');
    assert.equal(await page.locator('.dl-edge-flow-dash').count(), 1, `${label}只给受影响的边画虚线`);

    // 2/3. 卡内标题与正文同字号（或只大 1px），分析没有标签、和正文同样式。
    const md = await page.evaluate(() => {
      const body = document.querySelector('.dl-pr-body'); const h = body.querySelector('h3'), ps = [...body.querySelectorAll('p')];
      const p = ps.find(x => x.textContent.includes('标题后面')), more = ps.find(x => x.textContent.includes('直接接在正文后面'));
      const fs = el => parseFloat(getComputedStyle(el).fontSize);
      return { diff: fs(h) - fs(p), weight: Number(getComputedStyle(h).fontWeight), same: fs(p) === fs(more) && getComputedStyle(p).color === getComputedStyle(more).color && p.parentElement === more.parentElement,
        tag: body.querySelectorAll('.dl-analysis, .dl-analysis-tag').length, word: [...body.querySelectorAll('*')].some(el => el.children.length === 0 && el.textContent.trim() === '分析') };
    });
    assert.ok(md.diff >= 0 && md.diff <= 1, `${label}卡内标题与正文同字号或只大 1px：${md.diff}`);
    assert.ok(md.weight >= 600, `${label}标题靠加粗区分`);
    assert.deepEqual([md.same, md.tag, md.word], [true, 0, false], `${label}分析是正文后面的普通段落`);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Escape');
    await card.waitFor({ state: 'detached' });
    assert.deepEqual(await flowIds(page), [], `${label}关闭讲解后恢复实线（Esc）`);

    // 方向键切步同样流动。
    await page.keyboard.press('ArrowDown');
    await card.waitFor({ state: 'visible' });
    await waitFlow(page, ['bc']);

    // 5. 横条：没有滚动条、不吸附；切步只在超出可视区时做最小滚动，点击不移动横条。
    const dots = page.locator('.dl-pr-dots');
    const style = await dots.evaluate(el => { const s = getComputedStyle(el); return { sb: s.scrollbarWidth, snap: s.scrollSnapType, overflow: s.overflowX, scrollbarH: el.offsetHeight - el.clientHeight }; });
    assert.deepEqual(style, { sb: 'none', snap: 'none', overflow: 'auto', scrollbarH: 0 }, `${label}横条不显示滚动条、不吸附`);
    assert.ok(await dots.evaluate(el => el.scrollWidth > el.clientWidth), `${label} 40 步时横条可滚动`);
    assert.equal(await dots.evaluate(el => el.scrollLeft), 0);
    await pickToc(page, 40);
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.step === '40');
    await page.waitForFunction(() => { const d = document.querySelector('.dl-pr-dots'); return Math.abs(d.scrollLeft - (d.scrollWidth - d.clientWidth)) <= 1; }, null, { timeout: 4000 });
    const before = await dots.evaluate(el => el.scrollLeft);
    const visible = await dots.evaluate(el => { const r = el.getBoundingClientRect();
      return [...el.querySelectorAll('.dl-pr-dot')].map(d => ({ id: d.dataset.step, r: d.getBoundingClientRect() })).filter(d => d.r.left >= r.left && d.r.right <= r.right).map(d => d.id); });
    const target = visible[2];
    await page.locator(`.dl-pr-dot[data-step="${target}"]`).click();
    await page.waitForFunction(id => document.querySelector('.dl-pr-card')?.dataset.step === id, target);
    await uiSettled(page);
    assert.ok(Math.abs(await dots.evaluate(el => el.scrollLeft) - before) <= 1.5, `${label}点击可见项不移动横条`);
    // 前一项本来就在可视区：切步不滚动。
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(id => document.querySelector('.dl-pr-card')?.dataset.step === String(Number(id) + 1), target);
    await uiSettled(page);
    assert.ok(Math.abs(await dots.evaluate(el => el.scrollLeft) - before) <= 1.5, `${label}高亮仍在可视区内时不滚动`);
    if (touch) {
      // 触屏手指拖动是原生连续滚动：滑动不切步。
      const step = await stepOf(page);
      await dots.evaluate(el => el.scrollTo({ left: 0 }));
      await uiSettled(page);
      assert.equal(await stepOf(page), step, 'iPad 滑动横条不切步');
    }
    if (!touch) {
      for (const [zoom, text, limit] of [[0.11, '缩小', 0.1], [29, '放大', 30]]) {
        await page.evaluate(value => window.__dlApi.updateScene({ appState: { zoom: { value } } }), zoom);
        const button = page.getByRole('button', { name: text, exact: true });
        await button.click(); await cameraSettled(page);
        assert.equal((await camera())[2], limit, `「${text}」停在缩放边界 ${limit}`);
        await button.click(); await cameraSettled(page);
        assert.equal((await camera())[2], limit, `重复「${text}」不越过缩放边界 ${limit}`);
      }
    }
    console.log('minimal-ui ' + label + ': a=0, bc=animated, blank/Esc=0');
    await h.closePage(page);
  }

  // prefers-reduced-motion：静态虚线。
  const page = await h.openPage({ viewport: { width: 1440, height: 900 }, fixture: data });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.dl-pr-card').waitFor({ state: 'visible' });
  await waitNarration(page);
  await checkFirstFrame(page, '减少动态效果');
  await pickToc(page, 2);
  await waitFlow(page, ['bc']);
  assert.equal(await stepOf(page), '2', '减少动态效果时也检查第二步');
  const dash = page.locator('.dl-edge-flow-dash[data-edge="bc"]');
  assert.equal(await page.locator('.dl-edge-flow-dash').count(), 1, '第二步仅 bc 有虚线');
  assert.notEqual(await dash.evaluate(el => getComputedStyle(el).strokeDasharray), 'none');
  assert.equal(await dash.evaluate(el => getComputedStyle(el).animationName), 'none', '减少动态效果时只显示静态虚线');
  console.log('minimal-ui reduced-motion: a=0, bc=static');
  await h.closePage(page);
}
