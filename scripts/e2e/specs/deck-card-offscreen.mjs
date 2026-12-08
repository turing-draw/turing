import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cameraSettled, uiSettled } from '../helpers.mjs';

// 连续滑动卡片：当前子点的取景主体整个在屏外、但本步其他子点还在屏内时（镜头飞向新子点途中被用户拖画布打断、
// 或用户自己把画布拖开一点），卡片不能藏起来（11-12 10:43「上下切子点时窗口消失、view 跑到别处」）。
// 只有本步所有子点都离屏才收起。构造：镜头放大对准子点 2（并集超过视口 45%，走「按当前子点选位」的退路），
// 当前子点 1 整个在屏外；再在画布上真实拖一下（用户接管镜头），等过 400ms 的用户镜头窗口后卡片仍可见。
export const name = 'deck-card-offscreen';
export const tier = 'fast';
export const timeoutMs = 90000;

const at = (page, n) => page.waitForFunction(n => new RegExp(` ${n}/`).test(document.querySelector('.dl-pr-count')?.textContent ?? ''), n, { timeout: 5000 });
const toSection = (page, i) => page.locator('.dl-pr-body').evaluate((el, i) => {
  const secs = el.querySelectorAll('.dl-pr-sec'); el.scrollTop = secs[i].offsetTop - secs[0].offsetTop + 10; el.dispatchEvent(new Event('scroll'));
}, i);

// 夹具里同一步的子点高亮大多互相重叠；把每步前两个子点改成相距较远的单个框（API 侧 HTTP 入口 / Core 侧 Worker），其余子点不动（并集仍很大）。
function farPointsFixture() {
  const fixture = JSON.parse(readFileSync(new URL('../../fixtures/e2e-lesson.json', import.meta.url), 'utf8'));
  for (const step of [...(fixture.lesson.steps ?? []), ...(fixture.steps ?? [])]) if ((step.points ?? []).length >= 3) { step.points[0].focus = ['station_002']; step.points[1].focus = ['station_017']; }
  return fixture;
}

export async function run(h) {
  const fixture = farPointsFixture();
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await h.openPage({ viewport, touch, fixture });
    await page.waitForSelector('.dl-pr-bar'); await page.locator('.canvas-wrap').focus();
    for (let i = 0; i < 12 && await page.locator('.dl-pr-sec').count() < 3; i++) {
      await page.keyboard.press('ArrowRight'); await uiSettled(page);
      if (await page.locator('.dl-pr-sec').count() >= 3) break;
      await page.keyboard.press('ArrowDown'); await uiSettled(page);
    }
    assert.ok(await page.locator('.dl-pr-sec').count() >= 3, `${label}: 找到至少 3 个子点的步`);
    // 记下子点 2 和子点 1 的高亮对象。
    await toSection(page, 1); await at(page, 2); await cameraSettled(page);
    const focus2 = await page.evaluate(() => window.__dlDeckFocus);
    await toSection(page, 0); await at(page, 1); await cameraSettled(page);
    const focus1 = await page.evaluate(() => window.__dlDeckFocus);
    assert.ok(focus1?.length && focus2?.length, `${label}: 两个子点都有高亮对象`);
    const built = await page.evaluate(({ focus1, focus2 }) => {
      const api = window.__dlApi, els = api.getSceneElements().filter(e => !e.isDeleted);
      const box = ids => { const sel = els.filter(e => ids.includes(e.id) || ids.includes(e.containerId)); if (!sel.length) return null;
        const xs = sel.flatMap(e => [e.x, e.x + e.width]), ys = sel.flatMap(e => [e.y, e.y + e.height]);
        return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; };
      const b1 = box(focus1), b2 = box(focus2), s = api.getAppState(), W = s.width, H = s.height;
      if (!b1 || !b2) return { ok: false, why: 'no-box' };
      for (const share of [0.55, 0.7, 0.85, 1]) {
        const z = Math.min(4, Math.max(share * H / Math.max(1, b2.h), share * W / Math.max(1, b2.w) * 0.5));
        const scrollX = W / (2 * z) - (b2.x + b2.w / 2), scrollY = H / (2 * z) - (b2.y + b2.h / 2);
        const sx = v => (v + scrollX) * z, sy = v => (v + scrollY) * z;
        const off1 = sx(b1.x + b1.w) < 0 || sx(b1.x) > W || sy(b1.y + b1.h) < 0 || sy(b1.y) > H;
        const big2 = b2.w * z > W * 0.45 || b2.h * z > H * 0.45;
        if (off1 && big2) { api.updateScene({ appState: { scrollX, scrollY, zoom: { value: z } } }); return { ok: true, z }; }
      }
      return { ok: false, why: 'geometry', b1, b2, W, H };
    }, { focus1, focus2 });
    assert.ok(built.ok, `${label}: 构造出「子点 1 在屏外、子点 2 占满视口」的镜头（${JSON.stringify(built)}）`);
    // 用户在画布空白处拖一下（接管镜头），避开卡片。
    const card = await page.locator('.dl-pr-card').boundingBox();
    const x = Math.round(card.x > viewport.width / 2 ? card.x / 2 : (card.x + card.width + viewport.width) / 2), y = Math.round(viewport.height * 0.5);
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 8, y + 6, { steps: 4 }); await page.mouse.up();
    await page.evaluate(() => new Promise((resolve, reject) => {
      const start = performance.now();
      const frame = () => {
        const card = document.querySelector('.dl-pr-card');
        if (!card || getComputedStyle(card).visibility !== 'visible' || card.inert) return reject(new Error('用户镜头窗口内/结束时卡片不应隐藏'));
        if (performance.now() - start >= 400) resolve();
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }));
    await uiSettled(page);
    const st = await page.evaluate(() => { const c = document.querySelector('.dl-pr-card'); return { vis: getComputedStyle(c).visibility, inert: c.inert, oversized: c.dataset.oversized, count: document.querySelector('.dl-pr-count')?.textContent }; });
    assert.ok(st.vis === 'visible' && !st.inert, `${label}: 当前子点在屏外但本步其他子点在屏内时卡片仍显示（${JSON.stringify(st)}）`);
    await h.closePage(page);
  }
}
