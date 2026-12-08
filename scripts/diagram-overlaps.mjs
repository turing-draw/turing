// 图中重叠普查（只读）：桌面 1440x900 渲染每张图（源码名关/开），用 Excalidraw 实测元素框检测
//   文字压线 / 文字压文字 / 文字压方块 / 文字压组框，按图、步骤、子点列出元素 id，并截图。
// 用法：npm run build:cloud && OUT=/tmp/overlaps LABEL=before [FIXTURE=content/sessions/x.json] [SHOTS=0] node scripts/diagram-overlaps.mjs
// 会删掉会话里预算好的 layouts，让这份构建自己的 ELK 布局（前后对比口径一致）。
import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { startPreview } from './lib/preview.mjs';

const DIST = process.env.DIST || 'dist', OUT = process.env.OUT || '../review/overlaps', LABEL = process.env.LABEL || 'run';
const SHOTS = process.env.SHOTS !== '0', MAX_ZOOM_SHOTS = Number(process.env.MAX_ZOOM_SHOTS || 30);
const fixtureFile = process.env.FIXTURE || `content/sessions/${readdirSync('content/sessions').filter(f => f.endsWith('.json')).sort()[0]}`;
const raw = JSON.parse(readFileSync(fixtureFile, 'utf8')); delete raw.layouts; raw.ok = true;
const lesson = raw.lesson;
const geom = readFileSync(new URL('../src/lib/overlapGeom.mjs', import.meta.url), 'utf8').replace(/^export /gm, '')
  + '\nwindow.__dlOverlap = { detectOverlaps, textRect };';
const dir = `${OUT}/${LABEL}`; mkdirSync(dir, { recursive: true });
const preview = await startPreview(DIST);
const browser = await chromium.launch();
const report = { label: LABEL, fixture: fixtureFile, viewport: '1440x900', modes: {} };

async function open(codeNames) {
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light',
    storageState: { cookies: [], origins: [{ origin: new URL(preview.base).origin, localStorage: [
      { name: 'draw-learn-show-code-names', value: codeNames ? '1' : '0' }, { name: 'draw-learn-theme', value: 'light' }, { name: 'draw-learn-dim-others', value: '0' }] }] } });
  const page = await ctx.newPage();
  await page.route('**/api/**', route => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/api/session/current') return route.fulfill({ json: raw });
    if (p === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: raw.sessionId, updatedAt: raw.updatedAt } });
    if (p === '/api/sessions') return route.fulfill({ json: [] });
    return route.fulfill({ json: { ok: true, mode: 'cloud' } });
  });
  await page.goto(preview.base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && window.__dlDiag?.list?.length > 0, null, { timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  await page.addScriptTag({ content: geom });
  return { page, ctx };
}
async function settle(page, diagramId) {
  await page.waitForFunction(id => window.__dlDiag?.current === id, diagramId, { timeout: 60000 });
  let last = '';
  for (let i = 0; i < 40; i++) {
    const sig = await page.evaluate(() => { const els = window.__dlApi.getSceneElements(); return `${els.length}:${els.reduce((s, e) => s + e.x + e.width, 0).toFixed(1)}`; });
    if (sig === last) break; last = sig; await page.waitForTimeout(400);
  }
}
const pointsFor = ids => {
  const out = [];
  for (const s of lesson.steps) for (const p of s.points || []) if ((p.focus || []).some(f => ids.includes(f))) out.push(`${s.id}.${p.id}`);
  return out;
};

try {
  for (const codeNames of [false, true]) {
    const mode = codeNames ? 'codeNames' : 'plain';
    const { page, ctx } = await open(codeNames);
    report.modes[mode] = {};
    for (const d of lesson.diagrams) {
      const tab = page.locator(`.dl-diagram-tab[data-diagram="${d.id}"]`);
      if (await tab.count()) await tab.click(); else await page.locator('.dl-diagram-select').selectOption(d.id);
      await settle(page, d.id);
      const nodeIds = lesson.nodes.filter(n => (n.diagram || lesson.diagrams[0].id) === d.id).map(n => n.id);
      const markerEdges = lesson.edges.filter(e => (e.diagram || lesson.diagrams[0].id) === d.id && e.seq && typeof e.seq === 'object').map(e => e.id);
      const res = await page.evaluate(([nodeIds, markerEdges]) => {
        const els = window.__dlApi.getSceneElements().filter(e => !e.isDeleted);
        // 用字体就绪后的真实字宽，不信元素框：元素宽度若在字体加载前量的，会比画出来的窄。
        const c = document.createElement('canvas').getContext('2d');
        const fam = { 5: 'Excalifont, Xiaolai, Segoe UI Emoji', 2: 'Helvetica, sans-serif', 3: 'Cascadia, Segoe UI Emoji', 1: 'Virgil, Segoe UI Emoji', 6: 'Nunito, Segoe UI Emoji', 8: '"Comic Shanns", Segoe UI Emoji', 7: '"Lilita One", Segoe UI Emoji' };
        const real = e => {
          if (e.type !== 'text' || !e.text) return e;
          c.font = `${e.fontSize}px ${fam[e.fontFamily] || 'sans-serif'}`;
          const w = Math.max(...e.text.split('\n').map(l => c.measureText(l).width));
          const x = e.textAlign === 'center' ? e.x + (e.width - w) / 2 : e.textAlign === 'right' ? e.x + e.width - w : e.x;
          return { ...e, x, width: w };
        };
        const o = window.__dlOverlap.detectOverlaps(els.map(e => ({ ...real(e), opacity: 100 })), { nodeIds: new Set(nodeIds), markerEdges: new Set(markerEdges) });
        window.__dlStaleWidth = els.filter(e => e.type === 'text' && e.text).map(e => (real(e).width - e.width) / Math.max(1, e.width));
        const info = Object.fromEntries(els.map(e => [e.id, { type: e.type, text: e.text, owner: e.containerId || e.customData?.dlOwner || null,
          step: e.customData?.step ?? null, x: Math.round(e.x), y: Math.round(e.y), w: Math.round(e.width), h: Math.round(e.height), fontSize: e.fontSize,
          chip: !!e.customData?.dlModuleChip, code: !!e.customData?.dlCodeName, decor: !!e.customData?.dlDecor }]));
        const stale = window.__dlStaleWidth; return { o, info, staleMax: Math.max(0, ...stale), staleN: stale.filter(v => v > 0.02).length };
      }, [nodeIds, markerEdges]);
      const used = new Set();
      const ref = id => { used.add(id); const e = res.info[id]; return e?.owner ? [id, e.owner] : [id]; };
      const rows = [];
      for (const x of res.o.textLine) rows.push({ kind: x.masked ? 'text-line-masked' : x.own ? 'text-ownline' : 'text-line', ids: [x.text, x.line], amount: x.len });
      for (const x of res.o.textText) rows.push({ kind: 'text-text', ids: [x.a, x.b], amount: x.area });
      for (const x of res.o.textNode) rows.push({ kind: 'text-node', ids: [x.text, x.node], amount: x.area });
      for (const x of res.o.textMarker) rows.push({ kind: 'text-marker', ids: [x.text, x.marker], amount: x.area });
      for (const x of res.o.textFrame) rows.push({ kind: 'text-frame', ids: [x.text, x.frame], amount: x.len });
      for (const r of rows) {
        const owners = [...new Set(r.ids.flatMap(ref))];
        r.owners = owners; r.texts = r.ids.map(id => res.info[id]?.text ? res.info[id].text.replace(/\n/g, '⏎').slice(0, 40) : null);
        r.steps = [...new Set(r.ids.map(id => res.info[id]?.step).filter(v => v != null))];
        r.points = pointsFor(owners);
      }
      const count = k => rows.filter(r => r.kind === k).length;
      const counts = { 'text-line': count('text-line'), 'text-line-masked': count('text-line-masked'), 'text-ownline': count('text-ownline'), 'text-text': count('text-text'), 'text-node': count('text-node'), 'text-frame': count('text-frame'), 'text-marker': count('text-marker') };
      const els = Object.fromEntries([...used].map(id => [id, res.info[id]]));
      report.modes[mode][d.id] = { counts, rows, elements: els, staleWidth: { max: +res.staleMax.toFixed(3), over2pct: res.staleN } };
      if (SHOTS) {
        const hide = await page.addStyleTag({ content: '.dl-pr-card,.dl-pr-bar{visibility:hidden!important}' });
        await page.evaluate(() => window.__dlApi.scrollToContent(window.__dlApi.getSceneElements().filter(e => !e.isDeleted), { fitToViewport: true, animate: false }));
        await page.waitForTimeout(800);
        await page.screenshot({ path: `${dir}/${mode}-${d.id}-full.png` });
        const real = rows.filter(r => r.kind !== 'text-line-masked').slice(0, MAX_ZOOM_SHOTS);
        for (const [i, r] of real.entries()) {
          await page.evaluate(ids => {
            // 以文字为中心取景（长箭头会把框撑到整张图），选中两者便于看出是哪一对。
            const api = window.__dlApi, all = api.getSceneElements(); const pick = all.filter(e => ids.includes(e.id) && !e.isDeleted);
            const t = pick.find(e => e.type === 'text') || pick[0];
            const cx = t.x + t.width / 2, cy = t.y + t.height / 2, R = Math.max(200, t.width / 2 + 80);
            const near = all.filter(e => !e.isDeleted && e.type !== 'arrow' && e.width < 2 * R && e.height < 2 * R && e.x > cx - R && e.x + e.width < cx + R && e.y > cy - R && e.y + e.height < cy + R);
            api.scrollToContent(near.length ? near : [t], { fitToViewport: true, animate: false, viewportZoomFactor: 0.8 });
            api.updateScene({ appState: { selectedElementIds: Object.fromEntries(pick.map(e => [e.id, true])) } });
          }, r.ids);
          await page.waitForTimeout(300);
          r.shot = `${dir}/${mode}-${d.id}-${String(i + 1).padStart(2, '0')}-${r.kind}.png`;
          await page.screenshot({ path: r.shot });
        }
        await page.evaluate(() => window.__dlApi.updateScene({ appState: { selectedElementIds: {} } }));
        await hide.evaluate(node => node.remove());
      }
      console.log(`${LABEL} ${mode} ${d.id}`, JSON.stringify(counts), `字宽偏差>2%：${res.staleN} 个，最大 ${(res.staleMax * 100).toFixed(0)}%`);
    }
    // 每一步一张截图（只在默认模式）：↓ 逐章，镜头跟随讲解。
    if (SHOTS && !codeNames) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0 && window.__dlDiag?.list?.length > 0, null, { timeout: 60000 });
      await page.waitForTimeout(2500);
      for (const s of lesson.steps) {
        await page.screenshot({ path: `${dir}/step-${String(s.id).padStart(2, '0')}.png` });
        await page.locator('canvas').last().click({ position: { x: 5, y: 890 } }).catch(() => {});
        await page.evaluate(() => document.activeElement?.blur());
        await page.keyboard.press('ArrowDown'); await page.waitForTimeout(1800);
      }
    }
    await ctx.close();
  }
} finally { await browser.close(); preview.stop(); }
const total = {};
for (const [m, ds] of Object.entries(report.modes)) for (const [d, r] of Object.entries(ds)) for (const [k, v] of Object.entries(r.counts)) total[`${m}/${k}`] = (total[`${m}/${k}`] || 0) + v;
report.total = total;
writeFileSync(`${dir}/overlaps.json`, JSON.stringify(report, null, 1));
console.log('TOTAL', JSON.stringify(total));
