import assert from 'node:assert/strict';
import { cameraSettled, uiSettled } from '../helpers.mjs';

export const name = 'canvas-font';
export const tier = 'fast';
export const timeoutMs = 90_000;

const sceneFonts = page => page.evaluate(() => {
  const els = window.__dlApi?.getSceneElements().filter(el => !el.isDeleted && el.type === 'text' && !el.customData?.dlCodeName) ?? [];
  return [...new Set(els.map(el => el.fontFamily))].sort((a, b) => a - b);
});

const readingState = page => page.evaluate(() => {
  const state = window.__dlApi.getAppState(), card = document.querySelector('.dl-pr-card');
  return {
    step: card?.dataset.step ?? null,
    point: card?.dataset.point ?? null,
    diagram: window.__dlDiag?.current ?? null,
    scrollX: state.scrollX,
    scrollY: state.scrollY,
    zoom: state.zoom.value,
  };
});

export async function run(h) {
  // Desktop: default hand-drawn -> switch to normal -> check scene, camera, i18n, reload persistence, switch back.
  const page = await h.openPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  await page.locator('.dl-pr-card').waitFor({ state: 'visible' });
  await cameraSettled(page);

  assert.equal(await page.evaluate(() => localStorage.getItem('turing.font')), null, 'first visit does not force stored font');
  assert.deepEqual(await sceneFonts(page), [5], 'default canvas text uses hand-drawn font (Excalifont)');

  const before = await readingState(page);
  const canvasBefore = await page.locator('canvas.excalidraw__canvas.static').screenshot();

  await page.getByRole('button', { name: '设置', exact: true }).click();
  const menu = page.locator('#dl-settings-menu');
  await menu.waitFor({ state: 'visible' });
  const fontGroup = page.getByRole('radiogroup', { name: '字体', exact: true });
  await fontGroup.waitFor({ state: 'visible' });
  const handRadio = page.getByRole('radio', { name: '手写', exact: true });
  const normalRadio = page.getByRole('radio', { name: '普通', exact: true });
  assert.equal(await handRadio.getAttribute('aria-checked'), 'true');
  assert.equal(await normalRadio.getAttribute('aria-checked'), 'false');
  assert.equal(await menu.evaluate(el => [...el.querySelectorAll('button')].every(b => b.scrollWidth <= b.clientWidth)), true, 'zh settings menu buttons do not clip');

  await normalRadio.click();
  await page.waitForFunction(() => {
    const texts = window.__dlApi?.getSceneElements().filter(el => !el.isDeleted && el.type === 'text' && !el.customData?.dlCodeName) ?? [];
    return texts.length > 0 && texts.every(el => el.fontFamily === 6);
  }, null, { timeout: 10_000 });
  await uiSettled(page);

  assert.equal(await normalRadio.getAttribute('aria-checked'), 'true');
  assert.equal(await handRadio.getAttribute('aria-checked'), 'false');
  assert.equal(await page.evaluate(() => localStorage.getItem('turing.font')), 'normal', 'normal font choice is saved to localStorage');
  assert.deepEqual(await readingState(page), before, 'font switch preserves reading position and camera');

  // Verify English labels and zero clipping in the same open menu.
  await page.getByRole('radio', { name: 'English', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Font', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('radio', { name: 'Normal', exact: true }).getAttribute('aria-checked'), 'true');
  assert.equal(await page.getByRole('radio', { name: 'Hand-drawn', exact: true }).getAttribute('aria-checked'), 'false');
  assert.equal(await menu.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth
      && [...el.querySelectorAll('button')].every(b => b.scrollWidth <= b.clientWidth);
  }), true, 'en settings menu fits viewport without clipping');

  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  const canvasNormal = await page.locator('canvas.excalidraw__canvas.static').screenshot();
  assert.equal(canvasBefore.equals(canvasNormal), false, 'switching font changes rendered canvas pixels');

  // Reload persists normal font.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.dl-pr-card').waitFor({ state: 'visible' });
  await cameraSettled(page);
  assert.deepEqual(await sceneFonts(page), [6], 'normal font persists after reload');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  assert.equal(await page.getByRole('radio', { name: 'Normal', exact: true }).getAttribute('aria-checked'), 'true');

  // Switch back to hand-drawn via radiogroup ArrowLeft keyboard navigation without moving camera.
  const beforeHand = await readingState(page);
  const normalBtn = page.getByRole('radio', { name: 'Normal', exact: true });
  await normalBtn.focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => {
    const texts = window.__dlApi?.getSceneElements().filter(el => !el.isDeleted && el.type === 'text' && !el.customData?.dlCodeName) ?? [];
    return texts.length > 0 && texts.every(el => el.fontFamily === 5);
  }, null, { timeout: 10_000 });
  assert.equal(await page.getByRole('radio', { name: 'Hand-drawn', exact: true }).evaluate(el => el === document.activeElement), true, 'ArrowLeft moves focus to Hand-drawn radio');
  assert.equal(await page.evaluate(() => localStorage.getItem('turing.font')), 'hand');
  assert.deepEqual(await readingState(page), beforeHand, 'switching back to hand-drawn preserves camera');
  await h.closePage(page);

  // Overview embed diagram switch + font switch: switching font never swallows target diagram overview fit.
  const embedPage = await h.openPage({ viewport: { width: 1200, height: 800 }, locale: 'zh-CN', query: '?embed=1&chrome=1&step=0', keepAutoNarration: true });
  await cameraSettled(embedPage);
  const tabs = embedPage.locator('.dl-diagram-tab');
  if (await tabs.count() > 1) {
    await tabs.nth(1).click();
    await embedPage.getByRole('button', { name: '设置', exact: true }).click();
    await embedPage.getByRole('radio', { name: '普通', exact: true }).click();
    await embedPage.waitForFunction(() => {
      const texts = window.__dlApi?.getSceneElements().filter(el => !el.isDeleted && el.type === 'text' && !el.customData?.dlCodeName) ?? [];
      return texts.length > 0 && texts.every(el => el.fontFamily === 6);
    }, null, { timeout: 10_000 });
    await cameraSettled(embedPage);
    const fits = await embedPage.evaluate(() => {
      const st = window.__dlApi.getAppState(), els = window.__dlApi.getSceneElements().filter(el => !el.isDeleted);
      const z = Number(st.zoom.value);
      let minX = Infinity, maxX = -Infinity;
      for (const el of els) { minX = Math.min(minX, el.x); maxX = Math.max(maxX, el.x + Math.abs(el.width)); }
      const left = (minX + st.scrollX) * z, right = (maxX + st.scrollX) * z;
      return { left, right, width: st.width };
    });
    assert.ok(fits.left >= -2 && fits.right <= fits.width + 2, `target diagram fits viewport after font switch: ${JSON.stringify(fits)}`);
  }
  await h.closePage(embedPage);

  // Mobile compact drawer: touch targets >= 44px, toggles font and persists across reload.
  const mobile = await h.openPage({ viewport: { width: 390, height: 844 }, touch: true, locale: 'zh-CN' });
  await mobile.locator('.dl-toc-fab').waitFor({ state: 'visible' });
  await cameraSettled(mobile);
  assert.deepEqual(await sceneFonts(mobile), [5], 'mobile defaults to hand-drawn');

  await mobile.locator('.dl-toc-fab').tap();
  await mobile.locator('.dl-toc').waitFor({ state: 'visible' });
  await uiSettled(mobile, '.dl-toc');
  const mobileMetrics = await mobile.evaluate(() => {
    const toc = document.querySelector('.dl-toc');
    const btns = [...document.querySelectorAll('.dl-toc-font button')].map(el => {
      const r = el.getBoundingClientRect();
      return { text: el.textContent.trim(), w: r.width, h: r.height, clip: el.scrollWidth > el.clientWidth };
    });
    return { overflow: toc.scrollWidth > toc.clientWidth, btns };
  });
  assert.equal(mobileMetrics.overflow, false, 'mobile drawer has no horizontal overflow');
  assert.equal(mobileMetrics.btns.length, 2);
  for (const btn of mobileMetrics.btns) {
    assert.ok(btn.w >= 44 && btn.h >= 44 && !btn.clip, `mobile font radio meets touch target: ${JSON.stringify(btn)}`);
  }

  await mobile.locator('.dl-toc-font').getByRole('radio', { name: '普通', exact: true }).tap();
  await mobile.waitForFunction(() => {
    const texts = window.__dlApi?.getSceneElements().filter(el => !el.isDeleted && el.type === 'text' && !el.customData?.dlCodeName) ?? [];
    return texts.length > 0 && texts.every(el => el.fontFamily === 6);
  }, null, { timeout: 10_000 });
  assert.equal(await mobile.evaluate(() => localStorage.getItem('turing.font')), 'normal');

  await mobile.reload({ waitUntil: 'domcontentloaded' });
  await mobile.locator('.dl-toc-fab').waitFor({ state: 'visible' });
  await cameraSettled(mobile);
  assert.deepEqual(await sceneFonts(mobile), [6], 'mobile normal font persists after reload');
  await h.closePage(mobile);
}
