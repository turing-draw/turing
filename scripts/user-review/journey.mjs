import { openCourseToc, waitNarration } from '../e2e/helpers.mjs';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

// All browser contexts block writes, including when URL points at another site.
if (!process.env.URL) throw new Error('必须设置 URL（试用评审目标，勿默认生产）');
const url = process.env.URL;
const parsedUrl = new URL(url);
if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error('URL 必须是 http 或 https');
const PRODUCTION_ORIGIN = 'https://turing.your-subdomain.workers.dev';
if (parsedUrl.origin.toLowerCase() === PRODUCTION_ORIGIN && process.env.ALLOW_PRODUCTION_REVIEW !== '1') {
  throw new Error('默认禁止对生产站做试用评审；确需时设 ALLOW_PRODUCTION_REVIEW=1');
}
const root = fileURLToPath(new URL('../../', import.meta.url));
const day = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
// OUT=输出目录（run/user-review.sh 传仓库外的 <workdir>/run/user-review/<日期>）；截图路径记成相对输出目录的文件名。
const output = path.resolve(process.env.OUT || path.join(root, 'run', 'user-review', day));
await mkdir(output, { recursive: true });

const asRelative = p => path.relative(process.env.OUT ? output : root, p).split(path.sep).join('/');
const safeUrl = value => {
  try { const u = new URL(value); return `${u.origin}${u.pathname}`; }
  catch { return '[无效 URL]'; }
};
const safeText = value => String(value)
  .replace(/(https?:\/\/[^\s?#]+)\?[^\s]*/gi, '$1?[已隐藏]')
  .replace(/(Bearer\s+)[^\s]+/gi, '$1[已隐藏]')
  .replace(/((?:token|api[_-]?key|secret|password)\s*[:=]\s*)[^\s,&;]+/gi, '$1[已隐藏]')
  .slice(0, 500);

const report = {
  date: day,
  timezone: 'Asia/Shanghai',
  url: safeUrl(url),
  started_at: new Date().toISOString(),
  tasks: [],
  extras: [],
  missing_entries: [],
  blocked_requests: [],
};
const manifestPath = path.join(output, 'journey.json');
async function saveReport() { await writeFile(manifestPath, `${JSON.stringify(report, null, 2)}\n`); }

class MissingEntry extends Error {
  constructor(entry) { super(`找不到：${entry}`); this.name = 'MissingEntry'; }
}
class NoFeedback extends Error {
  constructor(message) { super(`操作后没有预期反馈：${message}`); this.name = 'NoFeedback'; }
}
class BlockedStep extends Error {
  constructor(message) { super(`未完成：${message}`); this.name = 'BlockedStep'; }
}

// A hidden or clipped row is useful state, but it is not visible text.
async function onScreen(locator) {
  if (!await locator.count()) return false;
  return locator.first().evaluate(el => {
    let { left, right, top, bottom } = el.getBoundingClientRect();
    left = Math.max(0, left); top = Math.max(0, top);
    right = Math.min(innerWidth, right); bottom = Math.min(innerHeight, bottom);
    for (let p = el; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (/(hidden|clip|auto|scroll)/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)) {
        const r = p.getBoundingClientRect();
        left = Math.max(left, r.left); right = Math.min(right, r.right);
        top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom);
      }
    }
    return right > left && bottom > top;
  }).catch(() => false);
}

async function visibleText(locator) {
  if (!await onScreen(locator)) return null;
  return (await locator.first().innerText()).trim();
}

async function readScreen(page) {
  const current = page.locator('.dl-toc-row.on, .dl-toc-ov.on').first();
  const currentText = await current.count() ? await current.evaluate(el => {
    const parts = ['.dl-toc-idx', '.dl-toc-name', '.dl-kind']
      .map(selector => el.querySelector(selector)?.textContent?.trim()).filter(Boolean);
    return parts.length ? parts.join(' ') : (el.textContent || '').replace(/\s+/g, ' ').trim();
  }) : null;
  const tocProgress = await visibleText(page.getByRole('button', { name: /^目录\s*\d+\/\d+/ }))
    ?? await visibleText(page.locator('.dl-pr-count, .dl-toc-count'));
  const card = page.locator('.dl-pr-card, .dl-pop').first();
  const cardVisible = await onScreen(card);
  const title = card.locator('.dl-pop-title').first();
  const body = card.locator('.step-card-narration').first();
  const narration = cardVisible ? await visibleText(body) ?? await visibleText(card.locator('.dl-pr-summary')) : null;
  const selectedDiagram = page.getByRole('tablist', { name: '图解分图' }).getByRole('tab', { selected: true });
  return {
    page_title: await page.title().catch(() => null),
    course_title: await page.locator('.dl-pr-bar').getAttribute('aria-description').catch(() => null) ?? await visibleText(page.locator('.dl-toc-title').first()),
    current_diagram: await visibleText(selectedDiagram),
    narration: {
      visible: cardVisible,
      title: cardVisible ? await visibleText(title) : null,
      first_300_chars: narration === null ? null : Array.from(narration).slice(0, 300).join(''),
    },
    current_toc: { text: currentText, visible: currentText !== null && await onScreen(current), progress: tocProgress },
  };
}

async function useVisible(locator, label, touch = false) {
  const target = locator.first();
  try { await target.waitFor({ state: 'visible', timeout: 10000 }); }
  catch { throw new MissingEntry(label); }
  if (touch) await target.tap({ timeout: 10000 });
  else await target.click({ timeout: 10000 });
}

async function cardTag(page) {
  const pop = page.locator('.dl-pop .dl-pop-tag').first();
  if (await pop.count()) return await visibleText(pop);
  // 桌面弹框用 data-tag 记录位置，标题不显示编号。
  const item = page.locator('.dl-pr-card').first();
  return await item.count() ? await item.getAttribute('data-tag') : null;
}

async function pressNextPoint(page) {
  const before = await cardTag(page);
  if (!before) throw new MissingEntry('当前讲解卡');
  await page.locator('.canvas-wrap').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1200);
  const after = await cardTag(page);
  if (!after || after === before) throw new NoFeedback('按 → 后讲解卡没有进入下一个子要点');
  return `讲解卡从 ${before} 进入 ${after}`;
}

async function createPage(browser, task, config) {
  const context = await browser.newContext({ locale: 'zh-CN', ...config, colorScheme: 'light', serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const request = route.request();
    if (['GET', 'HEAD'].includes(request.method())) return route.continue();
    report.blocked_requests.push({ task: task.id, method: request.method(), url: safeUrl(request.url()) });
    return route.abort('blockedbyclient');
  });
  await context.routeWebSocket('**/*', async ws => {
    report.blocked_requests.push({ task: task.id, method: 'WEBSOCKET', url: safeUrl(ws.url()) });
    await ws.close({ code: 1008, reason: 'read-only review' });
  });
  const page = await context.newPage();
  const messages = [];
  page.on('console', msg => { if (msg.type() === 'error') messages.push({ type: 'console', text: safeText(msg.text()) }); });
  page.on('pageerror', error => messages.push({ type: 'pageerror', text: safeText(error.message) }));
  return { context, page, messages, messageCursor: 0 };
}

async function openHome(page, mobile = false) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const ready = mobile
    ? page.getByRole('button', { name: /^目录\s*[1-9]\d*\/[1-9]\d*/ })
    : page.locator('.dl-pr-card');
  try { await ready.first().waitFor({ state: 'visible', timeout: 60000 }); }
  catch { throw new MissingEntry('课程首页的目录和第一步'); }
  await page.waitForTimeout(1800);
}

async function recordStep(task, session, slug, action, operation) {
  const number = String(task.steps.length + 1).padStart(2, '0');
  const id = `${task.id}-${number}`;
  const file = path.join(output, `${id}-${slug}.png`);
  const start = performance.now();
  let status = 'ok', note = null;
  try {
    note = await operation() || null;
    await session.page.waitForTimeout(800);
  } catch (error) {
    if (error instanceof MissingEntry) {
      status = 'missing';
      note = error.message;
      report.missing_entries.push({ task: task.id, step: id, detail: note });
    } else if (error instanceof NoFeedback) {
      status = 'no_feedback'; note = error.message;
    } else if (error instanceof BlockedStep) {
      status = 'blocked'; note = error.message;
    } else {
      status = 'error'; note = `操作失败：${safeText(error.message || error)}`;
    }
  }
  let screen = null;
  try { screen = await readScreen(session.page); }
  catch (error) { note = [note, `读取屏幕文字失败：${safeText(error.message || error)}`].filter(Boolean).join('；'); }
  let screenshot = asRelative(file);
  try { await session.page.screenshot({ path: file, type: 'png' }); }
  catch (error) {
    screenshot = null; status = 'error';
    note = [note, `截图失败：${safeText(error.message || error)}`].filter(Boolean).join('；');
  }
  const addedMessages = session.messages.slice(session.messageCursor);
  session.messageCursor = session.messages.length;
  const step = {
    id, action, status, note, screenshot, screen,
    elapsed_ms: Math.round(performance.now() - start),
    console_error: addedMessages.some(message => message.type === 'console'),
    console_errors: addedMessages.filter(message => message.type === 'console').map(message => message.text),
    page_errors: addedMessages.filter(message => message.type === 'pageerror').map(message => message.text),
  };
  task.steps.push(step);
  await saveReport();
  console.log(`${id} ${status}${note ? `：${note}` : ''}`);
  return step;
}

const desktop = { viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const ipad = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true };
const diagramTabs = page => page.getByRole('tablist', { name: '图解分图' });
const flowTab = page => diagramTabs(page).getByRole('tab', { name: /链路图|链路/i });
const moduleTab = page => diagramTabs(page).getByRole('tab', { name: /模块图|模块/i });
const tocTab = page => page.getByRole('button', { name: '目录', exact: true });
const desktopToc = page => page.getByRole('navigation', { name: '目录', exact: true });
const firstRow = toc => toc.locator('.dl-toc-row:not(.dl-toc-sub)').first();

async function t1(browser) {
  const task = { id: 'T1', title: '从目录开始学第一章', device: desktop, steps: [] };
  report.tasks.push(task);
  const session = await createPage(browser, task, desktop), { page } = session;
  try {
    await recordStep(task, session, 'home', '打开首页', () => openHome(page));
    await recordStep(task, session, 'toc', '打开底部目录', async () => {
      await useVisible(tocTab(page), '目录标签');
      const first = firstRow(desktopToc(page));
      if (!await first.isVisible()) throw new MissingEntry('目录中的第一步');
      return '目录显示第一步及其子要点';
    });
    await recordStep(task, session, 'first-step', '点击目录的第一步', () => useVisible(firstRow(desktopToc(page)), '目录中的第一步'));
    await recordStep(task, session, 'read-card', '阅读第一步讲解卡', async () => {
      await waitNarration(page);
      const card = page.getByRole('region', { name: '讲解内容' });
      if (!await card.isVisible()) throw new MissingEntry('第一步讲解卡');
      await page.waitForTimeout(1200);
      return '停留阅读讲解卡';
    });
    for (let i = 1; i <= 3; i++) {
      await recordStep(task, session, `point-${i}`, `按 → 阅读第 ${i} 个子要点`, () => pressNextPoint(page));
    }
    await recordStep(task, session, 'next-step', '向下切到下一步', async () => {
      const before = await cardTag(page);
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(1200);
      const after = await cardTag(page);
      if (!after || after === before) throw new NoFeedback('点击下一大步后讲解卡没有变化');
      return `讲解卡从 ${before} 进入 ${after}`;
    });
  } finally { await session.context.close(); }
}

async function t2(browser) {
  const task = { id: 'T2', title: '切换分图并恢复讲解位置', device: desktop, steps: [] };
  report.tasks.push(task);
  const session = await createPage(browser, task, desktop), { page } = session;
  let flowPosition;
  try {
    await recordStep(task, session, 'home', '打开首页', () => openHome(page));
    await recordStep(task, session, 'flow', '点击链路图标签', async () => {
      await useVisible(flowTab(page), '链路图标签');
      await page.waitForTimeout(1200);
      if (await flowTab(page).getAttribute('aria-selected') !== 'true') throw new NoFeedback('链路图标签未选中');
    });
    await recordStep(task, session, 'point', '在链路图中阅读下一子点', async () => {
      await pressNextPoint(page); flowPosition = await cardTag(page);
    });
    await recordStep(task, session, 'module', '点击模块图标签', async () => {
      await useVisible(moduleTab(page), '模块图标签'); await page.waitForTimeout(1200);
      if (await moduleTab(page).getAttribute('aria-selected') !== 'true') throw new NoFeedback('模块图标签未选中');
    });
    await recordStep(task, session, 'back-to-flow', '回到链路图并核对位置', async () => {
      await useVisible(flowTab(page), '链路图标签'); await page.waitForTimeout(1200);
      if (await cardTag(page) !== flowPosition) throw new NoFeedback('切回链路图没有恢复原讲解位置');
    });
  } finally { await session.context.close(); }
}

async function t3(browser) {
  const task = { id: 'T3', title: '理解请求从 HTTP 到 waiting', device: desktop, steps: [] };
  report.tasks.push(task);
  const session = await createPage(browser, task, desktop), { page } = session;
  try {
    await recordStep(task, session, 'home', '打开首页', () => openHome(page));
    await recordStep(task, session, 'find-topic', '查看目录，寻找 HTTP 到 waiting 的步骤', async () => {
      await useVisible(tocTab(page), '目录标签');
      const target = desktopToc(page).getByRole('button', { name: /请求.*HTTP.*waiting/i }).first();
      if (!await target.isVisible()) throw new MissingEntry('目录中讲 HTTP 到 waiting 的步骤');
      await target.scrollIntoViewIfNeeded();
      return `找到：${(await target.innerText()).replace(/\s+/g, ' ').trim()}`;
    });
    const opened = await recordStep(task, session, 'topic', '打开并阅读 HTTP 到 waiting 的整步讲解', async () => {
      await useVisible(desktopToc(page).getByRole('button', { name: /请求.*HTTP.*waiting/i }), '目录中讲 HTTP 到 waiting 的步骤');
      await page.waitForTimeout(1300);
      await waitNarration(page);
      if (!await page.getByRole('region', { name: '讲解内容' }).isVisible()) throw new MissingEntry('HTTP 到 waiting 的讲解卡');
    });
    if (opened.status === 'ok') {
      const points = page.getByRole('region', { name: '讲解内容' }).locator('.dl-pop-sub');
      const count = await points.count();
      task.discovered_subpoints = count;
      if (!count) {
        await recordStep(task, session, 'subpoints-missing', '寻找本步的子要点', async () => { throw new MissingEntry('HTTP 到 waiting 的子要点'); });
      } else {
        // At most eight task steps, including home, directory and the whole step.
        for (let i = 1; i <= Math.min(count, 5); i++) {
          await recordStep(task, session, `point-${i}`, `按 → 阅读第 ${i} 个子要点`, () => pressNextPoint(page));
        }
        if (count > 5) task.incomplete = `本步共有 ${count} 个子要点，八步上限内只走到第 5 个。`;
      }
    } else task.incomplete = '未能打开 HTTP 到 waiting 的步骤。';
  } finally { await session.context.close(); }
}

async function t4(browser) {
  const task = { id: 'T4', title: '手机上查看课程', device: phone, steps: [] };
  report.tasks.push(task);
  const session = await createPage(browser, task, phone), { page } = session;
  try {
    await recordStep(task, session, 'home', '在手机上打开首页', () => openHome(page, true));
    await recordStep(task, session, 'open-toc', '打开目录抽屉', () => useVisible(page.getByRole('button', { name: /^目录\s*\d+\/\d+/ }), '手机目录按钮', true));
    await recordStep(task, session, 'choose-step', '在目录中点第一步', () => useVisible(firstRow(page.getByRole('dialog', { name: '目录' })), '手机目录中的第一步', true));
    await recordStep(task, session, 'read-card', '阅读手机讲解卡', async () => {
      if (!await page.getByRole('dialog', { name: '讲解' }).isVisible()) throw new MissingEntry('手机讲解卡');
      await page.waitForTimeout(1200);
      return '停留阅读讲解卡';
    });
    await recordStep(task, session, 'close-card', '关闭讲解卡', async () => {
      await useVisible(page.getByRole('dialog', { name: '讲解' }).getByRole('button', { name: '关闭', exact: true }), '手机讲解卡的关闭按钮', true);
      if (await page.getByRole('dialog', { name: '讲解' }).isVisible()) throw new NoFeedback('讲解卡仍然显示');
    });
    await recordStep(task, session, 'tap-blank', '点击画布空白处', async () => {
      // This corner is empty in the opening view; it avoids the tab and FAB.
      await page.touchscreen.tap(25, 220);
    });
  } finally { await session.context.close(); }
}

async function tabletHome(browser) {
  const extra = { id: 'iPad', title: 'iPad 横屏首页', device: ipad, steps: [] };
  report.extras.push(extra);
  const session = await createPage(browser, extra, ipad);
  // Width 1180 uses the desktop directory, even though it has touch input.
  try { await recordStep(extra, session, 'home', '在 iPad 横屏打开首页', () => openHome(session.page)); }
  finally { await session.context.close(); }
}

let browser;
try {
  browser = await chromium.launch({ headless: true });
  await t1(browser);
  await t2(browser);
  await t3(browser);
  await t4(browser);
  await tabletHome(browser);
} catch (error) {
  report.fatal_error = safeText(error.message || error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  report.finished_at = new Date().toISOString();
  await saveReport();
  console.log(`记录：${asRelative(manifestPath)}`);
  console.log(`截图：${[...report.tasks, ...report.extras].reduce((sum, task) => sum + task.steps.filter(step => step.screenshot).length, 0)} 张`);
}
