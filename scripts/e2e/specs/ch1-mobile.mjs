import { openCourseToc, waitNarration, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mobileLongTextFixture } from '../../fixtures/ch1-mobile.mjs';

export const name = 'ch1-mobile';
export const tier = 'fast';
// Includes multiple viewports/themes or repeated PNG/PDF exports.
export const timeoutMs = 180_000;

// 基线：仓库已有的 e2e-lesson.json；长链接场景只在内存中合成文字。
// 画布高度按顶部控件底边到卡片顶边的连续区域计算，不把控件遮住的部分算入。
const out = process.env.CH1_MOBILE_OUT;
const measurements = {};
const card = page => page.locator('.dl-pop');
const scroll = page => page.locator('.dl-pop-scroll');
const hint = page => page.locator('.dl-pop-read');

async function screenshot(page, name) {
  if (!out) return;
  await mkdir(out, { recursive: true });
  await page.screenshot({ path: join(out, `${name}.png`) });
}

async function chooseStep(page, touch = true) {
  if (touch) {
    await page.locator('.dl-toc-fab').tap();
    await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').tap();
  } else { await openCourseToc(page); await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click(); await waitNarration(page); }
  await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1');
  await cameraSettled(page);
}

function focusNodes(lesson, point) {
  const nodes = new Set(lesson.nodes.map(node => node.id));
  const groups = new Map((lesson.groups ?? []).map(group => [group.id, group.children]));
  const edges = new Map(lesson.edges.map(edge => [edge.id, edge]));
  const result = new Set();
  const visit = id => {
    if (nodes.has(id)) result.add(id);
    if (groups.has(id)) for (const child of groups.get(id)) visit(child);
    const edge = edges.get(id);
    if (edge) { if (nodes.has(edge.from)) result.add(edge.from); if (nodes.has(edge.to)) result.add(edge.to); }
  };
  for (const id of point.focus) visit(id);
  return [...result];
}

async function measure(page, focus = []) {
  return page.evaluate(ids => {
    const card = document.querySelector('.dl-pop').getBoundingClientRect();
    const controls = ['.dl-diagram-tabs', '.dl-toc-fab'].flatMap(selector => [...document.querySelectorAll(selector)])
      .filter(el => el.checkVisibility({ checkVisibilityCSS: true }))
      .map(el => el.getBoundingClientRect().bottom);
    const top = Math.max(0, ...controls);
    const region = document.querySelector('.dl-pop-scroll').getBoundingClientRect();
    const firstText = document.querySelector('.dl-pop-body p');
    let visibleBody = 0;
    if (firstText) {
      const rect = firstText.getBoundingClientRect();
      visibleBody = Math.max(0, Math.min(rect.bottom, region.bottom) - Math.max(rect.top, region.top));
    }
    const state = window.__dlApi.getAppState();
    const zoom = Number(state.zoom.value);
    const wanted = new Set(ids);
    const readable = window.__dlApi.getSceneElements().filter(el => el.type === 'text' && el.containerId && wanted.has(el.containerId) && !el.isDeleted && el.opacity >= 80)
      .map(el => {
        const left = (el.x + state.scrollX) * zoom + state.offsetLeft;
        const right = (el.x + el.width + state.scrollX) * zoom + state.offsetLeft;
        const y = (el.y + state.scrollY) * zoom + state.offsetTop;
        const bottom = (el.y + el.height + state.scrollY) * zoom + state.offsetTop;
        return { node: el.containerId, fontPx: el.fontSize * zoom, left, right, top: y, bottom };
      }).filter(item => item.left >= 0 && item.right <= innerWidth && item.top >= top && item.bottom <= card.top);
    const body = document.querySelector('.dl-pop-body');
    const focusBoxes = window.__dlApi.getSceneElements().filter(el => wanted.has(el.id) && !el.isDeleted).map(el => ({
      id: el.id, left: (el.x + state.scrollX) * zoom + state.offsetLeft, right: (el.x + el.width + state.scrollX) * zoom + state.offsetLeft,
      top: (el.y + state.scrollY) * zoom + state.offsetTop, bottom: (el.y + el.height + state.scrollY) * zoom + state.offsetTop,
    }));
    return { viewport: [innerWidth, innerHeight], topControlsBottom: top, cardTop: card.top,
      clearHeight: Math.max(0, card.top - top), clearRatio: Math.max(0, card.top - top) / innerHeight,
      bodyVisiblePx: visibleBody, bodyFontPx: body ? parseFloat(getComputedStyle(body).fontSize) : null,
      cardHeight: card.height, scrollHeight: region.height, zoom, readable, focusBoxes };
  }, focus);
}

async function checkLayout(page, label, point, fixture) {
  await cameraSettled(page);
  const result = await measure(page, point ? focusNodes(fixture.lesson, point) : []);
  measurements[label] = result;
  console.log(`CH1_MOBILE_MEASUREMENT ${label} ${JSON.stringify(result)}`);
  // 首段阅读空间增加到 40vh；顶部控件与卡片之间仍至少保留 30vh 画布。
  assert.ok(result.clearRatio >= 0.3 - 0.001, `${label} 画布连续高度至少 30vh：${JSON.stringify(result)}`);
  assert.ok(result.cardHeight <= result.viewport[1] * 0.4 + 1, `${label} 讲解卡不超过 40vh：${result.cardHeight}`);
  assert.ok(result.bodyVisiblePx >= 10, `${label} 默认应显示正文开头：${JSON.stringify(result)}`);
  if (point) {
    assert.ok(result.readable.length > 0 && result.focusBoxes.every(box => box.left >= -1 && box.right <= result.viewport[0] + 1
      && box.top >= result.topControlsBottom - 1 && box.bottom <= result.cardTop + 1),
    `${label} 子点焦点完整留在卡片外：${JSON.stringify(result)}`);
    // 大范围焦点允许缩小以完整显示；下方 focusObject 继续逐个验证 12px 可读对象入口。
    if (result.zoom >= 0.6) assert.ok(result.readable.some(item => item.fontPx >= 12 - 0.1), `${label} 可读镜头保持 12px 字号`);
  }
  return result;
}

async function gotoEnd(page, touch = true, collect = false) {
  const seen = new Set();
  let expected = [];
  for (let i = 0; i < 80; i++) {
    if (collect) {
      const fragments = await page.evaluate(() => {
        const region = document.querySelector('.dl-pop-scroll');
        const body = region.querySelector('.dl-pop-body');
        const bounds = region.getBoundingClientRect();
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        const all = [], visible = [];
        let node, index = 0;
        while ((node = walker.nextNode())) {
          if (!node.nodeValue.trim()) continue;
          const range = document.createRange(); range.selectNodeContents(node);
          [...range.getClientRects()].forEach((rect, line) => {
            if (!rect.width || !rect.height) return;
            const key = `${index}:${line}`; all.push(key);
            if (rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1) visible.push(key);
          });
          index++;
        }
        return { all, visible };
      });
      expected = fragments.all;
      for (const key of fragments.visible) seen.add(key);
    }
    if ((await hint(page).innerText()).includes('回到开头')) break;
    const before = await scroll(page).evaluate(el => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight,
      hint: document.querySelector('.dl-pop-read')?.textContent }));
    if (touch) await hint(page).tap(); else await hint(page).click();
    await page.waitForFunction(top => document.querySelector('.dl-pop-scroll').scrollTop > top, before.top, { timeout: 4000 })
      .catch(async error => {
        const after = await scroll(page).evaluate(el => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight,
          hint: document.querySelector('.dl-pop-read')?.textContent }));
        throw new Error(`继续阅读按钮必须向下滚动：${JSON.stringify({ before, after })}`, { cause: error });
      });
    if (i === 79) throw new Error('继续阅读未能到达正文末尾');
  }
  if (collect) assert.deepEqual(expected.filter(key => !seen.has(key)), [], '正文的每一行都应能完整滚入可读区域');
}

async function returnToTop(page, touch = true) {
  await gotoEnd(page, touch);
  const before = await scroll(page).evaluate(el => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight,
    hint: document.querySelector('.dl-pop-read')?.textContent }));
  if (touch) await hint(page).tap(); else await hint(page).click();
  await page.waitForFunction(() => document.querySelector('.dl-pop-scroll').scrollTop === 0).catch(async error => {
    const after = await scroll(page).evaluate(el => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight,
      hint: document.querySelector('.dl-pop-read')?.textContent }));
    throw new Error(`回到开头未生效：${JSON.stringify({ before, after })}`, { cause: error });
  });
}

async function keyboardHint(page) {
  await page.locator('.dl-pop-close').focus();
  let reached = false;
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement === document.querySelector('.dl-pop-read'))) { reached = true; break; }
  }
  assert.ok(reached, '继续阅读提示应能通过 Tab 到达');
  const before = await scroll(page).evaluate(el => el.scrollTop);
  await page.keyboard.press('Enter');
  await page.waitForFunction(top => document.querySelector('.dl-pop-scroll').scrollTop !== top, before, { timeout: 4000 })
    .catch(error => { throw new Error('继续阅读提示应能用键盘操作', { cause: error }); });
}

// 快速连点时 scroll 事件和 React 状态可能还没刷新；每次都应根据真实滚动位置前进或回到开头。
async function rapidReadingActions(page) {
  await page.waitForFunction(() => document.querySelector('.dl-pop-read')?.textContent.includes('继续阅读'));
  const state = await page.evaluate(() => {
    const region = document.querySelector('.dl-pop-scroll');
    const button = document.querySelector('.dl-pop-read');
    const max = region.scrollHeight - region.clientHeight;
    const delta = Math.max(40, region.clientHeight - 30);
    const advances = Math.ceil(max / delta);
    for (let i = 0; i < advances; i++) button.click();
    const atEnd = region.scrollTop;
    button.click();
    return { max, advances, atEnd, afterReturn: region.scrollTop };
  });
  assert.ok(state.max > 0 && state.atEnd >= state.max - 1, `连点应到达末尾：${JSON.stringify(state)}`);
  assert.equal(state.afterReturn, 0, `到达末尾后再次点击应回到开头：${JSON.stringify(state)}`);
  await page.waitForFunction(() => document.querySelector('.dl-pop-read')?.textContent.includes('继续阅读'));
}

async function choosePoint(page, point) {
  const entry = page.locator(`.dl-pop-sub[data-point=${JSON.stringify(point.id)}]`);
  await entry.tap();
  await page.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1.1');
  assert.equal(await scroll(page).evaluate(el => el.scrollTop), 0, '进入子点应从正文开头开始');
}

async function focusObject(page, id, group = false) {
  await page.getByRole('button', { name: '图中对象' }).tap();
  const menu = page.getByRole('region', { name: '图中对象' });
  const item = menu.locator(`[data-focus-id=${JSON.stringify(id)}]`);
  assert.equal(await item.count(), 1, '图中对象应列出当前焦点');
  await item.tap();
  await menu.waitFor({ state: 'hidden' });
  await cameraSettled(page);
  const target = await page.evaluate(({ id, group }) => {
    const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
    const e = api.getSceneElements().find(el => el.type === 'text' && !el.isDeleted && (group
      ? el.customData?.dlOwner === id && el.id.startsWith(`${id}_title`)
      : el.containerId === id));
    if (!e) return null;
    const top = Math.max(...['.dl-diagram-tabs', '.dl-toc-fab']
      .flatMap(selector => [...document.querySelectorAll(selector)])
      .filter(el => el.checkVisibility({ checkVisibilityCSS: true })).map(el => el.getBoundingClientRect().bottom));
    const cardTop = document.querySelector('.dl-pop').getBoundingClientRect().top;
    return { viewportWidth: innerWidth, font: e.fontSize * z, left: (e.x + s.scrollX) * z + s.offsetLeft,
      right: (e.x + e.width + s.scrollX) * z + s.offsetLeft,
      top: (e.y + s.scrollY) * z + s.offsetTop, bottom: (e.y + e.height + s.scrollY) * z + s.offsetTop,
      safeTop: top, cardTop };
  }, { id, group });
  assert.ok(target && target.font >= 11.9 && target.left >= -1 && target.right <= target.viewportWidth + 1
    && target.top >= target.safeTop - 1 && target.bottom <= target.cardTop + 1,
  `图中对象应能逐个定位到可读区域：${id} ${JSON.stringify(target)}`);
}

async function linkLines(page) {
  const result = await page.evaluate(() => {
    const body = document.querySelector('.dl-pop-body p');
    const link = body.querySelector('a');
    const style = getComputedStyle(body);
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const tops = [];
    let node;
    while ((node = walker.nextNode())) {
      for (let i = 0; i < node.length; i++) {
        const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 1);
        const rect = range.getBoundingClientRect();
        if (rect.width && rect.height) tops.push(Math.round(rect.top * 10) / 10);
      }
    }
    return { display: getComputedStyle(link).display, lines: link.getClientRects().length,
      lineHeight: parseFloat(style.lineHeight), tops: [...new Set(tops)].sort((a, b) => a - b) };
  });
  assert.equal(result.display, 'inline', '长链接应保持同行排版');
  assert.ok(result.lines >= 2, `合成长链接应实际换行：${JSON.stringify(result)}`);
  for (let i = 1; i < result.tops.length; i++) assert.ok(Math.abs(result.tops[i] - result.tops[i - 1] - result.lineHeight) < 1.5,
    `长链接前后的行距应一致：${JSON.stringify(result)}`);
}

export async function run(h) {
  const baseline = structuredClone(h.fixture);
  baseline.lesson.steps[0].points[0].focus.push('station_021');
  const first = baseline.lesson.steps[0].points[0];
  const phone = await h.openPage({ viewport: { width: 390, height: 844 }, touch: true, fixture: baseline });
  await chooseStep(phone);
  await checkLayout(phone, '390-light-step', null, baseline);
  await hint(phone).waitFor({ state: 'visible' });
  await screenshot(phone, 'phone-light-step');
  await rapidReadingActions(phone);
  await keyboardHint(phone);
  await returnToTop(phone);
  await gotoEnd(phone, true, true);
  await choosePoint(phone, first);
  await checkLayout(phone, '390-light-point-1', first, baseline);
  await screenshot(phone, 'phone-light-point-1');
  const scrollBeforeFocus = await scroll(phone).evaluate(el => el.scrollTop);
  const objectButton = phone.getByRole('button', { name: '图中对象' });
  await objectButton.focus();
  await phone.keyboard.press('Enter');
  await phone.getByRole('region', { name: '图中对象' }).waitFor({ state: 'visible' });
  assert.equal(await phone.locator('[data-focus-id="station_021"]').count(), 0, '移出画布的图例不能作为定位目标');
  await phone.keyboard.press('Escape');
  assert.equal(await phone.getByRole('region', { name: '图中对象' }).count(), 0, 'Esc 应关闭对象列表');
  assert.equal(await objectButton.evaluate(el => document.activeElement === el), true, '关闭后焦点应返回入口');
  assert.ok(await card(phone).isVisible(), '关闭对象列表不能关闭讲解');
  await focusObject(phone, 'zone_007', true);
  await focusObject(phone, 'station_016');
  assert.equal(await scroll(phone).evaluate(el => el.scrollTop), scrollBeforeFocus, '定位对象不能重置讲解滚动');
  assert.equal((await phone.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim(), '1.1', '定位对象不能切换子点');
  assert.equal(await phone.locator('.dl-demo').count(), 0, '演示按钮已删除（2026-11-10）');
  await phone.keyboard.press('ArrowDown');
  await phone.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1.2');
  await checkLayout(phone, '390-light-point-2', baseline.lesson.steps[0].points[1], baseline);
  await screenshot(phone, 'phone-light-point-2');
  await phone.locator('.dl-pop-crumb').tap();
  await phone.waitForFunction(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === '1');
  await h.closePage(phone);

  for (const scenario of [
    { name: '390-dark', viewport: { width: 390, height: 844 }, theme: 'dark' },
    { name: '320-light', viewport: { width: 320, height: 568 }, theme: 'light' },
  ]) {
    const page = await h.openPage({ ...scenario, touch: true, fixture: baseline });
    await chooseStep(page);
    await checkLayout(page, `${scenario.name}-step`, null, baseline);
    if (scenario.name === '320-light') {
      assert.equal(await page.getByRole('navigation', {name:'子点导航', exact:true}).count(), 0, 'short compact card has no subpoint arrow pair');
      const close = await page.getByRole('button',{name:'关闭',exact:true}).boundingBox();
      assert.ok(close.width>=44 && close.height>=44,'short-card close keeps a 44px touch target');
      const title = await page.locator('.dl-pop-scroll .dl-pop-title').boundingBox();
      assert.ok(title && title.width >= 160, 'short-card body title uses the card width released by the arrows');
      if (title && close) {
        const w = Math.max(0, Math.min(title.x + title.width, close.x + close.width) - Math.max(title.x, close.x));
        const h = Math.max(0, Math.min(title.y + title.height, close.y + close.height) - Math.max(title.y, close.y));
        assert.ok(w * h <= 1, 'short-card body title does not overlap the close button');
      }
    }

    await hint(page).waitFor({ state: 'visible' });
    await screenshot(page, `${scenario.name}-step`);
    await gotoEnd(page);
    await choosePoint(page, first);
    await checkLayout(page, `${scenario.name}-point`, first, baseline);
    await screenshot(page, `${scenario.name}-point`);
    await focusObject(page, 'station_002');
    await h.closePage(page);
  }

  const synthetic = mobileLongTextFixture(baseline);
  const long = await h.openPage({ viewport: { width: 390, height: 844 }, touch: true, fixture: synthetic });
  await chooseStep(long);
  await linkLines(long);
  await screenshot(long, 'phone-long-links');
  await gotoEnd(long, true, true);
  await choosePoint(long, synthetic.lesson.steps[0].points[0]);
  await hint(long).waitFor({ state: 'visible' });
  await gotoEnd(long, true, true);
  await h.closePage(long);

  for (const scenario of [
    { name: 'ipad-portrait', viewport: { width: 820, height: 1180 }, touch: true },
    { name: 'desktop', viewport: { width: 1440, height: 900 }, touch: false },
  ]) {
    const page = await h.openPage({ ...scenario, fixture: baseline });
    // 这两种尺寸继续使用右侧面板。
    await openCourseToc(page);
    await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click();
    await waitNarration(page);
    await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.tag.trim() === '1');
    assert.equal(await page.locator('.dl-pop').count(), 0, `${scenario.name} 不应变成手机卡片`);
    assert.equal(await page.locator('.dl-pr-body').isVisible(), true, `${scenario.name} 讲解面板应可见`);
    await screenshot(page, `${scenario.name}-step`);
    await h.closePage(page);
  }
  if (out) {
    await mkdir(out, { recursive: true });
    await writeFile(join(out, 'measurements.json'), JSON.stringify({ baseline: 'scripts/fixtures/e2e-lesson.json', measurements }, null, 2) + '\n');
  }
  console.log(`CH1_MOBILE_METRICS ${JSON.stringify(measurements)}`);
}
