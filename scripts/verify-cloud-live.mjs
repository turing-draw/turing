// 云端实时更新验收：仅在显式隔离的预览后端 / URL / RUN_DIR / KV 上运行。
// 临时测试会话（test:true）→ 显式同步到隔离 KV → 打开预览页 → push 一步 → 不刷新 10 秒内更新。
// 结束时（含失败）只清理本次创建的测试对象；清理失败不得报告完成。不切换真实 current。
// 需要进程环境里有 KV token；脚本不读取、不打印凭据本身。
import { chromium } from 'playwright';
import { readFile, writeFile, rm, access } from 'node:fs/promises';
import { syncSessions, removeSessions } from '../server/cloud-sync.mjs';
import { DEFAULT_KV_ID } from '../server/cloud-config.mjs';
import { assertIsolatedCloudEnv } from './lib/release-target.mjs';

const isolated = assertIsolatedCloudEnv(process.env);
if ((process.env.TURING_KV_ID || '') === DEFAULT_KV_ID) throw new Error('TURING_KV_ID 不能是生产命名空间');
const RUN = isolated.runDir;
const B = process.env.BACKEND;
if (!B) throw new Error('必须设置 BACKEND（隔离测试后端，例如 http://127.0.0.1:8792）');
const U = isolated.url.endsWith('/') ? isolated.url : `${isolated.url}/`;
const out = process.env.OUT;
if (!out) throw new Error('必须设置 OUT（本次验收截图目录）');
const quiet = { runDir: RUN, includeTest: true, log: () => {}, requireWrite: true, workerUrl: U.endsWith('/') ? U.slice(0, -1) : U, publicRevAttempts: 30, publicRevDelayMs: 1000 };
const j = async (m, path, body) => {
  const res = await fetch(B + path, { method: m, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${m} ${path} HTTP ${res.status}`);
  return res.json();
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rev = async id => {
  const res = await fetch(`${U}api/rev?session=${id}`, { cache: 'no-store' });
  // 404：KV 尚未传播到 Worker，交由调用方在截止前重试；其它错误立即失败。
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`/api/rev HTTP ${res.status}`);
  return res.json();
};
const res = { url: U, runDir: RUN, out };
let id, browser, created = false, curBackup = null, curPath = `${RUN}/current-session.json`, changedCurrent = false;
const cleanup = async () => {
  const errors = [];
  try { await browser?.close(); } catch (e) { errors.push(String(e.message || e)); }
  if (created && id) {
    try {
      const removed = await removeSessions([id], { env: process.env, log: () => {} });
      if (removed.skipped) errors.push('removeSessions skipped');
    } catch (e) { errors.push(String(e.message || e)); }
    try { await rm(`${RUN}/sessions/${id}.json`, { force: true }); } catch (e) { errors.push(String(e.message || e)); }
    try { await rm(`${RUN}/snapshots/${id}`, { recursive: true, force: true }); } catch (_) {}
    try { await rm(`${RUN}/snapshots/${id}.json`, { force: true }); } catch (_) {}
  }
  // createSession 会改 current：有备份则写回；原先无指针则删掉仍指向本测试会话的指针。
  if (changedCurrent) {
    try {
      if (curBackup != null) await writeFile(curPath, curBackup);
      else {
        try {
          const now = JSON.parse(await readFile(curPath, 'utf8'));
          if (now.sessionId === id) await rm(curPath, { force: true });
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
    } catch (e) { errors.push(String(e.message || e)); }
  }
  if (errors.length) {
    res.cleanupError = errors.join('; ');
    res.cleaned = false;
    return false;
  }
  res.cleaned = true;
  return true;
};
try {
  try { await access(curPath); curBackup = await readFile(curPath, 'utf8'); } catch { curBackup = null; }
  const neu = await j('POST', '/api/session/new', { title: '图灵实时同步验收（临时）', test: true });
  id = res.sessionId = neu.sessionId;
  created = true;
  // createSession 总会改写本地 current；清理时必须还原，否则后续推送指到已删测试会话。
  changedCurrent = true;
  const p1 = await j('POST', '/api/session/push', { narration: { title: '1 入口', text: '临时验收第一步 LIVE_A。' }, ops: [{ op: 'add', node: { id: 'entry', label: '入口', shape: 'rectangle', color: 'blue', step: 1 } }], focus: ['entry'], source: '学习' });
  if (!p1.ok) throw new Error('push1 失败');
  const sync1 = await syncSessions([id], quiet);
  if (sync1.skipped) throw new Error('首次同步被跳过');
  let t = Date.now();
  let first;
  while (Date.now() - t < 30000) {
    first = await rev(id);
    if (first && first.updatedAt != null && first.sessionId === id) break;
    await sleep(500);
  }
  if (!first?.updatedAt || first.sessionId !== id) throw new Error('首次 /api/rev 读回失败');
  res.firstSyncMs = Date.now() - t;
  browser = await chromium.launch();
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e).slice(0, 160)));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); });
  let navs = 0; p.on('framenavigated', f => { if (f === p.mainFrame()) navs++; });
  await p.goto(`${U}?session=${id}`, { waitUntil: 'networkidle' }); await p.waitForTimeout(2500);
  const state = () => p.evaluate(() => {
    const ctr = [...document.querySelectorAll('body *')].find(e => e.children.length === 0 && /^\d+\/\d+$/.test(e.textContent.trim()) && e.offsetParent);
    const zoom = [...document.querySelectorAll('body *')].find(e => e.children.length === 0 && /^\d+%$/.test(e.textContent.trim()));
    return { counter: ctr?.textContent.trim(), zoom: zoom?.textContent.trim(), rows: document.querySelectorAll('.dl-toc-row:not(.dl-toc-sub)').length, live: { ...window.__dlLive }, diag: window.__dlDiag?.current, marker: window.__marker, text: document.body.innerText.includes('输入处理') };
  });
  await p.evaluate(() => { window.__marker = 'same-page'; });
  res.before = await state(); await p.screenshot({ path: `${out}/before.png` });
  const navBefore = navs; t = Date.now();
  const p2 = await j('POST', '/api/session/push', { narration: { title: '2 输入处理', text: '临时验收第二步 LIVE_B。' }, ops: [{ op: 'add', node: { id: 'input', label: '输入处理', shape: 'rectangle', color: 'violet', step: 2 } }, { op: 'add', edge: { id: 'e1', from: 'entry', to: 'input', label: '请求', step: 2 } }], focus: ['input', 'e1'], source: '学习' });
  if (!p2.ok) throw new Error('push2 失败');
  const sync2 = await syncSessions([id], quiet);
  if (sync2.skipped) throw new Error('第二次同步被跳过');
  let after; while (Date.now() - t < 15000) { after = await state(); if (after.rows >= 2 && after.text) break; await sleep(250); }
  res.updateMs = Date.now() - t; res.after = after; res.reloaded = navs !== navBefore || after.marker !== 'same-page'; res.errs = errs;
  await p.screenshot({ path: `${out}/after.png` });
  const bodyRev = await rev(id);
  if (!bodyRev || bodyRev.sessionId !== id || !bodyRev.updatedAt) throw new Error('结束前 /api/rev 读回失败');
  res.rev = bodyRev;
  if (!(after?.rows >= 2 && after?.text) || res.reloaded || errs.length) {
    throw new Error('云端实时更新验收未通过');
  }
  res.ok = true;
} catch (err) {
  res.ok = false;
  res.error = String(err.message || err);
} finally {
  const cleaned = await cleanup();
  console.log(JSON.stringify(res, null, 1));
  if (!res.ok || !cleaned) process.exitCode = 1;
}
