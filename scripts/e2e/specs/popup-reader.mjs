import { cameraSettled, canvasPoint, pointerClick, waitNarration, pickToc, movePointFrame, uiSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { popupFixture, legacyPopupFixture } from '../popup-fixture.mjs';

export const name = 'popup-reader';
export const tier = 'fast';
export const timeoutMs = 180000;

const progress = (page, text) => page.waitForFunction(text => document.querySelector('.dl-pr-count')?.textContent === text, text);
const camera = page => page.evaluate(() => { const s = window.__dlApi.getAppState(); return { scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom }; });

// Independent screen projection: assert every highlighted subject and bound label
// against the real dialog rectangle, rather than reusing its placement function.
async function unobscured(page, ids) {
  await cameraSettled(page);
  await page.locator('.dl-pr-card').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('.dl-pr-card').getAnimations().every(a => a.playState !== 'running'));
  const proof = await page.evaluate(ids => {
    const s = window.__dlApi.getAppState(), z = Number(s.zoom.value), card = document.querySelector('.dl-pr-card');
    const p = card.getBoundingClientRect();
    const elements = window.__dlApi.getSceneElements().filter(e => !e.isDeleted && !e.customData?.dlDecor && !e.customData?.dlModuleChip && (ids.includes(e.id) || ids.includes(e.containerId)));
    return { oversized: card.dataset.oversized, side: card.dataset.side,
      overlap: elements.filter(e => {
        const points = (e.points || [[0, 0], [e.width, e.height]]).map(([x, y]) => [(e.x + x + s.scrollX) * z + s.offsetLeft, (e.y + y + s.scrollY) * z + s.offsetTop]);
        const left = Math.min(...points.map(p => p[0])), right = Math.max(...points.map(p => p[0]));
        const top = Math.min(...points.map(p => p[1])), bottom = Math.max(...points.map(p => p[1]));
        return p.left < right && p.right > left && p.top < bottom && p.bottom > top;
      }).map(e => e.id), count: elements.length };
  }, ids);
  assert.ok(proof.count, '实际高亮对象必须存在');
  assert.equal(proof.oversized, 'false', '这一验收使用普通大小的具体锚点');
  assert.deepEqual(proof.overlap, [], '弹框矩形与当前高亮元素的屏幕包围盒不相交');
}

export async function run(h) {
  const fixture = await popupFixture();
  for (const [viewport, touch] of [[{ width: 1440, height: 900 }, false], [{ width: 1180, height: 820 }, true], [{ width: 1024, height: 768 }, true]]) {
    const page = await h.openPage({ viewport, touch, fixture });
    const card = page.locator('.dl-pr-card');
    await progress(page, '第 1 步');
    assert.equal(await page.locator('.dl-panel, .dl-reader, .dl-panel-resize, .dl-expand-all, .dl-toc-mini').count(), 0, '右栏及开关已删除');
    assert.equal(await page.locator('.dl-pr-title').innerText(), '准备和处理', '标题不带编号');
    assert.equal(await card.getAttribute('role'), 'dialog');
    assert.equal(await card.getAttribute('aria-labelledby'), 'dl-reader-title');
    assert.equal(await card.getAttribute('aria-describedby'), 'dl-reader-summary');
    assert.notEqual(await card.getAttribute('aria-modal'), 'true');
    assert.equal(await page.locator('.dl-pr-body').count(), 1, '默认直接显示完整正文');
    assert.equal(await page.locator('.dl-pr-more').count(), 0, '没有展开/收起按钮');
    assert.ok(await page.locator('#dl-reader-summary').evaluate(el => el.getBoundingClientRect().width <= 1), '摘要只给读屏当描述，视觉上不再单独占一层');
    assert.equal(await page.locator('.dl-pr-close, .dl-pr-foot').count(), 0, '没有关闭按钮和底栏（11-11 09:35）');
    assert.equal(await card.locator('.dl-pr-nav, .dl-pr-prev, .dl-pr-next, .dl-reading-nav').count(), 0, '讲解卡标题行不再放上下切换按钮');
    await unobscured(page, ['a']);

    const wrap = page.locator('.canvas-wrap');
    await wrap.focus();
    await page.keyboard.press('ArrowDown'); await progress(page, '第 1 步 · 子点 1/2');
    assert.equal(await wrap.evaluate(el => document.activeElement === el), true, '切步打开弹框不能抢焦点');
    await unobscured(page, ['a']);
    // Tab must reach a real control in the nonmodal dialog.
    for (let i = 0; i < 25 && !await card.evaluate(el => el.contains(document.activeElement)); i++) await page.keyboard.press('Tab');
    assert.equal(await card.evaluate(el => el.contains(document.activeElement)), true, 'Tab 可以进入弹框');
    assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none', '不显示生硬焦点环');
    await waitNarration(page);
    assert.equal(await card.locator('[aria-expanded]').count(), 0, '卡片里没有展开态');
    const body = page.locator('.dl-pr-body');
    assert.ok(await body.locator('p').count() > 10, '默认显示完整 Markdown');
    assert.doesNotMatch(await body.locator(':scope > p, .dl-pr-sec.on > p').first().innerText(), /^准备输入/, '子点正文开头不重复标题');
    assert.ok(await body.locator('li').count() >= 2, '保留分析与列表');
    assert.equal(await body.locator('.dl-analysis, .dl-analysis-tag').count(), 0, '分析不单独成块、没有标签');
    assert.ok(await body.evaluate(el => el.scrollHeight > el.clientHeight), '全文在卡片内滚动');
    {
      const box = await card.boundingBox();
      assert.ok(box.height <= viewport.height * 0.45 + 1 && box.height <= 441, `卡片最大高度约为视口 45%（实际 ${box.height}）`);
      assert.ok(box.width > box.height, '满正文时仍是扁长横向卡片');
      assert.equal(await body.getAttribute('data-more'), 'true', '下面还有内容时底部渐隐');
      assert.notEqual(await body.evaluate(el => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage), 'none', '渐隐用遮罩实现');
    }
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForFunction(() => document.querySelector('.dl-pr-body')?.dataset.more === 'false');
    const head = await page.evaluate(() => {
      const vis = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && !String(s.clipPath).includes('inset');
      };
      return {
        titleVisible: vis(document.querySelector('#dl-reader-title')),
        countVisible: vis(document.querySelector('.dl-pr-count')),
        titleText: document.querySelector('#dl-reader-title')?.textContent?.trim() ?? '',
      };
    });
    assert.equal(head.countVisible, true, '正文滚动时进度保持可见');
    assert.ok(head.titleText, '读屏标题仍在');
    assert.equal(head.titleVisible, false, 'deck 模式卡片头不重复展示当前小节标题');
    // 连续滑动：滑到底，滚动跟随把当前子点换成最后一个（1.2 → 高亮 b），卡片不压住新高亮。
    await progress(page, '第 1 步 · 子点 2/2');
    await unobscured(page, ['b']);
    assert.equal(await body.getAttribute('data-more'), 'false', '读到底部后底部不再渐隐');
    assert.equal(await body.getAttribute('data-more-top'), 'true', '滚离顶部后顶部渐隐');
    assert.doesNotMatch(await body.evaluate(el => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage), /rgba\(0,\s*0,\s*0,\s*0\)\)$/, '读到底部后底端不透明');
    await pickToc(page, 1);
    await wrap.focus();
    await page.keyboard.press('ArrowDown'); await progress(page, '第 1 步 · 子点 1/2');
    await page.keyboard.press('ArrowDown'); await progress(page, '第 1 步 · 子点 2/2');
    await page.keyboard.press('ArrowDown'); await progress(page, '第 1 步 · 子点 2/2');
    await page.keyboard.press('ArrowUp'); await progress(page, '第 1 步 · 子点 1/2');
    await movePointFrame(page, 1); await unobscured(page, ['b']);
    assert.equal(await page.locator('.dl-pr-count').innerText(), '第 1 步 · 子点 1/2', '切取景不改变子点进度');

    // Desktop pointer and iPad hasTouch tap both reuse canvasPick.
    await pointerClick(page, await canvasPoint(page, 'b'), touch);
    await card.waitFor({ state: 'visible' });
    const picked = await card.boundingBox(); assert.ok(picked, '点节点就在节点旁弹出');
    await page.keyboard.press('Escape'); assert.equal(await card.count(), 0, 'Esc 关闭弹框');
    await pointerClick(page, await canvasPoint(page, 'b'), touch); await card.waitFor({ state: 'visible' });
    await pointerClick(page, await canvasPoint(page), touch); assert.equal(await card.count(), 0, '点画布空白关闭弹框');
    const dot = page.locator('.dl-pr-dot[data-step="2"]');
    if (touch) await dot.tap(); else await dot.click();
    await progress(page, '第 2 步'); await unobscured(page, ['c']);
    assert.equal(await dot.getAttribute('aria-current'), 'step');
    assert.match(await dot.getAttribute('aria-label'), /^第 2 步：/);

    const tocButton = page.getByRole('button', { name: '目录', exact: true });
    if (touch) await tocButton.tap(); else await tocButton.click();
    assert.equal(await tocButton.getAttribute('aria-current'), 'true');
    assert.equal(await page.locator('.dl-pr-toc .dl-toc-idx').count(), 0, '目录不显示编号');
    assert.equal(await page.locator('.dl-pr-toc .dl-toc-row[aria-current="true"]').count(), 1);
    await page.locator('.dl-pr-toc .dl-toc-sub[data-point="prepare"]').click(); await progress(page, '第 1 步 · 子点 1/2');
    assert.equal(await page.locator('.dl-pr-toc').count(), 0, '目录跳转后收起');
    await tocButton.click(); await page.keyboard.press('Escape');
    assert.equal(await tocButton.evaluate(el => document.activeElement === el), true, '关闭目录后焦点回入口');
    assert.equal(await card.count(), 1, '一次 Esc 只关闭目录');
    // 右上角只有设置（夜间模式收在里面）和连接状态；底部胶囊不再有夜间切换。
    assert.equal(await page.locator('.dl-pr-bar .theme-toggle').count(), 0, '底部胶囊不放夜间切换');
    assert.deepEqual(await page.locator('.dl-corner > *').evaluateAll(els => els.map(el => el.className)), ['dl-settings'], '本地模式右上角只有设置');
    const settings = page.getByRole('button', { name: '设置', exact: true });
    if (touch) await settings.tap(); else await settings.click();
    assert.equal(await settings.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#dl-settings-menu').getByText('外观', { exact: true }).count(), 1, '设置里叫「外观」');
    assert.equal(await page.locator('#dl-settings-menu').getByText('回到第一步').count(), 0, '回到第一步已删除');
    const darkItem = page.getByRole('radio', { name: '暗色', exact: true });
    assert.equal(await darkItem.getAttribute('aria-checked'), 'false');
    if (touch) await darkItem.tap(); else await darkItem.click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && window.__dlApi.getAppState().theme === 'dark');
    assert.equal(await darkItem.getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#dl-settings-menu').count(), 0, 'Esc 关闭设置菜单');
    assert.equal(await settings.evaluate(el => document.activeElement === el), true, '关闭菜单后焦点回设置按钮');
    assert.equal(await card.count(), 1, '关闭设置菜单的 Esc 不关讲解弹框');

    // A screen-visible 40%-wide anchor: the full-text card (max ~45% height) must still sit beside it unobscured.
    await pickToc(page, 1, 'prepare'); await cameraSettled(page);
    await page.evaluate(() => {
      const api = window.__dlApi, e = api.getSceneElements().find(e => e.id === 'a');
      const z = 400 / e.width;
      api.updateScene({ appState: { zoom: { value: z }, scrollX: 300 / z - e.x, scrollY: 250 / z - e.y } });
    });
    await card.waitFor({ state: 'visible' });
    await waitNarration(page); await unobscured(page, ['a']);
    assert.ok(await page.locator('.dl-pr-body').evaluate(el => el.scrollHeight > el.clientHeight), '大锚点旁也是完整正文，超出部分卡内滚动');
    assert.ok((await card.boundingBox()).height >= 219, '为避开当前元素压矮卡片时不低于最小高度');
    if (await card.evaluate(el => !!el.style.maxHeight)) {
      // 压矮的卡片读到底部后再平移画布：重新量高度不能把阅读位置往回夹。
      // Chromium 同一任务内会把被夹的 scrollTop 自己还原，所以这里只是回归护栏；WebKit（iPad Safari）会真夹，靠 measure 里的 keepTop 还原。
      // 连续滑动：滑到底先让滚动跟随换完子点、卡片稳定，再记底部位置。
      await page.locator('.dl-pr-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
      await progress(page, '第 1 步 · 子点 2/2'); await cameraSettled(page); await uiSettled(page);
      const bottomTop = await page.locator('.dl-pr-body').evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
      for (const dx of [3, -3, 2]) {
        await page.evaluate(d => { const s = window.__dlApi.getAppState(); window.__dlApi.updateScene({ appState: { scrollX: s.scrollX + d / s.zoom.value } }); }, dx);
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      }
      assert.ok(Math.abs(await page.locator('.dl-pr-body').evaluate(el => el.scrollTop) - bottomTop) <= 2, '压矮的卡片在平移画布后保持阅读位置');
      // 连续滑动：滑到底会让滚动跟随换到最后一个子点；滑回顶部回到 1.1，后面继续验它的锚点。
      await page.locator('.dl-pr-body').evaluate(el => { el.scrollTop = 0; });
      await progress(page, '第 1 步 · 子点 1/2'); await cameraSettled(page);
    }
    const before = await card.boundingBox(), saved = await camera(page);
    const blank = await canvasPoint(page);
    await page.mouse.move(blank.x, blank.y); await page.mouse.down();
    await page.mouse.move(blank.x + 100, blank.y + 80, { steps: 12 }); await page.mouse.up();
    await cameraSettled(page);
    const after = await card.boundingBox();
    assert.notDeepEqual(await camera(page), saved, '真实拖动确实移动画布');
    assert.ok(!await card.isVisible() || Math.abs(after.x - before.x) > 2 || Math.abs(after.y - before.y) > 2, '拖动画布后弹框跟随锚点或收起');
    // Exact off-screen/return checks retain the same dialog state.
    const current = await camera(page);
    await page.evaluate(s => window.__dlApi.updateScene({ appState: { ...s, scrollX: s.scrollX - 5000 } }), current);
    await card.waitFor({ state: 'hidden' });
    await page.evaluate(s => window.__dlApi.updateScene({ appState: s }), saved);
    await card.waitFor({ state: 'visible' }); await unobscured(page, ['a']);
    const z0 = (await camera(page)).zoom.value;
    const zoomAt = await canvasPoint(page);
    await page.mouse.move(zoomAt.x, zoomAt.y); await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control');
    await page.waitForFunction(z => window.__dlApi.getAppState().zoom.value !== z, z0);
    assert.ok(await card.count(), '缩放不会销毁讲解状态');
    await pickToc(page, 2); await progress(page, '第 2 步'); await unobscured(page, ['c']);

    // At >45% viewport size the anchor has no useful pointed edge.
    await page.evaluate(() => {
      const api = window.__dlApi, s = api.getAppState(), e = api.getSceneElements().find(e => e.id === 'c');
      const z = s.width / e.width * .6;
      api.updateScene({ appState: { zoom: { value: z }, scrollX: s.width / z / 2 - e.x - e.width / 2, scrollY: s.height / z / 2 - e.y - e.height / 2 } });
    });
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.oversized === 'true');
    // 01:16 + review #405：大范围也先贴边；贴边都会盖住它时才去角落（无尖角）。两种情况都不能盖住当前元素、不压工具条。
    const fallback = await card.boundingBox(), bar = await page.locator('.dl-pr-bar').boundingBox();
    const big = await page.evaluate(() => { const s = window.__dlApi.getAppState(), z = Number(s.zoom.value), e = window.__dlApi.getSceneElements().find(e => e.id === 'c');
      return { x: (e.x + s.scrollX) * z + s.offsetLeft, y: (e.y + s.scrollY) * z + s.offsetTop, width: e.width * z, height: e.height * z }; });
    const hit = fallback.x < big.x + big.width && fallback.x + fallback.width > big.x && fallback.y < big.y + big.height && fallback.y + fallback.height > big.y;
    const side = await card.getAttribute('data-side');
    if (side === 'none') assert.ok(fallback.x + fallback.width >= viewport.width - 30 || fallback.x <= 30, '大锚点去角落时贴在视口角上');
    else assert.equal(hit, false, '大锚点贴边时不盖住它');
    assert.ok(fallback.y + fallback.height < bar.y, '大锚点浮层在工具条上方');
    await pickToc(page, 1); await waitNarration(page);
    await page.locator('.dl-pop-sub[data-point="overview"]').click(); await progress(page, '第 1 步');
    assert.doesNotMatch(await page.locator('.dl-pr-title').innerText(), /^\d/);
    assert.doesNotMatch(await page.locator('.app').innerText(), /课程|本课|后续课/, '界面无课程措辞');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await card.evaluate(el => getComputedStyle(el).animationName), 'none', '支持 reduced motion');
    await h.closePage(page);
  }
  const legacy = await h.openPage({ viewport: { width: 1180, height: 820 }, fixture: await legacyPopupFixture() });
  await pickToc(legacy, 1, 'legacy'); await cameraSettled(legacy);
  assert.ok(await legacy.evaluate(() => window.__dlFrames.count > 1), '遗留长连线需要多个可读取景');
  assert.ok(await legacy.evaluate(() => window.__dlApi.getSceneElements().find(e => e.id === 'bc').strokeWidth > 2), '第二条长连线仍是真实高亮');
  await unobscured(legacy, ['ab', 'bc']);
  const initial = await legacy.evaluate(() => ({ count: window.__dlFrames.count, label: window.__dlFrames.label }));
  await movePointFrame(legacy, 1); await cameraSettled(legacy);
  assert.equal(await legacy.evaluate(() => window.__dlFrames.count), initial.count, '弹框换侧不能改变遗留子点总景数');
  await movePointFrame(legacy, -1); await cameraSettled(legacy);
  assert.deepEqual(await legacy.evaluate(() => ({ count: window.__dlFrames.count, label: window.__dlFrames.label })), initial, '返回仍是原来的取景主体和顺序');
  await unobscured(legacy, ['ab', 'bc']);
  await h.closePage(legacy);

  // review #404 第 3 条：点对象 → 点正文里的看图链接，锚点换成新对象，正文和阅读位置保持不动。
  const keep = await h.openPage({ viewport: { width: 1440, height: 900 }, fixture: await popupFixture() });
  await pickToc(keep, 1, 'prepare'); await cameraSettled(keep);
  await pointerClick(keep, await canvasPoint(keep, 'a')); await cameraSettled(keep);
  await waitNarration(keep);
  const link = keep.locator('.dl-pr-body .dl-view-link').first();
  assert.ok(await link.count(), '正文里有看图链接');
  const readAt = await keep.locator('.dl-pr-body').evaluate(el => { el.scrollTop = Math.min(30, el.scrollHeight - el.clientHeight); el.dispatchEvent(new Event('scroll')); return el.scrollTop; });
  await link.scrollIntoViewIfNeeded(); const linkAt = await keep.locator('.dl-pr-body').evaluate(el => el.scrollTop);
  await link.click(); await cameraSettled(keep);
  assert.equal(await keep.locator('.dl-pr-body').count(), 1, '同一子点内看图不卸载正文');
  assert.ok(Math.abs(await keep.locator('.dl-pr-body').evaluate(el => el.scrollTop) - linkAt) <= 2, `同一子点内看图保持阅读位置（${readAt}→${linkAt}）`);
  assert.equal(await keep.locator('.dl-pr-card').evaluate(el => el.style.visibility), 'visible', '换锚点后卡片可见');
  // 正文字号跟卡片走（review #404 第 4 条）。
  assert.equal(await keep.locator('.dl-pr-body').evaluate(el => getComputedStyle(el).fontSize), '15px', '桌面正文 15px');
  await h.closePage(keep);

  const anchored = await legacyPopupFixture();
  const step = anchored.lesson.steps[0];
  step.narration = '观察[远处产物](node:c)。';
  step.frames = [
    { id: 'input', title: '备料', text: '准备输入。', anchor: 'a', focus: ['a', 'ab', 'c'] },
    { id: 'process', title: '处理', text: '处理输入。', anchor: 'b', focus: ['b', 'bc'] },
  ];
  const named = await h.openPage({ fixture: anchored, viewport: { width: 1024, height: 768 }, touch: true });
  await pickToc(named, 1); await waitNarration(named);
  const flow = () => named.locator('.dl-edge-flow-dash').evaluateAll(paths => paths.map(p => p.dataset.edge));
  const firstFlow = await flow();
  await movePointFrame(named, 1); await waitNarration(named);
  const secondFlow = await flow();
  await named.locator('.dl-pr-body').getByText('远处产物', { exact: true }).click();
  await cameraSettled(named);
  const visible = await named.evaluate(() => {
    const api = window.__dlApi, s = api.getAppState(), z = s.zoom.value;
    const label = api.getSceneElements().find(el => el.type === 'text' && el.containerId === 'c' && !el.isDeleted);
    if (!label) return false;
    const x = (label.x + s.scrollX) * z + s.offsetLeft, y = (label.y + s.scrollY) * z + s.offsetTop;
    const right = x + label.width * z, bottom = y + label.height * z;
    const card = document.querySelector('.dl-pr-card').getBoundingClientRect();
    return x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight
      && (right <= card.left || x >= card.right || bottom <= card.top || y >= card.bottom);
  });
  assert.deepEqual({ firstFlow, secondFlow, visible }, { firstFlow: ['ab'], secondFlow: ['bc'], visible: true },
    '动线跟随两景的说明，点击远处产物后标签完整可见且不被卡片遮住');
  await h.closePage(named);

  // 短步（整步内容一屏装下、不可滚动）：滚轮切子点且不漏到底层画布、点击非当前小节切子点、
  // 标题/竖点提示剥离反引号、首竖点显示第 1 子点标题、鼠标点正文不出现蓝框。
  const shortFixture = await popupFixture();
  shortFixture.lesson.steps[0].points = [
    { id: 'short_1', title: '缓存键按 `scope` 隔离', focus: ['a'], text: '不同流的缓存分开存放。' },
    { id: 'short_2', title: '写失败直接提示', focus: ['b'], text: '打开超时或配额不足时保留最后有效内容。' },
  ];
  const shortPage = await h.openPage({ viewport: { width: 1440, height: 900 }, fixture: shortFixture });
  await pickToc(shortPage, 1, 'short_1'); await cameraSettled(shortPage); await uiSettled(shortPage);
  const shortBody = shortPage.locator('.dl-pr-body');
  assert.ok(await shortBody.evaluate(el => el.scrollHeight <= el.clientHeight + 2), '短步两子点一屏装下（不可滚动）');
  assert.equal(await shortPage.locator('.dl-pr-sec-title').first().innerText(), '缓存键按 scope 隔离', '小节标题剥离内联反引号');
  assert.equal(await shortPage.locator('.dl-pr-vdot').first().getAttribute('title'), '缓存键按 scope 隔离', '右侧第 1 个竖点提示为第 1 子点标题且无反引号');
  // 鼠标点正文不显示焦点蓝框。
  const bodyBox = await shortBody.boundingBox();
  await shortPage.mouse.click(bodyBox.x + 16, bodyBox.y + 16);
  assert.equal(await shortBody.evaluate(el => getComputedStyle(el).outlineStyle), 'none', '鼠标点击正文不弹出焦点轮廓');
  // 滚轮向下切换子点（1/2 → 2/2），且边界方向继续滚不会漏到底层画布误平移。
  await shortPage.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  await shortPage.mouse.wheel(0, 60);
  await progress(shortPage, '第 1 步 · 子点 2/2');
  await cameraSettled(shortPage);
  const camAtEnd = await camera(shortPage);
  await shortPage.mouse.wheel(0, 120);
  await uiSettled(shortPage);
  assert.deepEqual(await camera(shortPage), camAtEnd, '短步卡片末尾继续滚轮不漏到底层画布');
  // 点击非当前小节（第 1 节）切回 1/2。
  await shortPage.locator('.dl-pr-sec[data-point="short_1"] .dl-pr-sec-title').click();
  await progress(shortPage, '第 1 步 · 子点 1/2');
  await h.closePage(shortPage);
}
