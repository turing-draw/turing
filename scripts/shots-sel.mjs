// 选中样式 A（常亮描边）/B（?sel=fill）并排对照：iPad 1180×820 DPR2，暗/亮，链路图第 14 步（跨进程红虚线旁的 ROUTER/DEALER）。
// DIST=本地产物 FIXTURE=会话 JSON → ../review/dash/sel-*.png，并检查选中样式无闪烁。
import assert from 'node:assert/strict'; import { chromium } from 'playwright'; import { spawn } from 'node:child_process'; import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { freePort, spawnPreview } from './lib/preview.mjs';
const OUT = process.env.OUT || '../review/dash'; mkdirSync(OUT, { recursive: true });
const PORT = await freePort(), DIST = process.env.DIST || 'dist', STEP = process.env.STEP, STEP_ID = process.env.STEP_ID || '14', NODE = process.env.NODE || 'router';
const srv = spawnPreview(DIST, PORT);
let b;
try {
  await new Promise(r => setTimeout(r, 2500)); const U = `http://127.0.0.1:${PORT}/`;
  if ((await (await fetch(U)).text()) !== readFileSync(`${DIST}/index.html`, 'utf8')) throw new Error('端口上不是目标产物');
  const fx = readFileSync(process.env.FIXTURE || '/tmp/turing-shot-session.json', 'utf8');
  b = await chromium.launch(); const res = {};
  for (const theme of ['dark', 'light']) for (const sel of ['stroke', 'fill']) for (const reduced of sel === 'stroke' && theme === 'dark' ? [false, true] : [false]) {
    const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const p = await ctx.newPage(); await p.addInitScript(t => localStorage.setItem('draw-learn-theme', t), theme);
    await p.route('**/api/**', q => { const u = new URL(q.request().url()); q.fulfill({ contentType: 'application/json', body: u.pathname === '/api/sessions' ? '[]' : u.pathname === '/api/rev' ? JSON.stringify({ ok: true, ...(({ sessionId, updatedAt }) => ({ sessionId, updatedAt }))(JSON.parse(fx)) }) : fx }); });
    await p.goto(U + (sel === 'fill' ? '?sel=fill' : ''), { waitUntil: 'networkidle' });
    await p.waitForFunction(() => window.__dlApi && document.querySelector('.dl-diagram-tab'), null, { timeout: 60000 });
    await p.locator('.dl-diagram-tab[data-diagram="flow"]').tap();
    await p.waitForTimeout(1500);
    assert.equal(await p.evaluate(() => window.__dlDiag.current), 'flow', '选中样式验收先手选链路图');
    // 从点按前采样到点按后，选中样式最多只从初态切换一次。
    await p.evaluate(id => { const api = window.__dlApi, seq = []; window.__selSeq = seq; window.__selSampling = true; const t0 = performance.now();
      const tick = () => { const e = api.getSceneElements().find(x => x.id === id); if (e) { const last = seq[seq.length - 1]; const v = `${e.strokeWidth}|${e.strokeColor}|${e.backgroundColor}`; if (!last || last.v !== v) seq.push({ t: Math.round(performance.now() - t0), v }); } if (window.__selSampling) requestAnimationFrame(tick); };
      tick(); }, NODE);
    await (STEP ? p.getByText(STEP, { exact: false }).first() : p.locator(`.dl-toc-row[data-step="${STEP_ID}"]:not(.dl-toc-sub)`)).tap();
    await p.waitForTimeout(4200);
    const seq = await p.evaluate(() => { window.__selSampling = false; return window.__selSeq; });
    const scenario = `${theme}-${sel}${reduced ? '-reduced' : ''}`;
    assert.ok(seq.length > 0, `${scenario}: 没有采样到目标 ${NODE}`);
    assert.ok(seq.length <= 2, `${scenario}: 选中样式发生多次变化，可能存在闪烁`);
    if (sel === 'stroke') assert.equal(seq.at(-1).v.split('|')[0], '4', `${scenario}: 目标应常亮为 4px 描边`);
    const { extra, anchorTexts } = await p.evaluate(() => {
      const scene = window.__dlApi.getSceneElements().filter(e => !e.isDeleted);
      // dlHighlight 也用于原有绑定文字的卡片避让标记，不是额外的高亮图形。
      const anchor = e => e.type === 'text' && !!e.containerId && !!e.customData?.dlHighlight;
      return { anchorTexts: scene.filter(anchor).length, extra: scene.filter(e => e.customData?.dlHalo || e.id.startsWith('__hl') || (e.customData?.dlHighlight && !anchor(e))).length };
    });
    assert.equal(extra, 0, `${scenario}: 不应增加高亮图形或光晕`);
    const st = await p.evaluate(() => { const s = window.__dlApi.getAppState(); return Object.values(s.selectedElementIds || {}).filter(Boolean).length; });
    assert.equal(st, 0, `${scenario}: 选中时不应出现 Excalidraw 选择框`);
    res[scenario] = { seq, extraDecor: extra, anchorTexts, excalidrawSelected: st };
    await p.evaluate(id => { const api = window.__dlApi; const g = api.getSceneElements().find(e => e.id === id); if (!g) return; const s = api.getAppState(), z = 0.85;
      api.updateScene({ appState: { zoom: { value: z }, scrollX: 260 / z - (g.x + g.width / 2), scrollY: s.height / 2 / z - (g.y + g.height / 2) } }); }, NODE);
    await p.waitForTimeout(600);
    if (!reduced) await p.screenshot({ path: `${OUT}/sel-${sel}-${theme}.png`, clip: { x: 0, y: 60, width: 520, height: 740 } });
    // 只读模式下点节点，检查 Excalidraw 自带选择框
    const box = await p.evaluate(id => { const api = window.__dlApi, s = api.getAppState(), e = api.getSceneElements().find(x => x.id === id); const z = s.zoom.value; return { x: (e.x + e.width / 2 + s.scrollX) * z + s.offsetLeft, y: (e.y + e.height / 2 + s.scrollY) * z + s.offsetTop }; }, NODE);
    await p.touchscreen.tap(box.x, box.y); await p.waitForTimeout(80);
    const selAfterTap = await p.evaluate(() => Object.values(window.__dlApi.getAppState().selectedElementIds || {}).filter(Boolean).length);
    await p.mouse.click(box.x, box.y); await p.waitForTimeout(80);
    const selAfterClick = await p.evaluate(() => Object.values(window.__dlApi.getAppState().selectedElementIds || {}).filter(Boolean).length);
    assert.equal(selAfterTap, 0, `${scenario}: 触屏点按后不应出现 Excalidraw 选择框`);
    assert.equal(selAfterClick, 0, `${scenario}: 鼠标点按后不应出现 Excalidraw 选择框`);
    res[scenario].selAfterTap = selAfterTap; res[scenario].selAfterClick = selAfterClick;
    await ctx.close();
  }
  writeFileSync(`${OUT}/sel.json`, JSON.stringify(res, null, 1)); console.log(JSON.stringify(res, null, 1));
} finally {
  try { if (b) await b.close(); } finally { srv.kill(); }
}
