// 线上冒烟（只读）：API 契约 + 首页能打开、图出来、无报错。
// 用法：URL=https://turing-ch1-preview.example/ OUT=../review/smoke node scripts/slow/smoke-live.mjs
// 必须显式指定 URL；默认不再指向生产。
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
if (!process.env.URL) throw new Error('必须设置 URL（待验入口，勿默认生产）');
if (!process.env.OUT) throw new Error('必须设置 OUT（冒烟证据目录）');
const PRODUCTION_ORIGIN = 'https://turing.your-subdomain.workers.dev';
const parsedTarget = new URL(process.env.URL);
if (!['http:', 'https:'].includes(parsedTarget.protocol)) throw new Error('URL 必须是 http 或 https');
if (parsedTarget.origin.toLowerCase() === PRODUCTION_ORIGIN && process.env.ALLOW_PRODUCTION_SMOKE !== '1') {
  throw new Error('默认禁止对生产站冒烟；确需时设 ALLOW_PRODUCTION_SMOKE=1');
}
const U = process.env.URL.replace(/\/?$/, '/');
const OUT = process.env.OUT; mkdirSync(OUT, { recursive: true });
const fails = [];
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fails.push(msg); };
const get = async (p, init) => { try { return await fetch(U + p, init); } catch (e) { return { status: 0, json: async () => ({}), text: async () => String(e) }; } };
let r = await get('api/health'); check(r.status === 200, `GET /api/health ${r.status}`);
r = await get('api/rev'); const rev = r.status === 200 ? await r.json() : {}; check(r.status === 200 && rev.sessionId, `GET /api/rev ${r.status} sessionId=${rev.sessionId || '-'}`);
r = await get('api/session/current'); const cur = r.status === 200 ? await r.json() : {};
check(r.status === 200 && cur.lesson?.steps?.length > 0 && !cur.lessonError, `GET /api/session/current ${r.status} 步数=${cur.lesson?.steps?.length ?? 0}${cur.lessonError ? ' lessonError' : ''}`);
check(!cur.layouts || typeof cur.layouts === 'object', '课程带预计算布局');
r = await get('api/sessions'); const list = r.status === 200 ? await r.json() : []; check(Array.isArray(list) && list.length > 0, `GET /api/sessions ${list.length} 节`);
r = await get('api/session/current', { method: 'POST', body: '{}' }); check(r.status === 405, `POST 只读应 405：${r.status}`);
r = await get('_data/current.json'); check(r.status === 404, `/_data/* 应 404：${r.status}`);
const b = await chromium.launch();
for (const vp of [{ n: 'desktop', width: 1440, height: 900, touch: false }, { n: 'phone', width: 390, height: 844, touch: true }]) {
  const ctx = await b.newContext({ locale: 'zh-CN', viewport: { width: vp.width, height: vp.height }, isMobile: vp.touch, hasTouch: vp.touch });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  const t0 = Date.now();
  await p.goto(U, { waitUntil: 'domcontentloaded' });
  const ok = await p.waitForFunction(() => window.__dlApi && window.__dlApi.getSceneElements().length > 20 && document.querySelector('canvas'), null, { timeout: 45000 }).then(() => true, () => false);
  const ms = Date.now() - t0;
  check(ok, `${vp.n} 首页出图 ${ms}ms`);
  await p.waitForTimeout(1500);
  check(errs.length === 0, `${vp.n} 无 console/page 报错${errs.length ? '：' + errs.slice(0, 2).join('；') : ''}`);
  await p.screenshot({ path: `${OUT}/live-${vp.n}.png` });
  await ctx.close();
}
await b.close();
console.log(`\n冒烟 ${fails.length ? '失败 ' + fails.length + ' 项' : '全过'}`);
process.exit(fails.length ? 1 : 0);
