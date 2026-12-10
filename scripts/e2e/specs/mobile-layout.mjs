import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cameraSettled, uiSettled, pickToc } from '../helpers.mjs';

export const name = 'mobile-layout';
export const tier = 'fast';
export const timeoutMs = 180_000;
const sizes = [[393, 852], [360, 780], [852, 393]];
const out = process.env.MOBILE_LAYOUT_OUT;

const inside = (box, safe) => box.left >= safe.left - 1 && box.right <= safe.right + 1
  && box.top >= safe.top - 1 && box.bottom <= safe.bottom + 1;

// 独立从实际控件和场景投影计算，不把 __dlViewInsets 当作正确答案。
async function geometry(page, ids = null) {
  await cameraSettled(page);
  await uiSettled(page, '.dl-pop, .dl-pop-scroll, .dl-compact-tools, .dl-diagram-tabs');
  return page.evaluate(ids => {
    const rect = el => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    const controls = [...document.querySelectorAll('.dl-compact-tools, .dl-diagram-tabs, .dl-zoom')].map(rect);
    const card = document.querySelector('.dl-pop');
    const pop = card ? rect(card) : null;
    const zoom = rect(document.querySelector('.dl-zoom'));
    const landscape = innerWidth > innerHeight;
    const topControls = controls.filter(r => (r.top + r.bottom) / 2 < innerHeight / 2);
    const bottomControls = controls.filter(r => (r.top + r.bottom) / 2 >= innerHeight / 2);
    const safe = { left: landscape && pop ? pop.right + 8 : 8, right: innerWidth - 8,
      top: Math.max(8, ...topControls.map(r => r.bottom + 8)),
      bottom: Math.min(!landscape && pop ? pop.top - 8 : innerHeight - 8,
        ...bottomControls.map(r => r.top - 8)) };
    const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
    const elements = api.getSceneElements().filter(el => !el.isDeleted && (!ids || ids.includes(el.id)));
    const boxes = elements.map(el => {
      const points = el.points?.length ? el.points : [[0, 0], [el.width, el.height]];
      const xs = points.map(([x]) => (el.x + x + s.scrollX) * z + s.offsetLeft);
      const ys = points.map(([, y]) => (el.y + y + s.scrollY) * z + s.offsetTop);
      return { id: el.id, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    });
    return { zoom: z, safe, pop, boxes, coarse: matchMedia('(pointer:coarse)').matches,
      width: innerWidth, height: innerHeight, htmlWidth: document.documentElement.scrollWidth };
  }, ids);
}

async function assertFocus(page, ids, label) {
  const r = await geometry(page, ids);
  assert.ok(r.boxes.length > 0, `${label}: 有实际焦点`);
  for (const box of r.boxes) assert.ok(inside(box, r.safe), `${label}: 当前高亮完整留在卡片外 ${JSON.stringify({ box, safe: r.safe, zoom: r.zoom })}`);
  assert.ok(r.safe.right - r.safe.left >= 120 && r.safe.bottom - r.safe.top >= 100, `${label}: 保留可见画布`);
  return r;
}

async function assertOverview(page, label) {
  const r = await assertFocus(page, null, label);
  assert.ok(r.zoom < 0.6, `${label}: 大图总览允许低于 60%`);
  const left = Math.min(...r.boxes.map(b => b.left)), right = Math.max(...r.boxes.map(b => b.right));
  const top = Math.min(...r.boxes.map(b => b.top)), bottom = Math.max(...r.boxes.map(b => b.bottom));
  const fill = Math.max((right - left) / (r.safe.right - r.safe.left), (bottom - top) / (r.safe.bottom - r.safe.top));
  assert.ok(fill > 0.8, `${label}: 整图占满可见区的一边，避免大片空白 ${fill}`);
  return r;
}

async function assertTargets(page, selectors) {
  for (const selector of selectors) {
    const boxes = await page.locator(selector).evaluateAll(elements => elements.map(el => {
      const r = el.getBoundingClientRect(); return { width: r.width, height: r.height };
    }));
    assert.ok(boxes.length, `存在点按目标 ${selector}`);
    for (const box of boxes) assert.ok(box.width >= 44 && box.height >= 44, `${selector}: coarse 点按目标至少 44px ${JSON.stringify(box)}`);
  }
}

async function assertParagraph(page, label) {
  const r = await page.evaluate(() => {
    const scroll = document.querySelector('.dl-pop-scroll').getBoundingClientRect();
    const p = document.querySelector('.dl-pop-body p').getBoundingClientRect();
    const title = document.querySelector('.dl-pop-title'), t = title.getBoundingClientRect();
    const style = getComputedStyle(title);
    return { paragraph: { top: p.top, bottom: p.bottom }, scroll: { top: scroll.top, bottom: scroll.bottom },
      lines: t.height / parseFloat(style.lineHeight), clamp: style.webkitLineClamp,
      scrollTop: document.querySelector('.dl-pop-scroll').scrollTop };
  });
  assert.equal(r.scrollTop, 0, `${label}: 从正文开头阅读`);
  assert.ok(r.paragraph.top >= r.scroll.top - 1 && r.paragraph.bottom <= r.scroll.bottom + 1,
    `${label}: 折叠前完整显示首段 ${JSON.stringify(r)}`);
  assert.ok(r.lines > 1 && r.lines <= 2.05 && r.clamp === '2', `${label}: 长标题最多两行 ${JSON.stringify(r)}`);
}

export async function run(h) {
  const fixture = structuredClone(h.fixture);
  fixture.test = true;
  fixture.sessionId = 'mobile-layout-synthetic';
  const step = fixture.lesson.steps[0], point = step.points[0];
  step.title = '手机讲解卡的长标题：从发布端接收内容并检查请求，再把完整图解送到读者画布';
  point.title = step.title;
  const first = '作者修改图解文件，发布端推送新内容。Worker 检查请求后交给 Durable Object，再通过 SSE 发给读者。';
  step.narration = point.text = [first, ...Array(5).fill('后续正文保持在卡片内滚动，读者可以继续阅读，再查看图上对应的节点与连线。')].join('\n\n');
  while (fixture.lesson.steps.length < 17) fixture.lesson.steps.push({ id: fixture.lesson.steps.length + 1,
    title: '合成导航步骤', narration: first, focus: ['station_002'] });
  const report = [];
  if (out) await mkdir(out, { recursive: true });
  for (const [width, height] of sizes) {
    const label = `${width}x${height}`;
    const page = await h.openPage({ viewport: { width, height }, touch: true, fixture, query: '?lang=en' });
    const initial = await assertOverview(page, `${label}/首屏`);
    assert.ok(initial.coarse && initial.htmlWidth === width, `${label}: 触摸设备无横向溢出`);
    assert.equal(await page.locator('.dl-zoom button').count(), 3, `${label}: 缩放区包含看全图、缩小和放大`);
    assert.deepEqual(await page.locator('.dl-zoom > *').evaluateAll(els => els.map(el => el.getAttribute('aria-label') ?? el.className)),
      ['Fit diagram', 'Zoom out', 'dl-zoom-value', 'Zoom in'], `${label}: 加减按钮分列只读百分比两侧`);
    const zoomBox = await page.locator('.dl-zoom').boundingBox();
    assert.ok(zoomBox.x >= 8 && zoomBox.x + zoomBox.width <= width - 8 && zoomBox.y + zoomBox.height <= height - 8,
      `${label}: 缩放条留在安全区内 ${JSON.stringify(zoomBox)}`);
    assert.ok(zoomBox.y <= 16, `${label}: 手机缩放条应在左上角 ${JSON.stringify(zoomBox)}`);
    const toolsBox = await page.locator('.dl-compact-tools').boundingBox();
    if (toolsBox) {
      const hitW = Math.max(0, Math.min(zoomBox.x + zoomBox.width, toolsBox.x + toolsBox.width) - Math.max(zoomBox.x, toolsBox.x));
      const hitH = Math.max(0, Math.min(zoomBox.y + zoomBox.height, toolsBox.y + toolsBox.height) - Math.max(zoomBox.y, toolsBox.y));
      assert.ok(hitW * hitH <= 1, `${label}: 缩放条与右上目录重叠 ${hitW * hitH}px²`);
    }
    const zoomValue = page.locator('.dl-zoom-value');
    assert.deepEqual(await zoomValue.evaluate(el => [el.tagName, el.tabIndex, el.getAttribute('role')]), ['SPAN', -1, null], '百分比是不可聚焦的普通文本');
    const camera = () => page.evaluate(() => { const s = window.__dlApi.getAppState(); return [s.scrollX, s.scrollY, Number(s.zoom.value)]; });
    const beforeZoom = await camera();
    assert.equal((await zoomValue.innerText()).trim(), `${Math.round(beforeZoom[2] * 100)}%`, '百分比显示实际缩放');
    await zoomValue.tap(); await cameraSettled(page);
    assert.deepEqual(await camera(), beforeZoom, `${label}: 点按百分比不改变镜头或重置缩放`);
    const fab = page.locator('.dl-toc-fab');
    assert.equal((await fab.innerText()).trim(), 'Contents 1/17');
    const full = await fab.evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el);
      const text = range.getBoundingClientRect(), box = el.getBoundingClientRect();
      return text.left >= box.left && text.right <= box.right && el.scrollWidth <= el.clientWidth;
    });
    assert.ok(full, `${label}: Contents 1/17 文案完整显示`);
    await pickToc(page, 1);
    await page.locator('.dl-pop').waitFor();
    const whole = await assertFocus(page, step.focus, `${label}/整步`);
    await assertParagraph(page, label);
    assert.equal(await page.locator('.dl-reading-nav, .dl-pr-nav').count(), 0, `${label}: 手机讲解卡没有上下切换按钮`);
    await assertTargets(page, ['.dl-pop-close', '.dl-pop-read', '.dl-zoom button', '.dl-diagram-tab']);
    await pickToc(page, 1, point.id);
    const focused = await assertFocus(page, point.focus, `${label}/子点`);
    await assertParagraph(page, label);
    await assertTargets(page, ['.dl-pop-crumb', '.dl-pop-object']);
    const crumb = await page.locator('.dl-pop-crumb').evaluate(el => ({ clamp: getComputedStyle(el).webkitLineClamp, wrap: getComputedStyle(el).whiteSpace }));
    assert.deepEqual(crumb, { clamp: '2', wrap: 'normal' }, '面包屑支持两行');
    await page.locator('.dl-pop-object').tap();
    await page.locator('[data-focus-id="station_002"]').tap();
    const readable = await assertFocus(page, ['station_002'], `${label}/对象`);
    assert.ok(readable.zoom >= 0.6 - 0.001, `${label}: 单个可读节点保持 12px 字号`);
    for (const [text, factor] of [['Zoom out', 1 / 1.2], ['Zoom in', 1.2]]) {
      const zoom = (await camera())[2];
      await page.getByRole('button', { name: text, exact: true }).tap(); await cameraSettled(page);
      const actual = (await camera())[2];
      assert.ok(Math.abs(actual - zoom * factor) < 1e-6, `${label}: 「${text}」按 1.2 倍调整缩放：${zoom} → ${actual}`);
      assert.equal((await zoomValue.innerText()).trim(), `${Math.round(actual * 100)}%`, `${label}: 缩放后百分比同步更新`);
    }
    await fab.tap();
    await page.locator('.dl-toc').waitFor();
    await uiSettled(page, '.dl-toc');
    assert.equal(await page.locator('.dl-zoom').isVisible(), false, `${label}: 目录抽屉打开时隐藏缩放条`);
    await assertTargets(page, ['.dl-toc-collapse', '.dl-toc-controls .theme-toggle', '.dl-toc-language button', '.dl-toc-font button']);
    await page.getByRole('radio', { name: '中文', exact: true }).tap();
    await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
    assert.equal(await page.getByRole('radio', { name: '中文', exact: true }).getAttribute('aria-checked'), 'true');
    await page.getByRole('radio', { name: 'English', exact: true }).tap();
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    assert.equal(await page.evaluate(() => localStorage.getItem('turing.locale')), 'en');
    await page.locator('.dl-toc-controls .theme-toggle').tap();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.locator('.dl-toc-collapse').tap();
    await page.locator('.dl-toc').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Fit diagram', exact: true }).tap();
    const overview = await assertOverview(page, `${label}/铺满`);
    if (out) await page.screenshot({ path: join(out, `${label}-fit.png`) });
    report.push({ label, initial, whole, focused, readable, overview });
    await h.closePage(page);
  }
  if (out) await writeFile(join(out, 'measurements.json'), JSON.stringify(report, null, 2) + '\n');
}
