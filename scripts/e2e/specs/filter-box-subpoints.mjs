import assert from 'node:assert/strict';
import { cameraSettled, canvasPoint, pickToc, pointerClick, waitNarration, uiSettled, scrollIncrement } from '../helpers.mjs';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';

// 点框进入筛选（底部「框名 · N 步 ×」）后 ↑/↓ 换子点：卡片仍是这个框的，镜头不能飞去新子点把框移出屏外——
// 否则卡片按框定位一直藏着、镜头停在别处，点底部圆点才恢复（11-12 10:43，iPad 第一图 1.3 → 1.4）。
// 卡片也不能在切子点时重新选位、跳到贴框处或变小（11-12 12:42）。
// 夹具：框 hub 在两步出现（触发筛选）；第 1 步第二个子点只高亮长链末端的 n9，按它取景时 hub 会在屏外。
export const name = 'filter-box-subpoints';
export const tier = 'fast';
export const timeoutMs = 120000;

async function fixture() {
  const chain = Array.from({ length: 10 }, (_, i) => `n${i}`);
  const nodes = [{ id: 'hub', label: 'Hub\n分发请求', diagram: 'main', step: 1 }, ...chain.map(id => ({ id, label: `模块 ${id}\n处理一段`, diagram: 'main', step: 1 }))];
  const edges = [{ id: 'e_hub_n0', from: 'hub', to: 'n0', label: '交给', diagram: 'main', step: 1 },
    ...chain.slice(1).map((id, i) => ({ id: `e_${chain[i]}_${id}`, from: chain[i], to: id, label: '下一段', diagram: 'main', step: 1 }))];
  // 另一张图：长链，第 1 步最后一个子点只高亮链尾 o9（换图后应照常取景到它）。
  const other = Array.from({ length: 10 }, (_, i) => `o${i}`);
  nodes.push(...other.map(id => ({ id, label: `另一图 ${id}\n处理一段`, diagram: 'other', step: 1 })));
  edges.push(...other.slice(1).map((id, i) => ({ id: `e_${other[i]}_${id}`, from: other[i], to: id, label: '下一段', diagram: 'other', step: 1 })));
  const steps = [
    { id: 1, title: '从枢纽到末端', narration: '请求从枢纽一路交到末端。', focus: ['hub', ...chain], points: [
      // 正文写长一些：卡片要能在前两个子点之间滚动（滚到底会直接落到最后一个子点）。
      { id: 'p1hub', title: '枢纽', focus: ['hub'], text: Array.from({ length: 8 }, (_, i) => `枢纽负责分发，第 ${i + 1} 段说明请求怎样被交给下一段模块继续处理。`).join('\n\n') },
      { id: 'p1end', title: '末端', focus: ['n9'], text: Array.from({ length: 8 }, (_, i) => `末端模块收尾，第 ${i + 1} 段说明结果怎样被整理后交回。`).join('\n\n') },
      { id: 'p1mid', title: '中段', focus: ['n5'], text: '中段继续处理。' },
      { id: 'p1other', title: '另一图末端', focus: ['o9'], text: '另一张图的末端收尾。' }] },
    { id: 2, title: '回到枢纽', narration: '枢纽再次参与。', focus: ['hub', 'n0'], points: [
      { id: 'p2', title: '枢纽和首段', focus: ['hub', 'n0'], text: '枢纽把结果交给首段。' }] },
  ];
  return sessionResponseWithLayouts({ sessionId: 'test-filter-box-subpoints', test: true, updatedAt: '2099-01-01T00:00:00Z', lesson: {
    title: '筛选中换子点', direction: 'LR', diagrams: [{ id: 'main', title: '模块', short: '模块', kind: 'module' }, { id: 'other', title: '另一图', short: '另一图', kind: 'detail' }], nodes, edges, steps } });
}

const onScreen = (page, id) => page.evaluate(id => {
  const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
  const els = api.getSceneElements().filter(e => !e.isDeleted && (e.id === id || e.containerId === id));
  if (!els.length) return null;
  const xs = els.flatMap(e => [(e.x + s.scrollX) * z, (e.x + e.width + s.scrollX) * z]), ys = els.flatMap(e => [(e.y + s.scrollY) * z, (e.y + e.height + s.scrollY) * z]);
  return Math.max(...xs) > 0 && Math.min(...xs) < s.width && Math.max(...ys) > 0 && Math.min(...ys) < s.height;
}, id);

// 返回实时读数，供构造和 pointerdown 捕获阶段在同一坐标系里核对。
export function filterBoxReader(id, getApi = () => window.__dlApi) {
  return () => {
    const api = getApi();
    const s = api.getAppState(), zoom = Number(s.zoom.value);
    const body = api.getSceneElements().find(e => !e.isDeleted && e.id === id);
    if (!body) return null;
    // panIntoView 只把精确 id 的本体交给 elementBounds。
    const points = body.points?.length ? body.points : [[0, 0], [body.width, body.height]];
    const xs = points.map(([x]) => body.x + x), ys = points.map(([, y]) => body.y + y);
    const bounds = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    if (!(bounds.right > bounds.left && bounds.bottom > bounds.top)) return null;
    const screen = { left: (bounds.left + s.scrollX) * zoom, right: (bounds.right + s.scrollX) * zoom,
      top: (bounds.top + s.scrollY) * zoom, bottom: (bounds.bottom + s.scrollY) * zoom };
    return { bounds, screen, height: s.height, camera: [s.scrollX, s.scrollY, zoom],
      clipped: screen.left < 0 && screen.right > 0 && Math.min(screen.bottom, s.height) > Math.max(screen.top, 0) };
  };
}

export function clipBoxCamera({ bounds, height, camera }) {
  return { scrollX: -(bounds.left + bounds.right) / 2, scrollY: height / (2 * camera[2]) - (bounds.top + bounds.bottom) / 2 };
}

export async function run(h) {
  const data = await fixture();
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    let page = await h.openPage({ viewport, touch, fixture: data });
    await page.locator('.dl-pr-card').waitFor({ state: 'visible' }); await waitNarration(page); await cameraSettled(page);
    // 先确认按 n9 取景时 hub 确实会出屏（构造有效）：不在筛选里 ↓ 到末端子点。
    await page.locator('.canvas-wrap').focus();
    for (let i = 0; i < 4 && (await page.locator('.dl-pr-card').getAttribute('data-point')) !== 'p1end'; i++) { await page.keyboard.press('ArrowDown'); await uiSettled(page); }
    await cameraSettled(page);
    assert.equal(await page.locator('.dl-pr-card').getAttribute('data-point'), 'p1end', `${label}: 到第 1 步末端子点`);
    assert.equal(await onScreen(page, 'hub'), false, `${label}: 构造：按末端子点取景时 hub 在屏外`);
    const rect = () => page.evaluate(() => { const r = document.querySelector('.dl-pr-card')?.getBoundingClientRect(); return r && [r.x, r.y, r.width, r.height].map(Math.round); });
    await page.locator('.dl-pr-dot[data-step="1"]').click(); await cameraSettled(page);
    // 点 hub 进入筛选（hub 在两步出现）。
    await pointerClick(page, await canvasPoint(page, 'hub'), touch);
    await page.waitForFunction(() => /· 2 步/.test(document.querySelector('.dl-pr-filter')?.textContent ?? ''), null, { timeout: 8000 });
    await cameraSettled(page);
    await page.locator('.canvas-wrap').focus();
    // 同一步内上下切子点卡片屏幕位置和尺寸不动（只动镜头），允许 2px 取整误差（11-12 12:42：卡片跳到贴框处并变小）。
    await uiSettled(page); // 等镜头及卡片位置稳定后再切子点。
    const rect0 = await rect();
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('ArrowDown'); await cameraSettled(page); await uiSettled(page);
      const st = await page.evaluate(() => { const c = document.querySelector('.dl-pr-card'); return c && { vis: getComputedStyle(c).visibility, inert: c.inert, chip: document.querySelector('.dl-pr-filter')?.textContent ?? null }; });
      const hub = await onScreen(page, 'hub');
      assert.ok(st && st.vis === 'visible' && !st.inert && st.chip && hub, `${label}: 筛选中第 ${i + 1} 次 ↓ 后框的卡片仍显示、框仍在屏内（${JSON.stringify({ ...st, hub })}）`);
      const r = await rect();
      assert.ok(r && rect0 && r.every((v, k) => Math.abs(v - rect0[k]) <= 2), `${label}: 筛选中第 ${i + 1} 次 ↓ 后卡片位置尺寸不变（${JSON.stringify(rect0)} → ${JSON.stringify(r)}）`);
    }
    // 再 ↓ 到另一张图的子点：框的卡片随换图清掉，镜头照常取景到 o9（不能沿用上一张图的镜头）。
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.point === 'p1other', null, { timeout: 8000 }).catch(() => {});
    await cameraSettled(page); await uiSettled(page);
    const o9 = await onScreen(page, 'o9');
    assert.ok(o9, `${label}: 筛选中 ↓ 换到另一张图的子点照常取景（o9 在屏内：${o9}）`);
    await h.closePage(page);
    // 点框后立即 ↓（还在点框后约 250ms 的定格窗口里）：卡片也不能按新子点重新选位（11-12 12:59）。
    // 新开一页：同一步同一框的定格位置会一直留着，前面点过 hub 就测不到窗口。
    page = await h.openPage({ viewport, touch, fixture: data });
    await page.locator('.dl-pr-card').waitFor({ state: 'visible' }); await waitNarration(page); await cameraSettled(page);
    // 和上面一样先走到末端子点再点圆点回到本步（读者通常是看过几个子点后才点框）。
    await page.locator('.canvas-wrap').focus();
    for (let i = 0; i < 4 && (await page.locator('.dl-pr-card').getAttribute('data-point')) !== 'p1end'; i++) { await page.keyboard.press('ArrowDown'); await uiSettled(page); }
    await cameraSettled(page);
    await page.locator('.dl-pr-dot[data-step="1"]').click(); await cameraSettled(page); await uiSettled(page);
    // 把 hub 挪到左边缘只露一部分：点它时镜头要平移把框拉进来（点框后的定格窗口里镜头还在动）。
    const readHub = await page.evaluateHandle(filterBoxReader, 'hub');
    const initial = await readHub.evaluate(read => read());
    assert.ok(initial, `${label}: 构造：找不到可见 hub 的边界`);
    await page.evaluate(({ read, camera }) => { const w = window; w.__tEarly = {};
      w.addEventListener('pointerdown', e => {
        w.__tEarly.down = { hub: read(), hit: w.__dlPick.sceneHit(e.clientX, e.clientY), target: e.target?.tagName };
      }, { capture: true, once: true });
      w.addEventListener('pointerup', () => { window.__tEarly.click ??= performance.now(); }, { capture: true, once: true });
      w.addEventListener('keydown', () => { window.__tEarly.key ??= performance.now(); const r = document.querySelector('.dl-pr-card')?.getBoundingClientRect(); window.__tEarly.rect = r && [r.x, r.y, r.width, r.height].map(Math.round); }, { capture: true, once: true });
      w.__dlApi.updateScene({ appState: camera, captureUpdate: 'NEVER' });
    }, { read: readHub, camera: clipBoxCamera(initial) });
    // 只等切边实际生效，避免再等取景把构造移走。
    try {
      await page.waitForFunction(read => read()?.clipped, readHub, { timeout: 8000 });
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      assert.fail(`${label}: 构造：点击前 hub 未被左边缘切开（${JSON.stringify(await readHub.evaluate(read => read()))}）`);
    }
    const hubAt = await canvasPoint(page, 'hub').catch(async error => {
      if (error.code !== 'ERR_ASSERTION') throw error;
      assert.fail(`${label}: 构造：可见部分找不到能实际点击的 hub（${JSON.stringify(await readHub.evaluate(read => read()))}）`);
    });
    const beforeClick = await readHub.evaluate(read => read());
    assert.ok(beforeClick?.clipped, `${label}: 构造：点击前 hub 必须有一部分在屏外（${JSON.stringify(beforeClick)}）`);
    await pointerClick(page, hubAt, touch);
    const down = await page.evaluate(() => window.__tEarly.down);
    assert.ok(down?.hub?.clipped && down.hit === 'hub' && down.target === 'CANVAS', `${label}: 构造：按下时须命中被切开的 hub（${JSON.stringify(down)}）`);
    const camBefore = down.hub.camera;
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.point === 'p1hub');
    await page.evaluate(() => document.querySelector('.canvas-wrap').focus());
    await page.keyboard.press('ArrowDown');
    const gap = await page.evaluate(() => window.__tEarly.key - window.__tEarly.click), early0 = await page.evaluate(() => window.__tEarly.rect); // ↓ 生效前那一刻的卡片
    // 构造：↓ 确实落在点框后的 250ms 定格窗口里，否则这段测不到要测的情形。
    assert.ok(gap >= 0 && gap < 240, `${label}: 构造：点框后 ${Math.round(gap)}ms 就按了 ↓`);
    console.log('FILTER_BOX_CLIP ' + JSON.stringify({ label, ...down, gap }));
    await cameraSettled(page); await uiSettled(page);
    const camAfter = await page.evaluate(() => { const s = window.__dlApi.getAppState(); return [s.scrollX, s.scrollY, Number(s.zoom.value)]; });
    assert.ok(camAfter.some((v, k) => Math.abs(v - camBefore[k]) > 1), `${label}: 构造：点框后镜头平移了（${JSON.stringify(camBefore)} → ${JSON.stringify(camAfter)}）`);
    const early1 = await rect(), point = await page.locator('.dl-pr-card').getAttribute('data-point');
    assert.match(await page.locator('.dl-pr-filter').textContent(), /· 2 步/, `${label}: 点框后立即 ↓ 仍在筛选中`);
    assert.equal(point, 'p1end', `${label}: 点框后立即 ↓ 换到了下一个子点`);
    assert.ok(early1 && early0 && early1.every((v, k) => Math.abs(v - early0[k]) <= 2), `${label}: 点框后立即 ↓ 卡片位置尺寸不变（${JSON.stringify(early0)} → ${JSON.stringify(early1)}）`);
    await h.closePage(page);
    // 卡片上的其它换子点方式（在卡片上滚动、竖排小圆点）和 ↑↓ 键走同一条路：框始终在画面里、卡片始终可见（11-12 17:22）。
    for (const [how, act] of [
      // 像读者一样一点点往下滚，直到滚动跟随换到下一个子点。
      ['滚动卡片', async pg => { for (let i = 0; i < 60 && (await pg.locator('.dl-pr-card').getAttribute('data-point')) === 'p1hub'; i++) {
        await scrollIncrement(pg, { touch: true, delta: 30 }); } }],
      ['点竖排小圆点', async pg => { const dot = pg.locator('.dl-pr-vdot[data-point="p1end"]'); if (touch) await dot.tap(); else await dot.click(); }],
    ]) {
      page = await h.openPage({ viewport, touch, fixture: data });
      await page.locator('.dl-pr-card').waitFor({ state: 'visible' }); await waitNarration(page); await cameraSettled(page);
      await page.locator('.dl-pr-dot[data-step="1"]').click(); await cameraSettled(page);
      await pointerClick(page, await canvasPoint(page, 'hub'), touch);
      await page.waitForFunction(() => /· 2 步/.test(document.querySelector('.dl-pr-filter')?.textContent ?? ''), null, { timeout: 8000 });
      await cameraSettled(page); await uiSettled(page);
      await act(page);
      await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.point === 'p1end', null, { timeout: 8000 }).catch(() => {});
      await cameraSettled(page); await uiSettled(page);
      const st = await page.evaluate(() => { const c = document.querySelector('.dl-pr-card'); return c && { point: c.dataset.point, vis: getComputedStyle(c).visibility, inert: c.inert, chip: document.querySelector('.dl-pr-filter')?.textContent ?? null }; });
      const hub = await onScreen(page, 'hub');
      assert.equal(st?.point, `p1end`, `${label}: ${how}换到了末端子点（${JSON.stringify(st)}）`);
      assert.ok(st.vis === 'visible' && !st.inert && st.chip && hub, `${label}: 筛选中${how}后卡片仍显示、框仍在画面里（${JSON.stringify({ ...st, hub })}）`);
      await h.closePage(page);
    }
    // 选框筛选后用目录换到本步另一个子点：目录会退出筛选，镜头要照常取景到目标（不能沿用旧框的平移）。
    page = await h.openPage({ viewport, touch, fixture: data });
    await page.locator('.dl-pr-card').waitFor({ state: 'visible' }); await waitNarration(page); await cameraSettled(page);
    await page.locator('.dl-pr-dot[data-step="1"]').click(); await cameraSettled(page);
    await pointerClick(page, await canvasPoint(page, 'hub'), touch);
    await page.waitForFunction(() => /· 2 步/.test(document.querySelector('.dl-pr-filter')?.textContent ?? ''), null, { timeout: 8000 });
    await cameraSettled(page); await uiSettled(page);
    await pickToc(page, 1, 'p1end');
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.point === 'p1end', null, { timeout: 8000 }).catch(() => {});
    await cameraSettled(page); await uiSettled(page);
    const n9 = await onScreen(page, 'n9'), chip = await page.locator('.dl-pr-filter').count();
    assert.ok(n9 && !chip, `${label}: 用目录换子点退出筛选后照常取景（n9 在屏内：${n9}，筛选胶囊 ${chip}）`);
    await h.closePage(page);
  }
}
