import assert from 'node:assert/strict';
import { cameraSettled, uiSettled } from '../helpers.mjs';

// 连续滑动卡片的正文重排（卡片变窄、字体晚到等）后，回来的子点仍回到记住的段内偏移：
// 按「子点段 + 段内偏移」重新放，滑行途中就改滑行终点（#150 全套里 iPad ↑↓ 后差 84px 的根因）。
export const name = 'deck-reflow';
export const tier = 'fast';
export const timeoutMs = 90000;

const top = page => page.locator('.dl-pr-body').evaluate(el => { const sec = el.querySelector('.dl-pr-sec.on');
  return Math.round(el.scrollTop - (sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop)); });
const settle = page => uiSettled(page, '.dl-pr-card, .dl-pr-body');
const at = (page, n) => page.waitForFunction(n => new RegExp(` ${n}/`).test(document.querySelector('.dl-pr-count')?.textContent ?? ''), n);

export async function run(h) {
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await h.openPage({ viewport, touch });
    await page.waitForSelector('.dl-pr-bar'); await page.locator('.canvas-wrap').focus();
    for (let i = 0; i < 12 && await page.locator('.dl-pr-sec').count() < 3; i++) {
      await page.keyboard.press('ArrowRight'); await uiSettled(page);
      if (await page.locator('.dl-pr-sec').count() >= 3) break;
      await page.keyboard.press('ArrowDown'); await uiSettled(page);
    }
    assert.ok(await page.locator('.dl-pr-sec').count() >= 3, `${label}: 找到至少 3 个子点的步`);
    await cameraSettled(page);
    // 卡片变窄发生在 ↓ 之后马上（滑行途中）和滑行结束后两种时机。
    for (const [kind, phase] of [['transient', 'moving'], ['transient', 'settled'], ['font', 'moving'], ['font', 'settled']]) {
      await page.locator('.dl-pr-body').evaluate(el => { const sec = el.querySelectorAll('.dl-pr-sec')[2]; el.scrollTop = sec.offsetTop - el.querySelector('.dl-pr-sec').offsetTop + 40; el.dispatchEvent(new Event('scroll')); });
      await at(page, 3); await uiSettled(page);
      const want = await top(page);
      await page.locator('.canvas-wrap').focus();
      await page.keyboard.press('ArrowUp'); await at(page, 2); await settle(page);
      const startTop = await page.locator('.dl-pr-body').evaluate(el => el.scrollTop);
      await page.keyboard.press('ArrowDown');
      if (phase === 'settled') { await at(page, 3); await settle(page); }
      else await page.waitForFunction(start => Math.abs(document.querySelector('.dl-pr-body').scrollTop - start) > 0.5, startTop);
      // transient：像重新量尺寸那样先清掉宽度量一次再放回（浏览器自带滚动锚定会在中间那次布局里挪 scrollTop）。
      // font：正文字号变了，段落永久变高，按锚点放回。
      if (kind === 'transient') await page.locator('.dl-pr-card').evaluate(c => { const w = c.style.width, mw = c.style.maxWidth; c.style.width = `${c.offsetWidth - 120}px`; c.style.maxWidth = c.style.width; void c.offsetHeight; c.style.width = w; c.style.maxWidth = mw; void c.offsetHeight; });
      else await page.locator('.dl-pr-body').evaluate(el => { el.style.fontSize = '15px'; });
      await at(page, 3); await settle(page);
      const got = await top(page);
      assert.ok(Math.abs(got - want) <= 2, `${label}: 正文重排后回来的子点仍在记住的偏移（${kind} 重排，时机 ${phase}，实际 ${got}，期望 ${want}）`);
      await page.locator('.dl-pr-body').evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); }); await cameraSettled(page);
    }
    // 滑行被浏览器停住（高负载掉帧、程序写了 scrollTop）但用户没碰正文：到上限后直接跳到目标，不按停住的位置换回上一个子点。
    {
      await page.locator('.dl-pr-body').evaluate(el => { const sec = el.querySelectorAll('.dl-pr-sec')[2]; el.scrollTop = sec.offsetTop - el.querySelector('.dl-pr-sec').offsetTop + 40; el.dispatchEvent(new Event('scroll')); });
      await at(page, 3); await uiSettled(page);
      const want = await top(page);
      await page.locator('.canvas-wrap').focus();
      await page.keyboard.press('ArrowUp'); await at(page, 2); await settle(page);
      await page.keyboard.press('ArrowDown');
      await page.locator('.dl-pr-body').evaluate(el => { el.scrollTop = el.scrollTop; });
      await page.waitForFunction(want => {
        const el = document.querySelector('.dl-pr-body'), sec = el.querySelector('.dl-pr-sec.on');
        return / 3\//.test(document.querySelector('.dl-pr-count')?.textContent ?? '')
          && Math.abs(el.scrollTop - (sec.offsetTop - el.querySelector('.dl-pr-sec').offsetTop) - want) <= 2;
      }, want).catch(async error => {
        const diagnostic = await page.evaluate(want => {
          const body = document.querySelector('.dl-pr-body'), card = document.querySelector('.dl-pr-card');
          return { want, scrollTop: body.scrollTop, height: body.clientHeight, scrollHeight: body.scrollHeight,
            point: card.dataset.point, count: document.querySelector('.dl-pr-count')?.textContent, aim: window.__dlDeckAim,
            visibility: document.visibilityState, font: getComputedStyle(body).fontSize,
            sections: [...body.querySelectorAll('.dl-pr-sec')].map(sec => ({ point: sec.dataset.point, offsetTop: sec.offsetTop,
              screenTop: sec.getBoundingClientRect().top - body.getBoundingClientRect().top, active: sec.classList.contains('on') })) };
        }, want);
        throw new Error(`deck-reflow stalled-scroll diagnostic: ${JSON.stringify(diagnostic)}`, { cause: error });
      }); await settle(page);
      const got = await top(page), now = await page.locator('.dl-pr-count').textContent();
      assert.ok(/ 3\//.test(now) && Math.abs(got - want) <= 2, `${label}: 滑行没有用户输入时到上限直接到目标（${now}，实际 ${got}，期望 ${want}）`);
    }
    // 滑行途中卡片重新量尺寸（视口变了，量的那一下正文被夹取挪了位置）：不能直接写回 scrollTop 把滑行打断停在半路，
    // 要接着滑到目标（CI 上 iPad ↓ 后差 50~60px 的根因）。量尺寸那一下的夹取用样式造出来：卡片没有 max-width 时正文为空。
    {
      await page.locator('.dl-pr-body').evaluate(el => { const sec = el.querySelectorAll('.dl-pr-sec')[2]; el.scrollTop = sec.offsetTop - el.querySelector('.dl-pr-sec').offsetTop + 40; el.dispatchEvent(new Event('scroll')); });
      await at(page, 3); await uiSettled(page);
      const want = await top(page);
      let res = null;
      for (let attempt = 0; attempt < 3 && !(res && res.started); attempt++) {
        await page.locator('.canvas-wrap').focus();
        await page.keyboard.press('ArrowUp'); await at(page, 2); await settle(page);
        const start = await page.locator('.dl-pr-body').evaluate(el => el.scrollTop);
        await page.keyboard.press('ArrowDown');
        // 在页面里等滑行开始、还没到终点时，同一帧里改视口宽度（下一帧重新量尺寸），之后逐帧记录位置。
        res = await page.locator('.dl-pr-body').evaluate((el, { start, off }) => new Promise(resolve => {
          const goal = () => { const sec = el.querySelectorAll('.dl-pr-sec')[2]; return sec.offsetTop - el.querySelector('.dl-pr-sec').offsetTop + off; };
          const t0 = performance.now(), wrap = document.querySelector('.canvas-wrap');
          let kept = null, seen = [], t1 = 0, style = null;
          // 记录这段时间里程序对正文的 scrollTop 写入和 scrollTo，失败时一起打出来。
          const log = []; const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'); const st = el.scrollTo.bind(el);
          Object.defineProperty(el, 'scrollTop', { configurable: true, get() { return desc.get.call(this); }, set(v) { log.push(['set', Math.round(performance.now() - t0), Math.round(v), new Error().stack.split('\n')[2]?.trim().slice(0, 60)]); desc.set.call(this, v); } });
          el.scrollTo = o => { log.push(['to', Math.round(performance.now() - t0), JSON.stringify(o)]); st(o); };
          window.__dlLog = log;
          const frame = () => {
            const now = performance.now();
            if (kept === null) {
              if (Math.abs(el.scrollTop - start) < 1) { if (now - t0 < 5000) requestAnimationFrame(frame); else resolve({ started: false }); return; }
              if (Math.abs(el.scrollTop - goal()) < 40) { resolve({ started: false, late: true }); return; }
              kept = el.scrollTop; t1 = now;
              style = document.createElement('style'); style.textContent = '.dl-pr-card:not([style*="max-width"]) .dl-pr-body > * { display: none !important; }';
              document.head.appendChild(style); wrap.style.width = `${wrap.clientWidth - 2}px`;
            } else {
              if (style && now - t1 > 100) { style.remove(); style = null; }
              seen.push([Math.round(now - t1), Math.round(el.scrollTop)]);
              if (now - t1 > 2500) { wrap.style.width = ''; style?.remove(); delete el.scrollTop; delete el.scrollTo; resolve({ started: true, kept: Math.round(kept), goal: Math.round(goal()), seen, log, t1: Math.round(t1 - t0) }); return; }
            }
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }), { start, off: want });
        if (res && res.started) break;
        await page.locator('.dl-pr-body').evaluate(el => { const sec = el.querySelectorAll('.dl-pr-sec')[2]; el.scrollTop = sec.offsetTop - el.querySelector('.dl-pr-sec').offsetTop + 40; el.dispatchEvent(new Event('scroll')); });
        await at(page, 3); await uiSettled(page);
      }
      assert.ok(res && res.started, `${label}: ↓ 后滑行应开始且在打断前没走完（${JSON.stringify(res)}）`);
      await settle(page);
      const got = await top(page);
      // 打断后位置应继续朝终点走（出现夹在中间的位置）；被打断的旧行为会停在原地，到 1.5s 上限才一下跳到终点。
      // 最长停顿：没到终点时同一位置保持了多久（逐帧采样；单帧很慢时位置会变，不算停顿）。
      let stall = 0;
      for (let i = 0, j = 0; i < res.seen.length; i = j) {
        for (j = i + 1; j < res.seen.length && res.seen[j][1] === res.seen[i][1]; j++);
        if (Math.abs(res.seen[i][1] - res.goal) > 2) stall = Math.max(stall, res.seen[j - 1][0] - res.seen[i][0]);
      }
      const path = res.seen.filter((v, i, a) => i === 0 || v[1] !== a[i - 1][1]).slice(0, 16).map(v => v.join('ms:')).join(' ');
      assert.ok(stall < 400 && Math.abs(got - want) <= 2, `${label}: 滑行途中重新量卡片尺寸后接着滑到目标，不停在半路（实际 ${got}，期望 ${want}，打断处 ${res.kept} → 终点 ${res.goal}，最长停顿 ${stall}ms，途经 ${path}，t1 ${res.t1} 记录 ${JSON.stringify(res.log)}）`);
      await cameraSettled(page);
    }
    // 手动滑进第 3 段停下（滚动跟随把当前子点换成 3）后，前面第 2 段变高（图片/字体晚到）：仍停在第 3 段原来的偏移。
    await page.locator('.dl-pr-body').evaluate(el => { const sec = el.querySelectorAll('.dl-pr-sec')[2]; el.scrollTop = sec.offsetTop - el.querySelector('.dl-pr-sec').offsetTop + 40; el.dispatchEvent(new Event('scroll')); });
    await at(page, 3); await uiSettled(page);
    const before = await top(page);
    await page.locator('.dl-pr-body').evaluate(el => { const pad = document.createElement('div'); pad.style.height = '90px'; el.querySelectorAll('.dl-pr-sec')[1].appendChild(pad); });
    await settle(page);
    const after = await top(page);
    assert.ok(Math.abs(after - before) <= 2 && / 3\//.test(await page.locator('.dl-pr-count').textContent()), `${label}: 滚动跟随换到的子点，前一段变高后仍在原偏移（实际 ${after}，期望 ${before}）`);
    await h.closePage(page);
  }
}
