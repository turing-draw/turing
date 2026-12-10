import assert from 'node:assert/strict';
import { cameraSettled, waitNarration, pickToc, uiSettled, scrollIncrement } from '../helpers.mjs';
import { popupFixture } from '../popup-fixture.mjs';

export const name = 'popup-scroll-restore';
export const tier = 'fast';
export const timeoutMs = 180000;

// 连续滑动（11-11 第三轮）：本步子点竖排成一长条，阅读位置按「子点 + 段内偏移」记忆：
// 读到一半 → 去下一子点（滑到它的段首）→ 回来回到原偏移；关闭卡片再从目录打开同一子点，位置仍保留。
// 手动往下滑过段落边界，当前子点、进度和竖排圆点跟着换。
const progress = (page, text) => page.waitForFunction(text => document.querySelector('.dl-pr-count')?.textContent === text, text);
const top = page => page.locator('.dl-pr-body').evaluate(el => { const sec = el.querySelector('.dl-pr-sec.on');
  return Math.round(el.scrollTop - (sec ? sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0)); });
const settle = page => uiSettled(page, '.dl-pr-card, .dl-pr-body');

export async function run(h) {
  const fixture = await popupFixture();
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await h.openPage({ viewport, touch, fixture });
    await progress(page, '第 1 步');
    await page.locator('.canvas-wrap').focus();
    await page.keyboard.press('ArrowDown'); await progress(page, '第 1 步 · 子点 1/2');
    await waitNarration(page);
    const body = page.locator('.dl-pr-body');
    const max = await body.evaluate(el => el.scrollHeight - el.clientHeight);
    assert.ok(max > 80, `${label}: 正文需要能在卡片内滚动`);
    assert.equal(await page.locator('.dl-pr-body .dl-pr-sec').count(), 2, `${label}: 本步两个子点竖排在同一条里`);
    const room = await body.evaluate(el => el.querySelector('.dl-pr-sec.on').offsetHeight - 70);
    const want = Math.round(Math.min(room, max) / 2);
    assert.ok(want >= 20, `${label}: 第一个子点段落够长，能读到一半（${want}）`);
    await body.evaluate((el, y) => { const sec = el.querySelector('.dl-pr-sec.on'); el.scrollTop = sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop + y; el.dispatchEvent(new Event('scroll')); }, want);
    await uiSettled(page);
    const saved = await top(page);
    assert.ok(Math.abs(saved - want) <= 2, `${label}: 滚动生效`);

    await page.locator('.canvas-wrap').focus();
    await page.keyboard.press('ArrowDown'); await progress(page, '第 1 步 · 子点 2/2');
    await waitNarration(page); await settle(page);
    assert.ok(Math.abs(await top(page)) <= 2 || await body.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 2), `${label}: 新子点滑到它的段首（实际偏移 ${await top(page)}）`);
    assert.equal(await page.locator('.dl-pr-vdot.on').getAttribute('data-point'), await page.locator('.dl-pr-card').getAttribute('data-point'), `${label}: 竖排圆点跟着当前子点`);
    await page.keyboard.press('ArrowUp'); await progress(page, '第 1 步 · 子点 1/2');
    await waitNarration(page); await settle(page);
    assert.ok(Math.abs(await top(page) - saved) <= 2, `${label}: 回到上一子点时回到上次位置（实际 ${await top(page)}，期望 ${saved}）`);
    // 手动往下滑到第二段：滚动跟随把当前子点换成 1.2，进度和圆点跟着变；再滑回第一段换回来。
    await body.evaluate(el => { const sec = el.querySelectorAll('.dl-pr-sec')[1]; el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop); el.dispatchEvent(new Event('scroll')); });
    await progress(page, '第 1 步 · 子点 2/2');
    assert.equal(await page.locator('.dl-pr-vdot.on').getAttribute('data-point'), await page.locator('.dl-pr-card').getAttribute('data-point'), `${label}: 滚动跟随时圆点同步`);
    await body.evaluate((el, y) => { const sec = el.querySelector('.dl-pr-sec'); el.scrollTop = sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop + y; el.dispatchEvent(new Event('scroll')); }, saved);
    await progress(page, '第 1 步 · 子点 1/2'); await settle(page);
    assert.ok(Math.abs(await top(page) - saved) <= 2, `${label}: 滑回第一段，偏移不变（实际 ${await top(page)}，期望 ${saved}）`);
    // 节流窗口（140ms）内滑进第二段又马上滑回第一段：排队的切换要撤销，当前子点不变。
    await body.evaluate(el => { const sec = el.querySelectorAll('.dl-pr-sec')[1]; el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop); el.dispatchEvent(new Event('scroll')); });
    await body.evaluate((el, y) => new Promise(r => setTimeout(() => { const sec = el.querySelector('.dl-pr-sec'); el.scrollTop = sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop + y; el.dispatchEvent(new Event('scroll')); r(); }, 30)), saved);
    await uiSettled(page);
    assert.equal(await page.locator('.dl-pr-count').textContent(), '第 1 步 · 子点 1/2', `${label}: 节流窗口内滑出又滑回，不切到刚离开的子点`);
    if (process.env.SCROLLFIX_SHOT_DIR && label === 'desktop') await page.screenshot({ path: `${process.env.SCROLLFIX_SHOT_DIR}/desktop-restored.png` });

    // 关闭 → 目录重开同一子点：位置仍保留，关闭不会把保存的位置清成 0。
    await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Escape');
    await page.locator('.dl-pr-card').waitFor({ state: 'detached' });
    await pickToc(page, 1, 'prepare'); await progress(page, '第 1 步 · 子点 1/2');
    await cameraSettled(page); await waitNarration(page); await settle(page);
    assert.ok(Math.abs(await top(page) - saved) <= 2, `${label}: 关闭再打开，位置仍保留（实际 ${await top(page)}，期望 ${saved}）`);
    // 滑过段落边界后在节流窗口内按 Esc：关掉后不能再换子点、重新打开卡片。
    await page.evaluate(() => document.activeElement?.blur());
    // 同一任务里滚过边界再按 Esc，保证落在 140ms 节流窗口内。
    const clearedOnClose = await body.evaluate(el => {
      const schedule = window.setTimeout, clear = window.clearTimeout;
      let pending, cleared = false;
      window.setTimeout = (fn, ms, ...args) => {
        const id = schedule(fn, ms, ...args);
        if (ms === 140) pending = id;
        return id;
      };
      window.clearTimeout = id => { if (id === pending && id !== undefined) cleared = true; clear(id); };
      try {
        const sec = el.querySelectorAll('.dl-pr-sec')[1];
        el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop);
        el.dispatchEvent(new Event('scroll'));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
        return cleared;
      } finally { window.setTimeout = schedule; window.clearTimeout = clear; }
    });
    assert.ok(clearedOnClose, '节流窗口内关闭后不遗留待执行计时器');
    await page.locator('.dl-pr-card').waitFor({ state: 'detached' });
    const snap = () => page.evaluate(() => JSON.stringify(window.__dlApi.getSceneElements().filter(e => !e.isDeleted).map(e => [e.id, e.strokeWidth, e.opacity])));
    const before = await snap();
    await uiSettled(page);
    assert.equal(await page.locator('.dl-pr-card').count(), 0, `${label}: 节流窗口内关闭后不重新打开`);
    assert.equal(await snap(), before, `${label}: 节流窗口内关闭后不再换子点（画布高亮不变）`);
    await page.close();
  }

  // 11-11 第六/七轮：桌面和 iPad 缓慢连续滚动，子点逐个切换（不从 1/7 直接跳到末尾），整步内卡片位置和大小不变；
  // ↑ 连按两次换子点，卡片也不动（之前第二次 ↑ 会跑到角落、变矮）。
  for (const [label, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await h.openPage({ viewport, touch });
    await page.waitForSelector('.dl-pr-bar');
    await page.locator('.canvas-wrap').focus();
    for (let i = 0; i < 12 && await page.locator('.dl-pr-sec').count() < 3; i++) {
      await page.keyboard.press('ArrowRight'); await uiSettled(page);
      if (await page.locator('.dl-pr-sec').count() >= 3) break;
      await page.keyboard.press('ArrowDown'); await uiSettled(page);
    }
    const n = await page.locator('.dl-pr-sec').count();
    assert.ok(n >= 3, `${label}: 找到至少 3 个子点的步（${n}）`);
    await cameraSettled(page); await waitNarration(page); await settle(page);
    const rect = () => page.locator('.dl-pr-card').evaluate(el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); });
    const count = () => page.locator('.dl-pr-count').textContent();
    const stepOf = t => t.split('·')[0].trim();
    const first = await count(), r0 = await rect(), seen = [first], rects = new Set([r0]);
    // 每次滚动实际生效后再滚 24px，逐段采样连续滚动。
    for (let i = 0; i < 160; i++) {
      // 桌面用真实滚轮，iPad 用连续的程序滚动（等价于触摸拖动的 scroll 事件流）。
      if (!touch && i === 0) { const b = await page.locator('.dl-pr-body').boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); }
      const done = await scrollIncrement(page, { touch });
      const c = await count(); if (c !== seen.at(-1)) seen.push(c);
      // 只记静止时的位置（重选位置时 left/top 有过渡动画，中间帧不算一次「换位置」）。
      if (await page.locator('.dl-pr-card').evaluate(el => el.getAnimations().length === 0)) rects.add(await rect());
      if (done && i > 3) break;
    }
    await uiSettled(page); const end = await count(); if (end !== seen.at(-1)) seen.push(end);
    // 卡片挪位不带动镜头：滑完后镜头 5 秒内停稳；整步挪位次数不超过子点数（每个子点最多一次）。
    await cameraSettled(page);
    const moves = Number(await page.locator('.dl-pr-card').getAttribute('data-deck-moves'));
    assert.equal(moves, 0, `${label}: 同一步内切子点卡片不挪位（11-11 20:42）`);
    // 小节高度与是否当前无关（否则当前段变矮，阅读线回退到上一段）。
    // 子点不显示 1.1/2.7 这类编号（作者 定）：小节标题只写标题，字号接近卡片标题、比正文粗。
    const titles = await page.locator('.dl-pr-sec-title').evaluateAll(xs => xs.map(x => ({ t: x.textContent, fs: parseFloat(getComputedStyle(x).fontSize), fw: Number(getComputedStyle(x).fontWeight) })));
    assert.equal(titles.length, n, `${label}: 每个小节都有标题`);
    assert.ok(titles.every(x => !/^\d+\.\d+\s/.test(x.t)), `${label}: 小节标题不带编号（${titles.map(x => x.t).join(' / ')}）`);
    const bodyFw = await page.locator('.dl-pr-sec p').first().evaluate(el => Number(getComputedStyle(el).fontWeight));
    const headFs = await page.locator('.dl-pr-title').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(titles.every(x => x.fw > bodyFw && Math.abs(x.fs - headFs) <= 1.5), `${label}: 小节标题比正文粗、字号接近卡片标题（${JSON.stringify(titles[0])} 正文 ${bodyFw} 标题 ${headFs}px）`);
    const hs = await page.locator('.dl-pr-sec').evaluateAll(xs => xs.map(x => x.offsetHeight).join());
    await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowUp'); await uiSettled(page);
    assert.equal(await page.locator('.dl-pr-sec').evaluateAll(xs => xs.map(x => x.offsetHeight).join()), hs, `${label}: 换当前子点不改变各小节高度`);
    await page.keyboard.press('ArrowDown'); await cameraSettled(page);
    const idx = seen.map(t => Number(t.match(/子点 (\d+)\//)?.[1]));
    assert.ok(seen.every(t => stepOf(t) === stepOf(first)), `${label}: 滑到底不跨步（${seen.join(' → ')}）`);
    assert.ok(idx.at(-1) === n, `${label}: 滑到底到最后一个子点（${seen.join(' → ')}）`);
    assert.ok(idx.length >= Math.min(n, 4) && idx.every((v, k) => k === 0 || v === idx[k - 1] + 1), `${label}: 缓慢滚动逐个经过每个子点（${seen.join(' → ')}）`);
    // 桌面：卡片挡住新高亮且能避开时按规则重选一次位置（待 作者 定），这里只要求大小不变、最多换一次位置。
    assert.deepEqual([...rects], [r0], `${label}: 整步滚动时卡片位置和大小不变（${[...rects].join(' | ')}；${seen.join(' → ')}）`);
    // 键盘 ↑ 逐个往回切子点：卡片 rect 不变、data-deck-moves 不增；镜头会动，停稳后当前高亮不被卡片盖住。
    const camNow = () => page.evaluate(() => { const st = window.__dlApi.getAppState(); return [Math.round(st.scrollX), Math.round(st.scrollY), st.zoom.value].join(); });
    const covered = () => page.evaluate(lesson => {
      const api = window.__dlApi, st = api.getAppState(), z = Number(st.zoom.value), card = document.querySelector('.dl-pr-card'), cr = card.getBoundingClientRect();
      const wr = document.querySelector('.canvas-wrap').getBoundingClientRect();
      const pt = lesson.steps.find(x => x.id === Number(card.dataset.step))?.points?.find(x => x.id === card.dataset.point);
      const ids = new Set(window.__dlDeckFocus ?? pt?.focus ?? []), els = api.getSceneElements().filter(e => !e.isDeleted && ids.has(e.id));
      if (!els.length) return null;
      const x0 = Math.min(...els.map(e => e.x)), y0 = Math.min(...els.map(e => e.y)), x1 = Math.max(...els.map(e => e.x + e.width)), y1 = Math.max(...els.map(e => e.y + e.height));
      const r = { l: (x0 + st.scrollX) * z + wr.left, t: (y0 + st.scrollY) * z + wr.top, r: (x1 + st.scrollX) * z + wr.left, b: (y1 + st.scrollY) * z + wr.top };
      const big = r.r - r.l > wr.width * 0.6 || r.b - r.t > wr.height * 0.6 || r.l < wr.left || r.t < wr.top || r.r > wr.right || r.b > wr.bottom;
      // 用应用自己避让时用的高亮投影（相对画布）判断，再换成屏幕坐标和卡片比。
      const own = window.__dlDeckOwn;
      if (own) { const o = { l: own.x + wr.left, t: own.y + wr.top, r: own.x + own.width + wr.left, b: own.y + own.height + wr.top };
        const ob = own.width > wr.width * 0.6 || own.height > wr.height * 0.6 || o.l < wr.left || o.t < wr.top || o.r > wr.right || o.b > wr.bottom;
        // 卡片四周都放不下这块高亮（比卡片左/右/上/下的空位都大）时平移也避不开，不算失败。
        const room = own.width <= cr.left - wr.left - 24 || own.width <= wr.right - cr.right - 24 || own.height <= cr.top - wr.top - 80 || own.height <= wr.bottom - cr.bottom - 96;
        return { hit: !(o.r <= cr.left + 4 || o.l >= cr.right - 4 || o.b <= cr.top + 4 || o.t >= cr.bottom - 4), big: ob || !room, point: card.dataset.point, cx: (o.l + o.r) / 2, cy: (o.t + o.b) / 2, l: o.l, w: own.width, h: own.height }; }
      return { hit: !(r.r <= cr.left + 4 || r.l >= cr.right - 4 || r.b <= cr.top + 4 || r.t >= cr.bottom - 4), big, point: card.dataset.point, cx: (r.l + r.r) / 2, cy: (r.t + r.b) / 2 };
    }, h.fixture.lesson);
    const rEnd = await rect(); let camMoves = 0;
    await page.locator('.canvas-wrap').focus();
    for (let k = 0; k < n - 1; k++) {
      const c0 = await camNow();
      await page.keyboard.press('ArrowUp'); await cameraSettled(page); await cameraSettled(page);
      if (await camNow() !== c0) camMoves++;
      assert.equal(await rect(), rEnd, `${label}: ↑ 换子点卡片 rect 不变（${await count()}）`);
      const cov = await covered();
      assert.ok(!cov || cov.big || !cov.hit, `${label}: 换子点后镜头把当前高亮移到卡片外（${await count()} ${JSON.stringify(cov)}）`);
    }
    assert.ok(camMoves >= 1, `${label}: 换子点时镜头会动（${camMoves} 次）`);
    assert.equal(Number(await page.locator('.dl-pr-card').getAttribute('data-deck-moves')), 0, `${label}: ↑ 换子点 data-deck-moves 不增`);
    // 一次滚动停在第 3 段中间，跟随换到 3 后没有新的 scroll 事件：↑ 再 ↓ 回来仍回到这个偏移。
    await page.locator('.dl-pr-body').evaluate(el => { const sec = el.querySelectorAll('.dl-pr-sec')[2]; el.scrollTop = sec.offsetTop - el.querySelector('.dl-pr-sec').offsetTop + 40; el.dispatchEvent(new Event('scroll')); });
    await page.waitForFunction(() => / 3\//.test(document.querySelector('.dl-pr-count')?.textContent ?? ''));
    await uiSettled(page);
    const at3 = await top(page);
    await page.locator('.canvas-wrap').focus();
    await page.keyboard.press('ArrowUp'); await page.waitForFunction(() => / 2\//.test(document.querySelector('.dl-pr-count')?.textContent ?? '')); await settle(page);
    await page.keyboard.press('ArrowDown'); await page.waitForFunction(() => / 3\//.test(document.querySelector('.dl-pr-count')?.textContent ?? '')); await settle(page);
    // 滑行在高负载下可能晚几帧才开始，等它落到目标（最多 5 秒）再判定，落不到仍然失败。
    await page.waitForFunction(want => { const el = document.querySelector('.dl-pr-body'), sec = el?.querySelector('.dl-pr-sec.on');
      return sec && Math.abs(el.scrollTop - (sec.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop) - want) <= 2; }, at3, { timeout: 5000 }).catch(() => {});
    await settle(page);
    assert.ok(Math.abs(await top(page) - at3) <= 2, `${label}: 滚动跟随选中的子点记住偏移（实际 ${await top(page)}，期望 ${at3}）`);
    // ↓ 触发的平滑滚动被用户打断并停在第 6 段：上限时间到后按最终位置对齐，不留在 4/7。
    await page.keyboard.press('ArrowDown');
    // 用户真的动了正文（桌面滚轮、iPad 触摸拖动）才算打断；随后停在第 6 段（滑行没输入时到上限会直接跳到目标，见 deck-reflow）。
    { const bb = await page.locator('.dl-pr-body').boundingBox(), cx = bb.x + bb.width / 2, cy = bb.y + bb.height / 2;
      if (touch) { const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx, y: cy - 6, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await cdp.detach(); }
      else { await page.mouse.move(cx, cy); await page.mouse.wheel(0, 4); } }
    await page.locator('.dl-pr-body').evaluate(el => { const secs = el.querySelectorAll('.dl-pr-sec'); el.scrollTop = secs[5].offsetTop - secs[0].offsetTop + 30; });
    const reconciled = await page.waitForFunction(() => / 6\//.test(document.querySelector('.dl-pr-count')?.textContent ?? ''), null, { timeout: 4000 }).then(() => true, () => false);
    assert.ok(reconciled, `${label}: 打断平滑滚动后按最终位置对齐子点（实际 ${await page.locator('.dl-pr-count').textContent()}）`);
    // 把卡片往左拉到极宽：宽度夹在视口 60% 内、避让不超过视口，之后切子点镜头仍移动、讲解还在。
    const vw = viewport.width, cap = Math.round(vw * 0.6);
    const grip = await page.locator('.dl-pr-resize-sw').boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2); await page.mouse.down();
    await page.mouse.move(5, grip.y + grip.height / 2, { steps: 8 }); await page.mouse.up();
    await cameraSettled(page);
    const wide = await page.evaluate(() => ({ w: document.querySelector('.dl-pr-card').offsetWidth, right: window.__dlFrameInsets.right, saved: JSON.parse(localStorage.getItem('turing-pr-card-size') ?? 'null') }));
    assert.ok(wide.w <= cap + 1 && wide.saved.width <= cap + 1, `${label}: 卡片最宽 60% 视口（实际 ${wide.w}，保存 ${wide.saved?.width}，上限 ${cap}）`);
    assert.ok(wide.right <= cap + 40 && wide.right < vw - 200, `${label}: 避让宽度给镜头留出可用区域（right=${wide.right}）`);
    const camOf = () => page.evaluate(() => { const st = window.__dlApi.getAppState(); return [Math.round(st.scrollX), Math.round(st.scrollY), st.zoom.value]; });
    let camMoved = false;
    for (const key of ['ArrowUp', 'ArrowUp']) {
      const before = await camOf();
      await page.locator('.canvas-wrap').focus(); await page.keyboard.press(key);
      await cameraSettled(page);
      if (JSON.stringify(await camOf()) !== JSON.stringify(before)) camMoved = true;
      assert.ok(await page.locator('.dl-pr-card').isVisible() && (await page.locator('.dl-pr-sec.on').innerText()).trim().length > 10, `${label}: 拉宽后切子点讲解仍在`);
    }
    assert.ok(camMoved, `${label}: 拉宽后切子点镜头仍会移动`);
    // 旧版本存下的近满屏宽度与超大高度：读取时套用宽高上限，复位后清空持久化并恢复默认尺寸。
    await page.evaluate(() => localStorage.setItem('turing-pr-card-size', JSON.stringify({ width: 2000, height: 2000 })));
    await page.reload(); await progress(page, '第 1 步');
    await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowDown'); await waitNarration(page); await cameraSettled(page);
    const restored = await page.evaluate(() => {
      const c = document.querySelector('.dl-pr-card');
      return { w: c.offsetWidth, h: c.offsetHeight };
    });
    assert.ok(restored.w <= Math.min(760, cap) + 1 && restored.h <= 541, `${label}: 读取保存尺寸套用安全宽高上限（实际 ${JSON.stringify(restored)}）`);
    const resetBtn = page.locator('.dl-pr-reset');
    await resetBtn.waitFor({ state: 'visible', timeout: 5000 });
    if (touch) await resetBtn.tap(); else await resetBtn.click();
    await resetBtn.waitFor({ state: 'detached', timeout: 5000 });
    await uiSettled(page);
    assert.equal(await page.evaluate(() => localStorage.getItem('turing-pr-card-size')), null, `${label}: 复位后清空持久化卡片尺寸`);
    const defaultWidth = vw > 1180 ? 560 : 400;
    const afterReset = await page.evaluate(() => document.querySelector('.dl-pr-card').offsetWidth);
    assert.ok(Math.abs(afterReset - defaultWidth) <= 2, `${label}: 复位后恢复默认宽度（实际 ${afterReset}，期望 ${defaultWidth}）`);
    await page.close();
  }
  // 手机：子点标题、子点列表也不显示编号。
  {
    const page = await h.openPage({ viewport: { width: 390, height: 844 }, touch: true });
    // No card is open initially on phones: wait for the actual canvas and TOC control.
    await page.locator('.canvas-wrap').waitFor({ state: 'visible' });
    await page.locator('button.dl-toc-fab').click({ trial: true });
    await page.locator('.canvas-wrap').focus();
    const texts = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press(i % 2 ? 'ArrowDown' : 'ArrowRight'); await uiSettled(page);
      texts.push(...await page.locator('.dl-pop-ptitle, .dl-pop-sub, .dl-pr-sec-title, .dl-toc-sub').evaluateAll(xs => xs.map(x => x.textContent.trim())));
    }
    assert.ok(texts.length > 0, 'phone: 读到了子点标题或子点列表');
    assert.ok(texts.every(t => !/^\d+\.\d+\s?/.test(t)), `phone: 子点标题不带编号（${texts.filter(t => /^\d+\.\d+/.test(t)).slice(0, 3).join(' / ')}）`);
    await page.close();
  }
}
