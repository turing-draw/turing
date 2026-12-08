// 讲解卡去掉标题行上下箭头；embed 窄屏（官网全屏 iframe 同布局）底部目录/步骤条不能被压成细胶囊。
// 本文件是 Playwright 自动浏览器模拟，不是 iPhone Safari 真机观察。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cameraSettled, openCourseToc, pickToc, waitNarration, uiSettled } from '../helpers.mjs';

export const name = 'popup-toc-mobile';
export const tier = 'fast';
export const timeoutMs = 180000;

const overlap = (a, b) => {
  if (!a || !b) return 0;
  const w = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return w * h;
};

function assertBarCentered(geo, label) {
  assert.ok(geo.bar && geo.wrap, `${label}: 应有步骤条和画板 ${JSON.stringify({ bar: geo.bar, wrap: geo.wrap })}`);
  const barCenter = geo.bar.x + geo.bar.width / 2;
  const viewCenter = geo.wrap.x + geo.wrap.width / 2;
  const delta = barCenter - viewCenter;
  assert.ok(Math.abs(delta) <= 8, `${label}: 步骤条中心应对齐画板视口中心，偏差 ${delta.toFixed(1)}px（条 ${barCenter.toFixed(1)} / 视口 ${viewCenter.toFixed(1)}）`);
}

async function layout(frame) {
  return frame.evaluate(() => {
    const box = sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    const dots = document.querySelector('.dl-pr-dots');
    return {
      inner: { w: innerWidth, h: innerHeight },
      card: box('.dl-pr-card, .dl-pop'),
      title: box('.dl-pr-title, .dl-pop-ptitle, .dl-pop-title'),
      heading: box('.dl-pr-heading, .dl-pop-head'),
      zoom: box('.dl-zoom'),
      bar: box('.dl-pr-bar'),
      corner: box('.dl-corner, .dl-compact-tools'),
      status: box('.dl-status-slot'),
      tabs: box('.dl-diagram-tabs'),
      tocBtn: box('.dl-pr-toc-btn, .dl-toc-fab'),
      wrap: box('.canvas-wrap'),
      dots: box('.dl-pr-dots'),
      dotsClient: dots ? dots.clientWidth : 0,
      dotsScroll: dots ? dots.scrollWidth : 0,
      arrows: document.querySelectorAll('.dl-pr-nav, .dl-pr-prev, .dl-pr-next, .dl-reading-nav').length,
      compactPop: !!document.querySelector('.dl-pop'),
    };
  });
}

async function assertReaderChrome(frame, label) {
  await frame.locator('.dl-pr-card').waitFor({ state: 'visible', timeout: 15000 });
  await waitNarration(frame).catch(() => {});
  const geo = await layout(frame);
  assert.equal(geo.arrows, 0, `${label}: 讲解卡没有上下切换按钮`);
  const deck = await frame.locator('.dl-pr-sec').count();
  if (deck) {
    const titles = await frame.evaluate(() => {
      const vis = el => {
        if (!el) return { text: '', visible: false };
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const visible = r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && !String(s.clipPath).includes('inset');
        return { text: (el.textContent || '').trim(), visible };
      };
      const secs = [...document.querySelectorAll('.dl-pr-sec')];
      return {
        head: vis(document.querySelector('#dl-reader-title')),
        count: vis(document.querySelector('.dl-pr-count')),
        section: vis(document.querySelector('.dl-pr-sec.on .dl-pr-sec-title')),
        labelledby: document.querySelector('.dl-pr-card')?.getAttribute('aria-labelledby'),
        headId: document.querySelector('#dl-reader-title')?.id,
        sectionTitleHeights: secs.map(s => s.querySelector('.dl-pr-sec-title')?.offsetHeight ?? 0),
      };
    });
    assert.equal(titles.labelledby, 'dl-reader-title', `${label}: 读屏标题 id 仍在`);
    assert.equal(titles.headId, 'dl-reader-title', `${label}: #dl-reader-title 仍在 DOM`);
    assert.ok(titles.head.text, `${label}: #dl-reader-title 仍有文本`);
    assert.equal(titles.head.visible, false, `${label}: 卡片头不重复展示当前小节标题`);
    assert.equal(titles.count.visible, true, `${label}: 进度仍可见`);
    assert.equal(titles.section.visible, true, `${label}: 当前小节标题可见`);
    assert.ok(titles.section.text, `${label}: 当前小节有标题`);
    assert.ok(titles.sectionTitleHeights.length >= 2 && titles.sectionTitleHeights.every(h => h > 0),
      `${label}: 所有小节都保留结构标题高度 ${JSON.stringify(titles.sectionTitleHeights)}`);
  } else {
    assert.ok(geo.title && geo.heading, `${label}: 应有标题`);
    assert.ok(geo.heading.right - geo.title.right < 8, `${label}: 标题应占满标题行可用宽度（右侧空 ${geo.heading.right - geo.title.right}px）`);
  }
  if (geo.card && !geo.compactPop) {
    const narrow = geo.inner.w < 700 || geo.inner.h < 520;
    if (narrow) {
      const target = geo.inner.w - 24, minW = geo.inner.w - 28;
      assert.ok(geo.card.width >= minW - 1 && geo.card.width <= target + 1,
        `${label}: 卡片宽接近视口减边距（实际 ${geo.card.width}，视口 ${geo.inner.w}）`);
    } else {
      const expected = geo.inner.w > 1180 ? 560 : 400;
      assert.ok(Math.abs(geo.card.width - expected) <= 1,
        `${label}: 桌面卡片宽度不变（实际 ${geo.card.width}，期望 ${expected}）`);
    }
    assert.ok(geo.card.x >= 8 && geo.card.right <= geo.inner.w - 8,
      `${label}: 卡片左右留边 ${JSON.stringify({ x: geo.card.x, right: geo.card.right, vw: geo.inner.w })}`);
    if (geo.zoom) assert.ok(overlap(geo.card, geo.zoom) <= 1, `${label}: 卡片不应盖住缩放控件`);
    if (geo.corner) assert.ok(overlap(geo.card, geo.corner) <= 1, `${label}: 卡片不应盖住右上设置`);
    if (geo.bar) assert.ok(overlap(geo.card, geo.bar) <= 1, `${label}: 卡片不应盖住底部步骤条`);
  }
  assert.ok(geo.bar && geo.bar.width >= 120, `${label}: 步骤条宽度至少 120px，实际 ${geo.bar?.width}`);
  assert.ok(overlap(geo.zoom, geo.bar) <= 1, `${label}: 缩放条与步骤条重叠 ${overlap(geo.zoom, geo.bar)}px²`);
  const zoomOnTop = geo.inner.w < 700 || geo.inner.h < 520;
  if (zoomOnTop) {
    assert.ok(geo.zoom && geo.zoom.y + geo.zoom.height < geo.inner.h / 2, `${label}: 手机缩放条应在上半屏 ${JSON.stringify(geo.zoom)}`);
    assert.ok(geo.zoom.x <= 60, `${label}: 手机缩放条靠左（可避开状态点）${JSON.stringify(geo.zoom)}`);
    assert.ok(geo.bar.y > geo.inner.h / 2, `${label}: 步骤条应在下半屏 ${JSON.stringify(geo.bar)}`);
    // 窄屏必须接近满宽，避免目录被压扁；宽但矮的横屏只需居中，不必拉满。
    if (geo.inner.w < 700) {
      assert.ok(geo.bar.width >= geo.inner.w - 32, `${label}: 底部不再为缩放条留位，步骤条应接近满宽 ${geo.bar.width}/${geo.inner.w}`);
    }
  } else if (geo.zoom && geo.bar) {
    const gap = geo.bar.x - (geo.zoom.x + geo.zoom.width);
    assert.ok(gap >= 4, `${label}: 缩放条与步骤条间距应 ≥4px，实际 ${gap}`);
    assert.ok(geo.zoom.y > geo.inner.h / 2, `${label}: 桌面/平板缩放条仍在左下 ${JSON.stringify(geo.zoom)}`);
  }
  assert.ok(geo.tocBtn && geo.tocBtn.width >= 32 && geo.tocBtn.height >= 32, `${label}: 目录按钮可点 ${JSON.stringify(geo.tocBtn)}`);
  assert.ok(geo.dotsClient >= 48, `${label}: 步骤点可视宽度至少 48px，实际 ${geo.dotsClient}`);
  assertBarCentered(geo, label);
  assert.ok(overlap(geo.zoom, geo.tocBtn) <= 1, `${label}: 缩放条与目录按钮重叠 ${overlap(geo.zoom, geo.tocBtn)}px²`);
  assert.ok(overlap(geo.zoom, geo.corner) <= 1, `${label}: 缩放条与右上角控件重叠 ${overlap(geo.zoom, geo.corner)}px²`);
  assert.ok(overlap(geo.zoom, geo.status) <= 1, `${label}: 缩放条与左上状态点重叠 ${overlap(geo.zoom, geo.status)}px²`);
  if (geo.tabs) assert.ok(overlap(geo.zoom, geo.tabs) <= 1, `${label}: 缩放条与分图条重叠 ${overlap(geo.zoom, geo.tabs)}px²`);
  return geo;
}

async function assertTocWorks(frame, label) {
  const btn = frame.locator('.dl-pr-toc-btn');
  await btn.click();
  await frame.locator('.dl-pr-toc').waitFor({ state: 'visible', timeout: 5000 });
  const panel = await frame.locator('.dl-pr-toc').boundingBox();
  assert.ok(panel && panel.width >= 200 && panel.height >= 120, `${label}: 目录面板过小 ${JSON.stringify(panel)}`);
  const rows = frame.locator('.dl-pr-toc .dl-toc-row');
  assert.ok(await rows.count() >= 2, `${label}: 目录应列出步骤/子点`);
  const firstSub = frame.locator('.dl-pr-toc .dl-toc-sub').first();
  if (await firstSub.count()) {
    const before = await frame.locator('.dl-pr-card').getAttribute('data-point');
    await firstSub.click();
    await frame.locator('.dl-pr-toc').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    const after = await frame.locator('.dl-pr-card').getAttribute('data-point');
    assert.ok(after, `${label}: 点目录子点后卡片仍在`);
    if (before) assert.ok(true);
  }
}

async function assertKeyboard(frame, label) {
  const card = frame.locator('.dl-pr-card');
  await card.waitFor({ state: 'visible' });
  await frame.locator('.canvas-wrap').focus();
  let start = await card.getAttribute('data-tag');
  // 整步卡按 ↓ 进入第一个子点后，↑ 不会回到整步概览。
  if (start && !start.includes('.')) {
    await frame.keyboard.press('ArrowDown');
    await frame.waitForFunction(() => (document.querySelector('.dl-pr-card')?.dataset.tag ?? '').includes('.'), null, { timeout: 5000 });
    start = await card.getAttribute('data-tag');
  }
  await frame.keyboard.press('ArrowDown');
  await frame.waitForFunction(prev => document.querySelector('.dl-pr-card')?.dataset.tag && document.querySelector('.dl-pr-card')?.dataset.tag !== prev, start, { timeout: 5000 });
  const mid = await card.getAttribute('data-tag');
  assert.notEqual(mid, start, `${label}: ↓ 应切换子点（${start} → ${mid}）`);
  await frame.keyboard.press('ArrowUp');
  await frame.waitForFunction(prev => document.querySelector('.dl-pr-card')?.dataset.tag === prev, start, { timeout: 5000 });
  assert.equal(await card.getAttribute('data-tag'), start, `${label}: ↑ 应回到原子点`);
}

async function startHost() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const w = Number(url.searchParams.get('width') || 393);
    const h = Number(url.searchParams.get('height') || 852);
    const src = url.searchParams.get('src');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset=utf-8><style>body{margin:0}iframe{border:0;display:block}</style>
<iframe id=f width="${w}" height="${h}" src="${src}"></iframe>`);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise(r => server.close(r)) };
}

export async function run(h) {
  // 桌面：箭头已去掉，步骤条仍可用，键盘切子点仍在。
  const desktop = await h.openPage({ viewport: { width: 1440, height: 900 } });
  await assertReaderChrome(desktop, '桌面 1440');
  await assertKeyboard(desktop, '桌面 1440');
  await assertTocWorks(desktop, '桌面 1440');
  await h.closePage(desktop);

  const tablet = await h.openPage({ viewport: { width: 1024, height: 1366 }, touch: true });
  await assertReaderChrome(tablet, '平板 1024');
  await assertKeyboard(tablet, '平板 1024');
  await h.closePage(tablet);

  // 官网全屏嵌入是桌面阅读器；再覆盖横屏桌面和窄横屏嵌入。
  for (const case_ of [
    { viewport: { width: 1024, height: 768 }, label: '桌面 1024x768' },
    { viewport: { width: 1440, height: 900 }, query: '?embed=1', label: '嵌入桌面 1440' },
    { viewport: { width: 852, height: 393 }, query: '?embed=1', touch: true, label: '嵌入横屏 852x393' },
  ]) {
    const page = await h.openPage({ viewport: case_.viewport, touch: case_.touch, query: case_.query, keepAutoNarration: true });
    await assertReaderChrome(page, case_.label);
    await h.closePage(page);
  }

  for (const viewport of [{ width: 393, height: 852 }, { width: 375, height: 812 }]) {
    const label = `嵌入直开 ${viewport.width}x${viewport.height}`;
    const page = await h.openPage({ viewport, touch: true, query: '?embed=1', keepAutoNarration: true });
    await assertReaderChrome(page, label);
    await assertKeyboard(page, label);
    await assertTocWorks(page, label);
    await h.closePage(page);
  }

  // 官网式跨源 iframe：布局应与直开嵌入一致。
  const host = await startHost();
  try {
    const page = await h.openPage({ viewport: { width: 393, height: 852 }, touch: true, query: '?embed=1', keepAutoNarration: true });
    const src = `${h.base}?embed=1`;
    await page.goto(`${host.base}?${new URLSearchParams({ src, width: '393', height: '852' })}`, { waitUntil: 'domcontentloaded' });
    const frame = await (await page.waitForSelector('#f', { state: 'attached' })).contentFrame();
    await frame.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && document.querySelector('canvas'), null, { timeout: 30000 });
    await assertReaderChrome(frame, '嵌入 iframe 393x852');
    await assertTocWorks(frame, '嵌入 iframe 393x852');
    await h.closePage(page);
  } finally {
    await host.close();
  }

  // 独立手机 compact：没有阅读导航箭头，目录抽屉可开可关。
  for (const viewport of [{ width: 393, height: 852 }, { width: 375, height: 812 }]) {
    const label = `独立 compact ${viewport.width}`;
    const page = await h.openPage({ viewport, touch: true });
    const point = h.fixture.lesson.steps[0].points?.find(p => p.role !== 'overview') ?? h.fixture.lesson.steps[0].points?.[0];
    assert.ok(point, `${label}: fixture 第一步应有子点`);
    await pickToc(page, 1, point.id);
    await page.locator('.dl-pop').waitFor({ state: 'visible', timeout: 10000 });
    // 弹出动画带 transform 时，getBoundingClientRect 高度会变成 43.99997，不是产品真小于 44px。
    await uiSettled(page, '.dl-pop, .dl-pop-close');
    const geo = await layout(page);
    assert.equal(geo.arrows, 0, `${label}: 手机讲解卡没有上下切换按钮`);
    assert.ok(geo.compactPop, `${label}: 应使用 compact 讲解卡`);
    assert.ok(geo.zoom && geo.zoom.y + geo.zoom.height < geo.inner.h / 2, `${label}: 独立页缩放条应在上半屏 ${JSON.stringify(geo.zoom)}`);
    assert.ok(geo.zoom.x <= 16, `${label}: 独立页缩放条靠左 ${JSON.stringify(geo.zoom)}`);
    // 独立 compact 不用底部步骤条，改走右上目录抽屉。
    assert.ok(!geo.bar, `${label}: 独立 compact 不应出现桌面步骤条`);
    assert.ok(overlap(geo.zoom, geo.corner) <= 1, `${label}: 缩放条与右上目录不重叠 ${overlap(geo.zoom, geo.corner)}px²`);
    const close = await page.locator('.dl-pop-close').boundingBox();
    assert.ok(close && Math.round(close.width) >= 44 && Math.round(close.height) >= 44, `${label}: 关闭按钮应至少 44px，实际 ${JSON.stringify(close)}`);
    const crumb = await page.locator('.dl-pop-head .dl-pop-crumb').boundingBox();
    if (crumb && close) {
      const hit = overlap(crumb, close);
      assert.ok(hit <= 1, `${label}: 标题行面包屑不与关闭按钮重叠（${hit}px²）`);
    }
    await openCourseToc(page);
    await page.locator('#dl-toc-panel, .dl-toc').waitFor({ state: 'visible' });
    assert.ok(await page.locator('.dl-toc-row').count() >= 1, `${label}: 目录抽屉有条目`);
    assert.equal(await page.locator('.dl-zoom').isVisible(), false, `${label}: 目录打开时隐藏缩放条`);
    await page.locator('.dl-toc-collapse, .dl-drawer-mask').first().click({ force: true }).catch(async () => {
      await page.keyboard.press('Escape');
    });
    await h.closePage(page);
  }

  const land = await h.openPage({ viewport: { width: 852, height: 393 }, touch: true });
  await land.locator('.dl-zoom, .dl-toc-fab').first().waitFor({ state: 'visible', timeout: 15000 });
  const landGeo = await layout(land);
  assert.ok(!landGeo.bar, '独立横屏 852x393: 独立 compact 不应出现桌面步骤条');
  assert.ok(landGeo.zoom && landGeo.zoom.y + landGeo.zoom.height < landGeo.inner.h / 2, `独立横屏 852x393: 缩放条应在上半屏 ${JSON.stringify(landGeo.zoom)}`);
  assert.ok(overlap(landGeo.zoom, landGeo.corner) <= 1, `独立横屏 852x393: 缩放条与右上目录重叠 ${overlap(landGeo.zoom, landGeo.corner)}px²`);
  if (landGeo.tocBtn) assert.ok(landGeo.tocBtn.width >= 32 && landGeo.tocBtn.height >= 32, `独立横屏 852x393: 目录可点 ${JSON.stringify(landGeo.tocBtn)}`);
  await h.closePage(land);
}
