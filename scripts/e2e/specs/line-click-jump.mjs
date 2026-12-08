import { cameraSettled, pointerClick, waitNarration, uiSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { sessionResponseWithLayouts } from '../../../server/session-response.mjs';

// 点线不乱跳（11-11）：当前步含这条边就留在当前步；流动线的笔画和标签都 hop 到框；
// 框的站不含当前步时只选中框、显示胶囊、不换步；相邻两条流动线取最近的一条。
export const name = 'line-click-jump';
export const tier = 'fast';
export const timeoutMs = 180000;

async function fixture() {
  const steps = [
    { id: 1, title: '入口', narration: 'Serving 在入口出现。', focus: ['http', 'serving', 'http_srv', 'na_to', 'nb_to', 'only1', 'only_s1'],
      points: [{ id: 'p1', title: '入口交接', focus: ['http', 'serving', 'http_srv', 'na_to', 'nb_to', 'only1'], text: '入口把请求交给 Serving。' }] },
    { id: 2, title: '串联', narration: 'Serving 串起下游。', focus: ['serving', 'http'],
      points: [{ id: 'p2', title: 'Serving 串联', focus: ['serving', 'http'], text: 'Serving 在这一步把模块串起来。' }] },
    { id: 3, title: '去程交接', narration: '去程沿着这条边走。', focus: ['http', 'http_srv', 'near_a', 'near_b'],
      points: [{ id: 'p3', title: '沿去程边交接', focus: ['http', 'http_srv', 'near_a', 'near_b'], text: '这一步讲去程边，不把 Serving 当作站点。' }] },
    { id: 4, title: '中间步', narration: '与这些框无关。', focus: [] },
    { id: 5, title: '再遇 Serving', narration: 'Serving 再次出现。', focus: ['serving', 'na_to', 'nb_to'],
      points: [{ id: 'p5', title: '再次遇到', focus: ['serving', 'na_to', 'nb_to'], text: 'Serving 和近线端点在这一步再出现。' }] },
    { id: 12, title: '收尾', narration: 'Serving 收尾。', focus: ['serving'],
      points: [{ id: 'p12', title: '收尾', focus: ['serving'], text: 'Serving 在收尾再出现一次。' }] },
  ];
  return sessionResponseWithLayouts({ sessionId: 'test-line-click-jump', test: true, updatedAt: '2099-01-01T00:00:00Z', lesson: {
    title: '点线不乱跳', direction: 'LR',
    diagrams: [{ id: 'main', title: '模块', short: '模块', kind: 'module' }],
    nodes: [
      { id: 'http', label: 'HTTP 端点', diagram: 'main', step: 1 },
      { id: 'serving', label: 'Serving', diagram: 'main', step: 1 },
      { id: 'na_from', label: '近线甲源', diagram: 'main', step: 3 },
      { id: 'na_to', label: '近线甲', diagram: 'main', step: 1 },
      { id: 'nb_from', label: '近线乙源', diagram: 'main', step: 3 },
      { id: 'nb_to', label: '近线乙', diagram: 'main', step: 1 },
      { id: 'only1', label: '只在第一步', diagram: 'main', step: 1 },
    ],
    edges: [
      { id: 'http_srv', from: 'http', to: 'serving', label: '去程：ChatCompletionRequest → Serving', diagram: 'main', step: 3 },
      { id: 'near_a', from: 'na_from', to: 'na_to', label: '甲', diagram: 'main', step: 3 },
      { id: 'near_b', from: 'nb_from', to: 'nb_to', label: '乙', diagram: 'main', step: 3 },
      { id: 'only_s1', from: 'http', to: 'only1', label: '只在第一步的线', diagram: 'main', step: 1 },
    ],
    steps,
  } });
}

const state = page => page.evaluate(() => {
  const card = document.querySelector('.dl-pr-card');
  return {
    step: card?.dataset.step ?? null, point: card?.dataset.point ?? null,
    count: document.querySelector('.dl-pr-count')?.textContent ?? '',
    title: document.querySelector('.dl-pr-title')?.textContent ?? '',
    chip: document.querySelector('.dl-pr-filter')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    flow: (document.querySelector('.canvas-wrap')?.getAttribute('data-edge-flow') ?? '').split(' ').filter(Boolean).sort(),
  };
});
const until = (page, check, message) => page.waitForFunction(check, null, { timeout: 8000 }).catch(error => { throw new Error(message, { cause: error }); });
const atStep = (page, step) => until(page, `document.querySelector('.dl-pr-card')?.dataset.step === '${step}'`, `应留在第 ${step} 步`);

const strokePoint = (page, edgeId) => page.evaluate(id => {
  const path = document.querySelector(`.dl-edge-flow-hit[data-edge="${id}"]`);
  if (!path) return null;
  const len = path.getTotalLength(), m = path.getScreenCTM();
  if (!m || !len) return null;
  for (let i = 0; i <= 24; i++) {
    const f = 0.5 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.03;
    const q = path.getPointAtLength(len * Math.min(0.95, Math.max(0.05, f)));
    const x = m.a * q.x + m.c * q.y + m.e, y = m.b * q.x + m.d * q.y + m.f;
    if (document.elementFromPoint(x, y)?.tagName === 'CANVAS' && path.isPointInStroke(q)) return { x, y };
  }
  return null;
}, edgeId);

const uncover = async (page, find) => {
  let pt = await find();
  for (let tries = 0; !pt && tries < 5; tries++) {
    await page.evaluate(dy => { const st = window.__dlApi.getAppState(); window.__dlApi.updateScene({ appState: { scrollY: st.scrollY + dy / st.zoom.value } }); }, 160);
    await uiSettled(page);
    pt = await find();
  }
  return pt;
};

export async function run(h) {
  const data = await fixture();
  const shotDir = process.env.LINE_CLICK_SHOTS || process.env.E2E_OUT || resolve(tmpdir(), 'turing-line-click-jump');
  mkdirSync(shotDir, { recursive: true });
  for (const [viewport, touch] of [[{ width: 1440, height: 900 }, false], [{ width: 1180, height: 820 }, true]]) {
    const label = touch ? 'iPad' : '桌面';
    const page = await h.openPage({ viewport, touch, fixture: data });
    await page.locator('.dl-pr-card').waitFor({ state: 'visible' });
    await waitNarration(page); await cameraSettled(page);
    await page.locator('.dl-pr-dot[data-step="3"]').click();
    await atStep(page, 3);
    await waitNarration(page); await cameraSettled(page);
    await until(page, `document.querySelector('.canvas-wrap')?.getAttribute('data-edge-flow')?.includes('http_srv')`, `${label}第 3 步应流动 http_srv`);

    const clickStroke = async () => {
      const pt = await uncover(page, () => strokePoint(page, 'http_srv'));
      assert.ok(pt, `${label}找得到 http_srv 笔画`);
      await pointerClick(page, pt, touch);
    };
    await clickStroke();
    await until(page, `document.querySelector('.dl-pr-filter')?.textContent?.replace(/\\s+/g, ' ').trim() === 'Serving · 4 步' && document.querySelector('.dl-pr-card')?.dataset.step === '3'`,
      `${label}点 http_srv 笔画应留在第 3 步并选中 Serving（实际 ${JSON.stringify(await state(page))}）`);
    let s = await state(page);
    assert.equal(s.step, '3', `${label}点笔画不换步`);
    assert.equal(s.chip, 'Serving · 4 步', `${label}点笔画显示 Serving 胶囊`);
    await page.screenshot({ path: `${shotDir}/after-${touch ? 'ipad' : 'desktop'}-step3-stroke-http_srv.png` });

    // 再点同一条线：切到发出端 HTTP 端点，仍留在第 3 步。
    await clickStroke();
    await until(page, `document.querySelector('.dl-pr-filter')?.textContent?.replace(/\\s+/g, ' ').trim() === 'HTTP 端点 · 3 步' && document.querySelector('.dl-pr-card')?.dataset.step === '3'`,
      `${label}再点同一条线应切到 HTTP 端点且留在第 3 步（实际 ${JSON.stringify(await state(page))}）`);
    await clickStroke();
    await until(page, `document.querySelector('.dl-pr-filter')?.textContent?.replace(/\\s+/g, ' ').trim() === 'Serving · 4 步'`, `${label}第三次点回 Serving`);
    assert.equal((await state(page)).step, '3');

    // 站外选中时左右键走到两侧最近站：Serving 站是 1/2/5/12，右键从第 3 步到第 5 步。
    await page.keyboard.press('ArrowRight');
    await until(page, `document.querySelector('.dl-pr-card')?.dataset.step === '5'`,
      `${label}站外右键应走到 Serving 的下一站第 5 步（实际 ${JSON.stringify(await state(page))}）`);
    s = await state(page);
    assert.equal(s.step, '5', `${label}站外右键到第 5 步`);
    assert.match(s.count ?? '', /3\/4/, `${label}第 5 步应是 Serving 第 3/4 站：${s.count}`);

    // 把标签挪远再点：也应 hop 到 Serving，留在第 3 步。
    await page.locator('.dl-pr-filter-x').click().catch(() => {});
    await page.locator('.dl-pr-dot[data-step="3"]').click();
    await atStep(page, 3);
    await waitNarration(page); await cameraSettled(page);
    const labelPt = await page.evaluate(() => {
      const api = window.__dlApi;
      const els = api.getSceneElements();
      const text = els.find(e => e.type === 'text' && (e.containerId === 'http_srv' || /ChatCompletionRequest/.test(e.text || '')));
      if (!text) return null;
      const moved = els.map(e => e.id === text.id ? { ...e, x: e.x + 180, y: e.y + 90 } : e);
      api.updateScene({ elements: moved });
      const s = api.getAppState(), z = Number(s.zoom.value);
      const t = moved.find(e => e.id === text.id);
      const x = (t.x + t.width / 2 + s.scrollX) * z + s.offsetLeft;
      const y = (t.y + t.height / 2 + s.scrollY) * z + s.offsetTop;
      return { x, y, id: text.id };
    });
    assert.ok(labelPt, `${label}找得到 http_srv 标签`);
    // 等流动层按新标签位置重画，并确认点击点不在笔画上。
    await uiSettled(page);
    const hit = await page.evaluate(({ x, y }) => {
      const path = document.querySelector('.dl-edge-flow-hit[data-edge="http_srv"]');
      const m = path?.getScreenCTM();
      const onStroke = !!(path && m && path.isPointInStroke(new DOMPoint(x, y).matrixTransform(m.inverse())));
      const pick = window.__dlPick.sceneHit(x, y);
      const top = document.elementFromPoint(x, y);
      return { onStroke, pick, canvas: top?.tagName === 'CANVAS' };
    }, labelPt);
    assert.equal(hit.pick, 'http_srv', `${label}挪远后的标签仍命中 http_srv：${JSON.stringify(hit)}`);
    assert.equal(hit.onStroke, false, `${label}标签点击点不应落在笔画上`);
    if (!hit.canvas) {
      await page.evaluate(dy => { const st = window.__dlApi.getAppState(); window.__dlApi.updateScene({ appState: { scrollY: st.scrollY + dy / st.zoom.value } }); }, 200);
      await uiSettled(page);
    }
    const labelClick = await page.evaluate(({ id }) => {
      const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
      const t = api.getSceneElements().find(e => e.id === id);
      if (!t) return null;
      const x = (t.x + t.width / 2 + s.scrollX) * z + s.offsetLeft;
      const y = (t.y + t.height / 2 + s.scrollY) * z + s.offsetTop;
      const card = document.querySelector('.dl-pr-card')?.getBoundingClientRect();
      if (card && x >= card.x && x <= card.x + card.width && y >= card.y && y <= card.y + card.height) return null;
      return { x, y };
    }, { id: labelPt.id });
    assert.ok(labelClick, `${label}标签未被卡片挡住`);
    await pointerClick(page, labelClick, touch);
    await until(page, `document.querySelector('.dl-pr-filter')?.textContent?.replace(/\\s+/g, ' ').trim() === 'Serving · 4 步' && document.querySelector('.dl-pr-card')?.dataset.step === '3'`,
      `${label}点 http_srv 标签应留在第 3 步并选中 Serving（实际 ${JSON.stringify(await state(page))}）`);
    await page.screenshot({ path: `${shotDir}/after-${touch ? 'ipad' : 'desktop'}-step3-label-http_srv.png` });

    // 只在第 1 步出现的线：当前步不含它，仍定位到第 1 步。
    await page.keyboard.press('Escape').catch(() => {});
    await page.locator('.dl-pr-dot[data-step="3"]').click();
    await atStep(page, 3);
    await cameraSettled(page);
    const only = await page.evaluate(() => {
      const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
      const el = api.getSceneElements().find(e => e.id === 'only_s1');
      if (!el?.points || el.points.length < 2) return null;
      const mid = { x: el.x + (el.points[0][0] + el.points.at(-1)[0]) / 2, y: el.y + (el.points[0][1] + el.points.at(-1)[1]) / 2 };
      const x = (mid.x + s.scrollX) * z + s.offsetLeft, y = (mid.y + s.scrollY) * z + s.offsetTop;
      const card = document.querySelector('.dl-pr-card')?.getBoundingClientRect();
      if (card && x >= card.x && x <= card.x + card.width && y >= card.y && y <= card.y + card.height) return null;
      return { x, y, pick: window.__dlPick.sceneHit(x, y) };
    });
    if (only?.pick === 'only_s1') {
      await pointerClick(page, only, touch);
      await until(page, `document.querySelector('.dl-pr-card')?.dataset.step === '1'`, `${label}只在第 1 步的线应定位到第 1 步（实际 ${JSON.stringify(await state(page))}）`);
    }

    // 相邻两条流动线：把它们摆成间距 8 的平行竖线，点更靠近 near_b 的位置，应 hop 到近线乙。
    await page.locator('.dl-pr-dot[data-step="3"]').click();
    await atStep(page, 3);
    await waitNarration(page); await cameraSettled(page);
    const nearPt = await page.evaluate(() => {
      const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
      const els = api.getSceneElements();
      const place = (id, x, y) => {
        const el = els.find(e => e.id === id);
        if (!el) return els;
        return els.map(e => e.id === id ? { ...e, x, y, width: 0, height: 80, points: [[0, 0], [0, 80]] } : e);
      };
      let next = place('near_a', 80, 80);
      // temporarily assign
      const a = els.find(e => e.id === 'near_a'), b = els.find(e => e.id === 'near_b');
      if (!a || !b) return null;
      const ax = a.x, ay = a.y;
      next = els.map(e => {
        if (e.id === 'near_a') return { ...e, x: ax, y: ay, width: 0, height: 100, points: [[0, 0], [0, 100]] };
        if (e.id === 'near_b') return { ...e, x: ax + 4, y: ay, width: 0, height: 100, points: [[0, 0], [0, 100]] };
        return e;
      });
      api.updateScene({ elements: next });
      const clickScene = { x: ax + 3, y: ay + 50 }; // 距 a=3、距 b=1，两条都在命中区内
      const x = (clickScene.x + s.scrollX) * z + s.offsetLeft;
      const y = (clickScene.y + s.scrollY) * z + s.offsetTop;
      const card = document.querySelector('.dl-pr-card')?.getBoundingClientRect();
      if (card && x >= card.x && x <= card.x + card.width && y >= card.y && y <= card.y + card.height) {
        return { needNudge: true, x, y };
      }
      return { x, y, needNudge: false };
    });
    assert.ok(nearPt, `${label}摆得下两条相邻线`);
    await uiSettled(page);
    if (nearPt.needNudge) {
      await page.evaluate(dy => { const st = window.__dlApi.getAppState(); window.__dlApi.updateScene({ appState: { scrollX: st.scrollX + 200 / st.zoom.value } }); }, 0);
      await uiSettled(page);
    }
    const nearClick = await page.evaluate(() => {
      const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
      const a = api.getSceneElements().find(e => e.id === 'near_a');
      const b = api.getSceneElements().find(e => e.id === 'near_b');
      if (!a || !b) return null;
      const sx = a.x + 3, sy = a.y + 50;
      const x = (sx + s.scrollX) * z + s.offsetLeft, y = (sy + s.scrollY) * z + s.offsetTop;
      return { x, y, da: Math.abs(6), db: Math.abs((a.x + 8) - sx) };
    });
    assert.ok(nearClick && nearClick.db < nearClick.da, `${label}点击点应更靠近 near_b`);
    const card = await page.locator('.dl-pr-card').boundingBox();
    if (card && nearClick.x >= card.x && nearClick.x <= card.x + card.width && nearClick.y >= card.y && nearClick.y <= card.y + card.height) {
      await page.evaluate(() => { const st = window.__dlApi.getAppState(); window.__dlApi.updateScene({ appState: { scrollY: st.scrollY + 250 / st.zoom.value } }); });
      await uiSettled(page);
    }
    const nearClick2 = await page.evaluate(() => {
      const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
      const a = api.getSceneElements().find(e => e.id === 'near_a');
      const sx = a.x + 3, sy = a.y + 50;
      return { x: (sx + s.scrollX) * z + s.offsetLeft, y: (sy + s.scrollY) * z + s.offsetTop };
    });
    await pointerClick(page, nearClick2, touch);
    await until(page, `document.querySelector('.dl-pr-filter')?.textContent?.replace(/\\s+/g, ' ').trim() === '近线乙 · 2 步' && document.querySelector('.dl-pr-card')?.dataset.step === '3'`,
      `${label}相邻线应 hop 到较近的近线乙（实际 ${JSON.stringify(await state(page))}）`);
    await page.close();
  }
}
