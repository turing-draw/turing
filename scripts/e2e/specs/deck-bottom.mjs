import assert from 'node:assert/strict';
import { cameraSettled, uiSettled, scrollIncrement } from '../helpers.mjs';

// 「滚到底 = 最后一个子点」只认用户自己往下滚到底（2026-11-12 修已知问题）：
// 停在倒数第二段时正文变短、位置被夹到底（或滑行被打断后按最终位置对齐时恰好在底），不能被判成最后一个子点；
// 用户真的往下滚到底，最后一个子点仍要成为当前项；滑行被打断后停在底部也按阅读线对齐，不判成最后一个。
export const name = 'deck-bottom';
export const tier = 'fast';
export const timeoutMs = 90000;

const count = page => page.locator('.dl-pr-count').textContent();
const at = (page, n) => page.waitForFunction(n => new RegExp(` ${n}/`).test(document.querySelector('.dl-pr-count')?.textContent ?? ''), n, { timeout: 5000 });

export async function run(h) {
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await h.openPage({ viewport, touch });
    await page.waitForSelector('.dl-pr-bar'); await page.locator('.canvas-wrap').focus();
    for (let i = 0; i < 12 && await page.locator('.dl-pr-sec').count() < 4; i++) {
      await page.keyboard.press('ArrowRight'); await uiSettled(page);
      if (await page.locator('.dl-pr-sec').count() >= 4) break;
      await page.keyboard.press('ArrowDown'); await uiSettled(page);
    }
    const n = await page.locator('.dl-pr-sec').count();
    assert.ok(n >= 4, `${label}: 找到至少 4 个子点的步`);
    await cameraSettled(page);
    // 正文末尾补的空白（让最后一段能滚到段首）平时会把版面变化垫住、夹不到底；这一段测「夹到底」本身，先把空白藏起来，
    // 模拟空白还没重算时那一帧的夹取，用户滚到底那段再放回来。
    const geom = await page.locator('.dl-pr-body').evaluate(el => {
      const pad = el.querySelector('.dl-pr-tailpad'); if (pad) pad.style.display = 'none';
      // 停在倒数第二段段首往下 30px（不在底部），滚动跟随换到倒数第二个子点。
      const secs = el.querySelectorAll('.dl-pr-sec');
      el.scrollTop = secs[secs.length - 2].offsetTop - secs[0].offsetTop + 30; el.dispatchEvent(new Event('scroll'));
      return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight };
    });
    assert.ok(geom.top < geom.max - 4, `${label}: 起点不能已经在底部（${JSON.stringify(geom)}）`);
    await at(page, n - 1); await uiSettled(page);
    // 版面变化把 scrollTop 夹到底（最后一段的图片/代码块收起、正文变短）：不是用户滚到底。
    // 收起量只比到底的距离多 40px，夹完阅读线仍在倒数第二段里。
    const clamped = await page.locator('.dl-pr-body').evaluate(async el => {
      const last = el.querySelector('.dl-pr-sec:last-of-type'), shrink = el.scrollHeight - el.scrollTop - el.clientHeight + 40;
      if (shrink >= last.offsetHeight - 20) return { ok: false, why: `最后一段太矮（${last.offsetHeight}px）` };
      last.dataset.testHeight = last.style.height;
      last.style.height = `${last.offsetHeight - shrink}px`; last.style.overflow = 'hidden';
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { ok: el.scrollTop + el.clientHeight >= el.scrollHeight - 2, top: el.scrollTop };
    });
    assert.ok(clamped.ok, `${label}: 构造的版面变化应把正文夹到底（${JSON.stringify(clamped)}）`);
    await uiSettled(page);
    { const now = await count(page); assert.match(now, new RegExp(` ${n - 1}/`), `${label}: 版面变化夹到底不算滚到底，仍是倒数第二个子点（实际 ${now}）`); }
    // 恢复尺寸后，用户自己往下滚到底：最后一个子点成为当前项。
    await page.locator('.dl-pr-body').evaluate(el => { const last = el.querySelector('.dl-pr-sec:last-of-type'); last.style.height = last.dataset.testHeight; last.style.overflow = ''; const pad = el.querySelector('.dl-pr-tailpad'); if (pad) pad.style.display = ''; });
    await uiSettled(page);
    const bb = await page.locator('.dl-pr-body').boundingBox();
    await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    for (let i = 0; i < 60; i++) {
      const done = await scrollIncrement(page, { touch });
      if (done) break;
    }
    await at(page, n).catch(async () => assert.fail(`${label}: 用户滚到底时最后一个子点应成为当前项（实际 ${await count(page)}）`));
    // 滑行被打断：↓ 从倒数第四个滑向倒数第三个时用户动了正文、停在底部，到上限后按最终位置（阅读线）对齐：
    // 阅读线在底部也够不到最后一段的段首，所以应是倒数第二个——不是滑行目标（倒数第三个，说明没认出用户打断），
    // 也不能因为「在底部」判成最后一个。
    // 最后一段收短 60px（像只有一两行的结尾子点），让「底部阅读线够不到它」有余量，不靠字体量出来的 1–2px。
    // 同上：末尾空白会让底部正好是最后一段段首，这里测的是没有空白时「底部阅读线够不到最后一段」的对齐规则，先藏起来。
    await page.locator('.dl-pr-body').evaluate(el => { const secs = el.querySelectorAll('.dl-pr-sec'), last = secs[secs.length - 1];
      const pad = el.querySelector('.dl-pr-tailpad'); if (pad) pad.style.display = 'none';
      if (last.offsetHeight > 100) { last.style.height = `${last.offsetHeight - 60}px`; last.style.overflow = 'hidden'; }
      el.scrollTop = secs[secs.length - 4].offsetTop - secs[0].offsetTop + 30; el.dispatchEvent(new Event('scroll')); });
    await at(page, n - 3); await uiSettled(page);
    const reach = await page.locator('.dl-pr-body').evaluate(el => { const secs = el.querySelectorAll('.dl-pr-sec');
      return { lastTop: secs[secs.length - 1].offsetTop - secs[0].offsetTop, line: el.scrollHeight - el.clientHeight + Math.min(48, el.clientHeight * 0.25) }; });
    assert.ok(reach.lastTop > reach.line + 20, `${label}: 前提：底部的阅读线够不到最后一段（${JSON.stringify(reach)}）`);
    await page.locator('.canvas-wrap').focus();
    const start = await page.locator('.dl-pr-body').evaluate(el => el.scrollTop);
    await page.keyboard.press('ArrowDown');
    // 在页面里等滑行真的开始（scrollTop 离开起点），同一帧里打断：先来一个滚轮事件（应用据此认出用户输入），再停到底部。
    // 不能分几步从测试进程做：机器慢时滑行可能在这几步之间就已经走完，那就不是「打断滑行」，而是滑完后用户自己滚到底了。
    const interrupted = await page.locator('.dl-pr-body').evaluate((el, start) => new Promise(resolve => {
      const t0 = performance.now();
      const frame = () => {
        if (Math.abs(el.scrollTop - start) > 2) {
          el.dispatchEvent(new WheelEvent('wheel', { deltaY: 4, bubbles: true }));
          el.scrollTop = el.scrollHeight; resolve(true);
        } else if (performance.now() - t0 > 5000) resolve(false);
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }), start);
    assert.ok(interrupted, `${label}: ↓ 后 5 秒内滑行应开始`);
    await at(page, n - 1); await uiSettled(page);
    { const now = await count(page); assert.match(now, new RegExp(` ${n - 1}/`), `${label}: 滑行被打断后停在底部，按阅读线对齐到倒数第二个子点（实际 ${now}）`); }
    await h.closePage(page);
  }
}
