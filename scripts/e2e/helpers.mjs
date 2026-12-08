import assert from 'node:assert/strict';

// Wait for camera movement to finish without imposing a fixed animation delay.
// 镜头动画都按墙钟时长插值（几百毫秒），所以"稳定"的条件是：连续 ≥4 个渲染帧且 ≥200ms 不变。
// 判失败也按条件，不按固定 5 秒：只有镜头在 ≥5 秒且已经渲染过 ≥120 帧之后还在动，才算真的停不下来。
// 机器忙、渲染帧被饿到每帧几百毫秒时，5 秒里只有十几帧，那是没机会稳定而不是不稳定，继续等；
// 60 秒仍凑不够帧再报（同时报出帧数，方便区分"镜头一直在动"和"页面几乎不出帧"）。
export const CAMERA_SETTLE = { sameFrames: 4, sameMs: 200, movingMs: 5000, movingFrames: 120, starvedMs: 60_000 };
export async function cameraSettled(page) {
  await page.evaluate(limits => new Promise((resolve, reject) => {
    let previous = '', same = 0, frames = 0;
    const start = performance.now();
    let unchangedSince = start;
    const frame = () => {
      frames++;
      const { scrollX, scrollY, zoom } = window.__dlApi.getAppState();
      const current = `${scrollX}|${scrollY}|${Number(zoom.value)}`;
      if (current === previous) same++;
      else { same = 0; unchangedSince = performance.now(); }
      previous = current;
      const now = performance.now(), elapsed = now - start;
      if (same >= limits.sameFrames && now - unchangedSince >= limits.sameMs) resolve();
      else if (elapsed >= limits.movingMs && frames >= limits.movingFrames) reject(new Error(`镜头在 ${Math.round(elapsed)}ms、${frames} 帧内一直在动，未稳定`));
      else if (elapsed >= limits.starvedMs) reject(new Error(`镜头 ${Math.round(elapsed)}ms 只渲染了 ${frames} 帧，页面几乎不出帧`));
      else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }), CAMERA_SETTLE);
}

export async function sceneStyles(page) {
  return page.evaluate(() => Object.fromEntries(window.__dlApi.getSceneElements().filter(e => !e.isDeleted)
    .map(e => [e.id, [e.strokeWidth, e.strokeColor, e.backgroundColor, e.opacity]])));
}

/** 呼吸灯叠加层当前框的 id（来自 .canvas-wrap[data-breathe]）。 */
export async function breatheIds(page) {
  return page.evaluate(() => (document.querySelector('.canvas-wrap')?.getAttribute('data-breathe') ?? '').split(/\s+/).filter(Boolean));
}
export async function waitBreathe(page, id, timeout = 5000) {
  await page.waitForFunction(id => (document.querySelector('.canvas-wrap')?.getAttribute('data-breathe') ?? '').split(/\s+/).includes(id), id, { timeout });
}
export async function waitBreatheGone(page, timeout = 5000) {
  await page.waitForFunction(() => !document.querySelector('.canvas-wrap')?.hasAttribute('data-breathe'), null, { timeout });
}

// All clicks are real pointer input; the debug hit test only helps find the coordinates.
export async function canvasPoint(page, id = null) {
  const point = await page.evaluate(id => {
    const hit = window.__dlPick.sceneHit;
    for (let y = 70; y < innerHeight - 10; y += 5) for (let x = 10; x < innerWidth - 10; x += 5) {
      if (document.elementFromPoint(x, y)?.tagName !== 'CANVAS') continue;
      if (hit(x, y) === id) return { x, y };
    }
    return null;
  }, id);
  assert.ok(point, `找不到可点击的画布${id ? `元素 ${id}` : '空白'}`);
  return point;
}

export async function pointerClick(page, point, touch = false) {
  if (touch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
}

// PC/Pad 用底部目录面板；compact 保留原目录抽屉。
export async function openCourseToc(page) {
  if (await page.locator('.dl-toc').isVisible()) return;
  const popup = page.locator('.dl-pr-toc-btn');
  if (await popup.count()) await popup.click();
  else if (await page.locator('.dl-overview-toc, .dl-toc-fab').count()) await page.locator('.dl-overview-toc, .dl-toc-fab').first().click();
  else throw new Error('没有可打开的目录按钮');
}

// 讲解弹框正文常驻（11-11 去掉展开按钮）：PC/Pad 等当前卡片的正文挂上、镜头停稳；手机/无卡片时什么也不做。
export async function waitNarration(page) {
  if (!await page.locator('.dl-pr-card').count()) return;
  await page.locator('.dl-pr-card .dl-pr-body').waitFor({ state: 'attached' });
  // 浮层跟随镜头逐帧移动；高负载下镜头动画变慢（dark 偶发失败），先等镜头停稳。
  await cameraSettled(page);
}

export async function pickToc(page, step, point = null) {
  await openCourseToc(page);
  await page.locator(point ? `.dl-toc-sub[data-step="${step}"][data-point="${point}"]` : `.dl-toc-row[data-step="${step}"]:not(.dl-toc-sub)`).click();
}

// 取景选择框已删除（2026-11-10），改由讲解里的取景链接切换；测试通过 __dlFrames 钩子读写。
export async function frameStatus(page) {
  return page.evaluate(() => { const f = window.__dlFrames; return f && f.count > 1 ? `取景 ${f.index + 1}/${f.count}` : null; });
}
export async function waitFrameStatus(page, pattern) {
  await page.waitForFunction(source => { const f = window.__dlFrames; return f && f.count > 1 && new RegExp(source).test(`取景 ${f.index + 1}/${f.count}`); }, pattern.source ?? pattern);
}
export async function movePointFrame(page, delta) {
  const { index, count } = await page.evaluate(() => ({ index: window.__dlFrames?.index ?? 0, count: window.__dlFrames?.count ?? 0 }));
  assert.ok(index + delta >= 0 && index + delta < count, 'requested frame exists');
  await page.evaluate(target => window.__dlFrames.set(target), index + delta);
  await page.waitForFunction(target => window.__dlFrames?.index === target, index + delta);
}
export async function pointFrameAtBoundary(page, end) {
  return page.evaluate(end => { const f = window.__dlFrames; return f.index === (end ? f.count - 1 : 0); }, end);
}

// 弹出目录列出所有普通子点，包含其他步骤的子点。
export async function revealTocPoint(page, point) {
  await openCourseToc(page);
  if (point) await page.locator(`.dl-toc-sub[data-point="${point}"]`).waitFor({ state: 'attached' });
}

// Observe actual layout/scroll/selection, not an assumed animation duration. The
// quiet window spans the reader's 140ms scroll-follow throttle; moving frames
// reset it. Finite CSS transitions must also finish (breathing/flow loops needn't).
export async function uiSettled(page, selector = '.dl-pr-card, .dl-pr-body, .dl-pr-dots, .dl-pop, .dl-pop-scroll, .dl-edge-flow') {
  await page.evaluate(({ selector, limits }) => new Promise((resolve, reject) => {
    let previousLayout, previousCamera, unchangedSince = performance.now(), same = 0;
    const start = performance.now();
    const sample = { selector, frames: 0 };
    window.__dlUiWait = sample;
    const frame = () => {
      const elements = [...document.querySelectorAll(selector)];
      const state = window.__dlApi?.getAppState();
      const camera = state ? [state.scrollX, state.scrollY, Number(state.zoom.value)].join('|') : null;
      const layout = JSON.stringify(elements.map(el => {
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height, el.scrollTop, el.scrollLeft, el.scrollHeight,
          el.getAttribute('data-step'), el.getAttribute('data-point'), el.textContent, getComputedStyle(el).visibility];
      }));
      const card = document.querySelector('.dl-pr-card');
      const aimPoint = window.__dlDeckAim?.point, cardPoint = card?.dataset.point || null;
      const framing = !!card?.querySelector('.dl-pr-sec') && aimPoint !== cardPoint;
      const running = elements.flatMap(el => el.getAnimations({ subtree: true }))
        .filter(a => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity);
      const now = performance.now();
      Object.assign(sample, { frames: sample.frames + 1, elapsedMs: Math.round(now - start),
        cameraChanged: camera !== previousCamera, layoutChanged: layout !== previousLayout,
        animations: [...new Set(running.map(a => a.animationName || a.transitionProperty || 'finite'))],
        framingMismatch: framing, aimPoint: aimPoint ?? null, cardPoint });
      if (!sample.cameraChanged && !sample.layoutChanged && !running.length && !framing) same++;
      else { same = 0; unchangedSince = now; }
      previousCamera = camera; previousLayout = layout;
      if (same >= limits.sameFrames && now - unchangedSince >= limits.sameMs) resolve();
      else if (now - start >= limits.starvedMs) reject(new Error(`UI did not settle: ${JSON.stringify(sample)}`));
      else { requestAnimationFrame(frame); return; }
      if (window.__dlUiWait === sample) delete window.__dlUiWait;
    };
    requestAnimationFrame(frame);
  }), { selector, limits: CAMERA_SETTLE });
}

// One rendered input cycle: wheel dispatch is asynchronous. Observe the scroll
// position changing (or reaching its boundary) before issuing the next increment.
export async function scrollIncrement(page, { touch = false, selector = '.dl-pr-body', delta = 24 } = {}) {
  const body = page.locator(selector);
  const before = await body.evaluate(el => el.scrollTop);
  if (touch) await body.evaluate((el, delta) => el.scrollBy({ top: delta, behavior: 'smooth' }), delta);
  else await page.mouse.wheel(0, delta);
  await page.waitForFunction(({ selector, before, delta }) => {
    const el = document.querySelector(selector);
    return el && (Math.abs(el.scrollTop - (before + delta)) <= 1 || (delta > 0 ? el.scrollTop + el.clientHeight >= el.scrollHeight - 1 : el.scrollTop <= 0));
  }, { selector, before, delta });
  return body.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
}
