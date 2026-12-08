import assert from 'node:assert/strict';
import { cameraSettled, uiSettled } from '../helpers.mjs';

// 设置 → 快捷键（2026-11-13）：点开才显示列表；中英双语；Mac 显示 ⌘；
// 列表里每一项都要真的生效（下面逐项操作核对），嵌入模式不列滚轮（#168 滚轮交给宿主网页）。
export const name = 'settings-shortcuts';
export const tier = 'fast';
export const timeoutMs = 120000;

const SHOTS = process.env.SHORTCUT_SHOTS; // 设了就把展开后的截图存到这个目录（验收用）
const ALL = ['kbStep', 'kbPoint', 'kbDiagram', 'kbHistory', 'kbSearch', 'kbClose', 'kbZoom', 'kbScrollY', 'kbScrollX', 'kbPan', 'kbNode', 'kbEdge'];

async function openShortcuts(page, { settings, shortcuts }) {
  await page.getByRole('button', { name: settings, exact: true }).click();
  const toggle = page.getByRole('button', { name: shortcuts, exact: true });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', '快捷键列表默认收起');
  assert.equal(await page.locator('#dl-shortcuts').count(), 0, '收起时不渲染列表');
  // 用真实鼠标点：locator.click 的 CDP 滚动会把 overflow:hidden 的 .canvas-wrap 卷走（真实点击不会），截图就错位了。
  const b = await toggle.boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.locator('#dl-shortcuts').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.canvas-wrap').evaluate(el => el.scrollTop), 0, '展开快捷键不应卷动画布容器');
  await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || !a.effect?.target?.closest?.('.dl-settings')));
  await uiSettled(page);
  return page.locator('#dl-shortcuts .dl-shortcut').evaluateAll(rows => rows.map(r => ({ key: r.dataset.key, keys: r.querySelector('dt').textContent, desc: r.querySelector('dd').textContent })));
}

const cam = page => page.evaluate(() => { const s = window.__dlApi.getAppState(); return { x: s.scrollX, y: s.scrollY, z: Number(s.zoom.value) }; });
const card = page => page.evaluate(() => { const c = document.querySelector('.dl-pr-card'); return c ? { step: c.dataset.step, point: c.dataset.point, title: c.querySelector('#dl-reader-title')?.textContent } : null; });

export async function run(h) {
  // 中文 / Linux：显示 Ctrl。
  const page = await h.openPage({ viewport: { width: 1440, height: 900 },
    initScript: () => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Linux x86_64' }); } });
  await cameraSettled(page);
  const zh = await openShortcuts(page, { settings: '设置', shortcuts: '快捷键' });
  assert.deepEqual(zh.map(r => r.key), ALL, `列表项：${JSON.stringify(zh)}`);
  const byKey = Object.fromEntries(zh.map(r => [r.key, r]));
  assert.equal(byKey.kbZoom.keys, 'Ctrl+滚轮'); assert.equal(byKey.kbStep.keys, '←→'); assert.equal(byKey.kbClose.keys, 'Esc');
  assert.equal(byKey.kbStep.desc, '上一步 / 下一步');
  const menu = await page.locator('#dl-settings-menu').boundingBox();
  assert.ok(menu.x >= 0 && menu.y >= 0 && menu.y + menu.height <= 900, `展开后菜单应在视口内：${JSON.stringify(menu)}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/shortcuts-zh.png` });
  await page.keyboard.press('Escape'); // 先关设置菜单
  await page.locator('#dl-settings-menu').waitFor({ state: 'detached' });

  // 逐项核对列表里的操作确实生效。
  await page.locator('.canvas-wrap').focus();
  const c0 = await card(page);
  await page.keyboard.press('ArrowRight'); await uiSettled(page);
  const c1 = await card(page);
  assert.notEqual(c1.step, c0.step, `→ 应切到下一步：${JSON.stringify([c0, c1])}`);
  await page.keyboard.press('ArrowLeft'); await uiSettled(page);
  assert.equal((await card(page)).step, c0.step, '← 应回到上一步');
  await page.keyboard.press('ArrowRight'); await uiSettled(page);
  const p0 = await card(page);
  await page.keyboard.press('ArrowDown'); await uiSettled(page);
  const p1 = await card(page);
  assert.ok(p1.step === p0.step && p1.point !== p0.point, `↓ 应在本步内换子点：${JSON.stringify([p0, p1])}`);
  await page.keyboard.press('ArrowUp'); await uiSettled(page);
  assert.equal((await card(page)).point, p0.point, '↑ 应回到上一个子点');
  const d0 = await page.evaluate(() => window.__dlDiag.current);
  const beforeSwitch = await card(page);
  assert.equal(await page.locator('.dl-diagram-dot').count(), 0, '顶部分图标签不渲染分类圆点');
  await page.keyboard.press('2'); await uiSettled(page);
  const d1 = await page.evaluate(() => [window.__dlDiag.current, window.__dlDiag.list.map(d => d.id ?? d)]);
  assert.ok(d1[0] !== d0 && d1[0] === (d1[1][1]?.id ?? d1[1][1]), `数字 2 应切到第 2 张图：${JSON.stringify({ d0, d1 })}`);
  // 跨图历史后退与前进：Alt+← / Ctrl+[ 回到上一张图原步，Alt+→ / Ctrl+] 再次前进。
  await page.keyboard.press('Alt+ArrowLeft'); await cameraSettled(page);
  assert.equal(await page.evaluate(() => window.__dlDiag.current), d0, 'Alt+← 应跨图退回上一张图');
  assert.equal((await card(page))?.step, beforeSwitch.step, 'Alt+← 应恢复原步骤');
  await page.keyboard.press('Alt+ArrowRight'); await cameraSettled(page);
  assert.equal(await page.evaluate(() => window.__dlDiag.current), d1[0], 'Alt+→ 应跨图前进回第 2 张图');
  await page.keyboard.press('Control+['); await cameraSettled(page);
  assert.equal(await page.evaluate(() => window.__dlDiag.current), d0, 'Ctrl+[ 应后退回上一张图');
  await page.keyboard.press('Control+]'); await cameraSettled(page);
  assert.equal(await page.evaluate(() => window.__dlDiag.current), d1[0], 'Ctrl+] 应前进回第 2 张图');
  // 鼠标点分图标签后无焦点环且不吞掉后续方向键。
  await page.locator('.dl-diagram-tab').first().click(); await cameraSettled(page);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.dl-diagram-tab.on')).outlineStyle), 'none', '点击分图标签后无焦点环');
  const stepAfterTabClick = (await card(page))?.step;
  await page.keyboard.press('ArrowRight'); await uiSettled(page);
  assert.notEqual((await card(page))?.step, stepAfterTabClick, '鼠标点分图标签后方向键仍可切步');
  await page.keyboard.press('1'); await cameraSettled(page);
  assert.ok(await card(page), 'Esc 之前应有讲解卡片');
  // 站内检索（Ctrl+K）：打开无焦点环，Esc 只关检索不关讲解卡；搜索某步骤并回车跳转成功。
  await page.keyboard.press('Control+k');
  await page.locator('#dl-search-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.dl-search-input').evaluate(el => getComputedStyle(el).outlineStyle), 'none', '检索输入框无焦点环');
  await page.keyboard.press('Escape');
  await page.locator('#dl-search-dialog').waitFor({ state: 'detached' });
  assert.ok(await card(page), 'Esc 关闭检索浮层时不应关掉讲解卡片');
  const beforeSearchDiag = await page.evaluate(() => window.__dlDiag.current);
  const beforeSearchStep = (await card(page))?.step;
  const targetStep = h.fixture.lesson.steps.at(-1);
  const queryTitle = targetStep.title.replace(/^\d+\.\s*/, '').trim();
  await page.keyboard.press('Control+k');
  await page.locator('.dl-search-input').fill(queryTitle);
  await page.keyboard.press('Enter');
  await page.locator('#dl-search-dialog').waitFor({ state: 'detached' });
  await cameraSettled(page);
  assert.equal((await card(page))?.step, String(targetStep.id), `Ctrl+K 检索应跳转到目标步骤 ${targetStep.id}`);
  await page.keyboard.press('Alt+ArrowLeft'); await cameraSettled(page);
  assert.equal(await page.evaluate(() => window.__dlDiag.current), beforeSearchDiag, '搜索跨图跳转后一次 Alt+← 应退回原图');
  assert.equal((await card(page))?.step, beforeSearchStep, '搜索跳转后一次 Alt+← 应退回原步骤');
  await page.keyboard.press('1'); await cameraSettled(page);
  await page.keyboard.press('Escape'); await uiSettled(page);
  assert.equal(await card(page), null, 'Esc 应关闭讲解卡片');

  // 滚轮：Ctrl+滚轮缩放、滚轮上下移动、Shift+滚轮左右移动；拖动平移。
  const blank = await page.evaluate(() => {
    const hit = window.__dlPick.sceneHit;
    for (let y = innerHeight - 120; y > 200; y -= 10) for (let x = innerWidth - 200; x > 300; x -= 10)
      if (document.elementFromPoint(x, y)?.tagName === 'CANVAS' && document.elementFromPoint(x - 120, y - 60)?.tagName === 'CANVAS' && !hit(x, y)) return { x, y };
    return null;
  });
  assert.ok(blank, '找不到空白画布');
  await page.mouse.move(blank.x, blank.y);
  let a = await cam(page);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -200); await page.keyboard.up('Control'); await uiSettled(page);
  let b = await cam(page);
  assert.ok(b.z > a.z, `Ctrl+滚轮应放大：${JSON.stringify([a, b])}`);
  a = b; await page.mouse.wheel(0, 200); await uiSettled(page); b = await cam(page);
  assert.ok(b.y !== a.y && b.x === a.x && b.z === a.z, `滚轮应上下移动画布：${JSON.stringify([a, b])}`);
  a = b; await page.keyboard.down('Shift'); await page.mouse.wheel(0, 200); await page.keyboard.up('Shift'); await uiSettled(page); b = await cam(page);
  assert.ok(b.x !== a.x && b.y === a.y && b.z === a.z, `Shift+滚轮应左右移动画布：${JSON.stringify([a, b])}`);
  a = b; await page.mouse.move(blank.x, blank.y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(blank.x - 20 * i, blank.y - 10 * i);
  await page.mouse.up(); await uiSettled(page); b = await cam(page);
  assert.ok(Math.abs((a.x - b.x) * a.z - 120) <= 2 && Math.abs((a.y - b.y) * a.z - 60) <= 2 && b.z === a.z, `拖动应平移画布：${JSON.stringify([a, b])}`);

  // 点框、点连线（实线）：打开讲的正是它的卡片。流动虚线点了是在两端的框间切换，由 line-click-jump 覆盖。
  const lesson = h.fixture.lesson;
  const about = (stepId, pointId, id) => {
    const st = lesson.steps.find(x => String(x.id) === String(stepId)), pt = st?.points?.find(x => x.id === pointId);
    return [...(pt?.focus ?? []), ...(pointId ? [] : st?.focus ?? [])].includes(id);
  };
  for (const kind of ['node', 'edge']) {
    await page.keyboard.press('Escape'); await uiSettled(page);
    await page.getByRole('button', { name: '看全图', exact: true }).click(); await cameraSettled(page);
    assert.equal(await card(page), null, 'Esc 后应没有讲解卡片');
    const ids = kind === 'node' ? lesson.nodes.map(n => n.id) : lesson.edges.map(e => e.id);
    const spot = await page.evaluate(ids => {
      const hit = window.__dlPick.sceneHit, flowing = (document.querySelector('.canvas-wrap')?.getAttribute('data-edge-flow') ?? '').split(/\s+/);
      for (let y = 90; y < innerHeight - 20; y += 4) for (let x = 10; x < innerWidth - 10; x += 4) {
        if (document.elementFromPoint(x, y)?.tagName !== 'CANVAS') continue;
        const id = hit(x, y);
        if (ids.includes(id) && !flowing.includes(id)) return { x, y, id };
      }
      return null;
    }, ids);
    assert.ok(spot, `找不到可点的${kind === 'node' ? '框' : '实线'}`);
    await page.mouse.click(spot.x, spot.y);
    await page.waitForFunction(() => document.querySelector('.dl-pr-card'), null, { timeout: 5000 })
      .catch(error => { throw new Error(`点击${kind === 'node' ? '框' : '连线'} ${spot.id} 应打开讲解卡片`, { cause: error }); });
    await uiSettled(page);
    const got = await page.evaluate(() => { const c = document.querySelector('.dl-pr-card'); return { step: c.dataset.step, point: c.dataset.point, edge: c.querySelector('.dl-pop-edge')?.dataset.edge ?? null, text: c.textContent }; });
    const label = kind === 'node' ? lesson.nodes.find(n => n.id === spot.id).label.split('\n')[0].trim() : null;
    assert.ok(got.edge === spot.id || about(got.step, got.point, spot.id) || (label && got.text.includes(label)),
      `点击${kind === 'node' ? '框' : '连线'} ${spot.id} 打开的卡片应讲它：${JSON.stringify({ ...got, text: got.text.slice(0, 80) })}`);
  }
  await h.closePage(page);

  // 英文 + Mac：⌘。
  const mac = await h.openPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US', storage: { 'turing.locale': 'en' },
    initScript: () => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }); } });
  await cameraSettled(mac);
  const en = await openShortcuts(mac, { settings: 'Settings', shortcuts: 'Shortcuts' });
  assert.deepEqual(en.map(r => r.key), ALL);
  const enBy = Object.fromEntries(en.map(r => [r.key, r]));
  assert.equal(enBy.kbZoom.keys, '⌘+Wheel', 'Mac 上应显示 ⌘');
  assert.equal(enBy.kbStep.desc, 'Previous / next step');
  assert.ok(en.every(r => !/[\u4e00-\u9fff]/.test(r.keys + r.desc)), `英文列表不应有中文：${JSON.stringify(en)}`);
  if (SHOTS) await mac.screenshot({ path: `${SHOTS}/shortcuts-en-mac.png` });
  await h.closePage(mac);

  // 刚好不进 compact 的矮窗口（高 520）+ 英文：菜单不超出视口，末项可在菜单内滚到。
  const low = await h.openPage({ viewport: { width: 1280, height: 520 }, locale: 'en-US', storage: { 'turing.locale': 'en' } });
  await cameraSettled(low);
  await openShortcuts(low, { settings: 'Settings', shortcuts: 'Shortcuts' });
  const fit = await low.evaluate(() => {
    const menu = document.getElementById('dl-settings-menu'); menu.scrollTop = menu.scrollHeight;
    const m = menu.getBoundingClientRect(), last = [...menu.querySelectorAll('.dl-shortcut')].at(-1).getBoundingClientRect();
    return { top: m.top, bottom: m.bottom, lastTop: last.top, lastBottom: last.bottom, h: innerHeight };
  });
  assert.ok(fit.top >= 0 && fit.bottom <= fit.h && fit.lastTop >= fit.top && fit.lastBottom <= fit.bottom + 1, `矮窗口里菜单应在视口内且末项可滚到：${JSON.stringify(fit)}`);
  // 滚到底后 Home / ↓ 导航：焦点项要在菜单可见区里（菜单内部滚回去）。
  const visibleFocus = () => low.evaluate(() => { const m = document.getElementById('dl-settings-menu').getBoundingClientRect(), a = document.activeElement, r = a.getBoundingClientRect();
    return { inMenu: !!a.closest('#dl-settings-menu'), ok: r.top >= m.top - 1 && r.bottom <= m.bottom + 1 }; });
  await low.getByRole('button', { name: 'Shortcuts', exact: true }).focus({ preventScroll: true });
  await low.evaluate(() => { const m = document.getElementById('dl-settings-menu'); m.scrollTop = m.scrollHeight; });
  await low.keyboard.press('Home');
  assert.deepEqual(await visibleFocus(), { inMenu: true, ok: true }, '滚到底后按 Home，焦点项应滚回可见');
  await low.keyboard.press('End');
  assert.deepEqual(await visibleFocus(), { inMenu: true, ok: true }, '按 End，焦点项应可见');
  assert.equal(await low.locator('.canvas-wrap').evaluate(el => el.scrollTop), 0, '菜单内导航不应卷动画布容器');
  await h.closePage(low);

  // 嵌入模式手势和正式版一致，快捷键列表也一样。
  const embed = await h.openPage({ viewport: { width: 1280, height: 800 }, query: '?embed=1' });
  await cameraSettled(embed);
  const em = await openShortcuts(embed, { settings: '设置', shortcuts: '快捷键' });
  assert.deepEqual(em.map(r => r.key), ALL, '嵌入模式列出全部快捷键');
  await h.closePage(embed);
}
