// 视觉回归（慢档）：固定课程 × 几个视口/主题截图，和基线逐像素比，差异像素占比超阈值就失败并输出差异图。
// 检查：DIST=dist node scripts/slow/visual.mjs（必须已有全部基线）
// 建立/更新基线：UPDATE=1 DIST=dist node scripts/slow/visual.mjs（只写基线，不代表检查通过）
//   BASE_DIR 基线目录（默认 ../review/visual/baseline，放仓库外：字体/GPU 不同机器渲染不同，基线只在本机有意义）
//   THRESH 差异像素占比阈值（默认 0.006 = 0.6%）；单像素任一通道差 > 32 才算差异（吸收抗锯齿抖动）
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { validateLesson } from '../../src/lib/lesson.mjs';
import { precomputeLayouts } from '../../server/layout-precompute.mjs';
import { startPreview } from '../lib/preview.mjs';
const DIST = process.env.DIST || 'dist', UPDATE = process.env.UPDATE === '1';
const BASE_DIR = process.env.BASE_DIR || '../review/visual/baseline', OUT = process.env.OUT || '../review/visual/latest';
const THRESH = +(process.env.THRESH || 0.006);
const fx = JSON.parse(readFileSync(process.env.FIXTURE || 'scripts/fixtures/e2e-lesson.json', 'utf8'));
if (!fx.layouts && fx.lesson) fx.layouts = await precomputeLayouts(validateLesson(fx.lesson));
const body = JSON.stringify(fx);
const CASES = [
  { id: 'desktop-light', vp: [1440, 900] },
  { id: 'desktop-dark', vp: [1440, 900], dark: true },
  { id: 'desktop-nav3', vp: [1440, 900], step: 3 },
  { id: 'ipad-light', vp: [1180, 820], touch: true },
  { id: 'phone-light', vp: [390, 844], touch: true },
  { id: 'phone-dark', vp: [390, 844], touch: true, dark: true },
];
if (!CASES.length) throw new Error('视觉回归没有截图用例，未执行比较');
if (!Number.isFinite(THRESH) || THRESH < 0 || THRESH >= 1) throw new Error('THRESH 必须是 [0, 1) 内的有限数值');
// 先核完整基线再启动浏览器；check 模式不创建/补齐基线。
if (UPDATE) mkdirSync(BASE_DIR, { recursive: true });
else {
  const missing = CASES.filter(c => !existsSync(`${BASE_DIR}/${c.id}.png`));
  if (missing.length) throw new Error(`缺少视觉基线：${missing.map(c => c.id).join('、')}；请显式运行 UPDATE=1 node scripts/slow/visual.mjs 建立基线，再运行检查`);
  for (const c of CASES) if (!readFileSync(`${BASE_DIR}/${c.id}.png`).length) throw new Error(`视觉基线为空：${c.id}`);
}
mkdirSync(OUT, { recursive: true });
const srv = await startPreview(DIST);
let b;
const results = [];
try {
  b = await chromium.launch();
  // 比较页：两张 PNG 画进 canvas，逐像素比，返回差异占比和红色标注的差异图。
  const cmp = await (await b.newContext({ locale: 'zh-CN' })).newPage();
  const diff = (a, c) => cmp.evaluate(async ([a, c]) => {
    const load = s => new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('无法解码视觉回归 PNG')); i.src = 'data:image/png;base64,' + s; });
    const [A, C] = await Promise.all([load(a), load(c)]);
    if (!A.width || !A.height || !C.width || !C.height) throw new Error('视觉回归 PNG 尺寸为空');
    if (A.width !== C.width || A.height !== C.height) return { ratio: 1, note: `尺寸 ${A.width}x${A.height} ≠ ${C.width}x${C.height}` };
    const px = img => { const cv = new OffscreenCanvas(img.width, img.height), g = cv.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height); };
    const da = px(A), dc = px(C), out = new ImageData(A.width, A.height); let n = 0;
    for (let i = 0; i < da.data.length; i += 4) {
      const d = Math.max(Math.abs(da.data[i] - dc.data[i]), Math.abs(da.data[i + 1] - dc.data[i + 1]), Math.abs(da.data[i + 2] - dc.data[i + 2]));
      if (d > 32) { n++; out.data.set([255, 0, 0, 255], i); } else { const g = (dc.data[i] + dc.data[i + 1] + dc.data[i + 2]) / 3; out.data.set([g, g, g, 60], i); }
    }
    const cv = new OffscreenCanvas(A.width, A.height); cv.getContext('2d').putImageData(out, 0, 0);
    const blob = await cv.convertToBlob(); const buf = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { ratio: n / (A.width * A.height), png: btoa(s) };
  }, [a, c]);
  for (const c of CASES) {
    const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: c.vp[0], height: c.vp[1] }, deviceScaleFactor: 1, isMobile: !!c.touch, hasTouch: !!c.touch,
      colorScheme: c.dark ? 'dark' : 'light', reducedMotion: 'reduce' });
    const p = await ctx.newPage();
    await p.route('**/api/**', route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/session/current') return route.fulfill({ body, contentType: 'application/json' });
      if (u.pathname === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: fx.sessionId, updatedAt: fx.updatedAt } });
      if (u.pathname === '/api/sessions') return route.fulfill({ json: [] });
      return route.fulfill({ json: { ok: true, mode: 'cloud' } });
    });
    await p.goto(srv.base);
    await p.waitForFunction(() => window.__dlApi && document.querySelectorAll('canvas').length && window.__dlApi.getSceneElements().length > 20, null, { timeout: 60000 });
    await p.waitForTimeout(2500);
    if (c.step != null) { await p.keyboard.press('Escape'); for (let i = 0; i < c.step; i++) { await p.keyboard.press('ArrowRight'); await p.waitForTimeout(250); } await p.waitForTimeout(2500); }
    const capture = await p.screenshot({ animations: 'disabled', caret: 'hide' });
    if (!capture?.length) throw new Error(`视觉截图为空：${c.id}`);
    const shot = capture.toString('base64');
    writeFileSync(`${OUT}/${c.id}.png`, Buffer.from(shot, 'base64'));
    const bp = `${BASE_DIR}/${c.id}.png`;
    if (UPDATE) { writeFileSync(bp, Buffer.from(shot, 'base64')); results.push({ id: c.id, status: 'baseline' }); }
    else {
      const d = await diff(readFileSync(bp).toString('base64'), shot);
      if (!Number.isFinite(d?.ratio) || d.ratio < 0 || d.ratio > 1) throw new Error(`视觉比较没有有效结果：${c.id}`);
      if (d.png) writeFileSync(`${OUT}/${c.id}.diff.png`, Buffer.from(d.png, 'base64'));
      results.push({ id: c.id, status: d.ratio <= THRESH ? 'pass' : 'fail', ratio: +(d.ratio * 100).toFixed(3), note: d.note });
    }
    await ctx.close();
  }
} finally { try { await b?.close(); } finally { srv.kill(); } }
const compared = results.filter(r => r.status === 'pass' || r.status === 'fail').length;
if (results.length !== CASES.length || (!UPDATE && compared !== CASES.length)) throw new Error('视觉回归未完成全部比较');
for (const r of results) console.log(`${r.status === 'fail' ? 'FAIL' : r.status === 'pass' ? 'PASS' : 'NEW '} ${r.id}${r.ratio != null ? ` 差异 ${r.ratio}%（阈值 ${(THRESH * 100).toFixed(2)}%）` : ' 写入基线'}${r.note ? ' ' + r.note : ''}`);
const bad = results.filter(r => r.status === 'fail');
if (UPDATE) console.log('BASELINE 已写入基线，未执行视觉比较；请去掉 UPDATE 再运行检查');
if (bad.length) console.log(`差异图：${OUT}/*.diff.png；确认是有意改动后 UPDATE=1 重写基线`);
process.exit(bad.length ? 1 : 0);
