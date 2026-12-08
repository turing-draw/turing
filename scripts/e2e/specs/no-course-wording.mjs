import { openCourseToc, waitNarration, cameraSettled } from '../helpers.mjs';
// 我们是图解，不是课程（2026-11-10 20:07）：页面上看得见、读屏读得到的文字都不出现「课程」「本课」等措辞。
// 内部标识、API 字段和 localStorage 键不在检查范围内。
import assert from 'node:assert/strict';
export const name = 'no-course-wording';
export const tier = 'fast';

const WORDS = /课程|本课|第\s*\d+\s*课|章节学习|学习进度|教材/;

async function texts(page) {
  return page.evaluate(() => {
    const out = [['title', document.title]];
    for (const meta of document.querySelectorAll('meta[name="description"], meta[property^="og:"], meta[name^="twitter:"]')) out.push(['meta', meta.content]);
    out.push(['body', document.body.innerText]);
    for (const el of document.querySelectorAll('[aria-label], [title], [placeholder], [alt], [aria-description]')) {
      for (const attr of ['aria-label', 'title', 'placeholder', 'alt', 'aria-description']) if (el.hasAttribute(attr)) out.push([`${el.tagName.toLowerCase()}.${el.className}[${attr}]`, el.getAttribute(attr)]);
    }
    return out;
  });
}

const badOf = states => states.filter(([, text]) => WORDS.test(text ?? '')).map(([where, text]) => `${where}: ${(text.match(new RegExp(`.{0,12}(${WORDS.source}).{0,12}`)) ?? [text])[0]}`);

// 浮层模式只挂载当前子点的正文：逐个步骤/子点切过去、打开分析，再收集文字，
// 覆盖旧版「全部展开」检查过的所有正文。
async function everyNarration(page, only = () => true) {
  const states = [];
  await openCourseToc(page);
  const targets = (await page.locator('.dl-pr-toc .dl-toc-row').evaluateAll(rows => rows.map(row => [Number(row.dataset.step), row.dataset.point ?? null]))).filter(only);
  states.push(...await texts(page));
  await page.keyboard.press('Escape');
  console.log(`no-course-wording: ${targets.length} 个目录条目`);
  // 2026-11-12 提速：原来每条都走 pickToc（Playwright 点目录按钮 + 点条目，每次等动作检查和面板展开），
  // 107 条约 15 秒、负载下翻倍到 60 秒上限。这里只查文字，不测目录交互（toc/steps-keys 等另有 spec），
  // 改成页内一次 evaluate：打开目录、等条目挂上、派发同一个 click，省掉每条两次往返和可点检查。
  for (const [step, point] of targets) {
    await page.evaluate(async ([step, point]) => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const selector = point === null ? `.dl-toc-row[data-step="${step}"]:not(.dl-toc-sub)` : `.dl-toc-sub[data-step="${step}"][data-point="${point}"]`;
      if (!document.querySelector('.dl-toc')) (document.querySelector('.dl-pr-toc-btn') ?? document.querySelector('.dl-toc-fab'))?.click();
      for (let i = 0; i < 120 && !document.querySelector(selector); i++) await frame();
      const row = document.querySelector(selector);
      if (!row) throw new Error(`目录里没有 ${step}/${point ?? '步'}`);
      row.click();
    }, [step, point]);
    // 只读文字，不等镜头：等卡片换到目标条目即可。
    await page.waitForFunction(([step, point]) => { const c = document.querySelector('.dl-pr-card');
      return c && c.dataset.step === String(step) && (point === null || c.dataset.point === point); }, [step, point]);
    // 卡片在镜头移动中可能暂时隐藏（锚点离屏），innerText 读不到隐藏元素：等正文真正可见再读。
    await page.locator('.dl-pr-card .dl-pr-body').waitFor({ state: 'visible' });
    await page.evaluate(() => document.querySelectorAll('.dl-pr-card details').forEach(el => { el.open = true; }));
    states.push(...await texts(page));
  }
  return { states, targets };
}

export async function run(h) {
  for (const [viewport, touch] of [[{ width: 1440, height: 900 }, false], [{ width: 1180, height: 820 }, true], [{ width: 390, height: 844 }, true]]) {
    const page = await h.openPage({ viewport, touch });
    await cameraSettled(page);
    const label = `${viewport.width}x${viewport.height}`;
    const states = [...await texts(page)];
    // 正文文字与视口无关：桌面逐条走一遍全部正文；iPad/手机查首屏、展开和目录（布局相关的 aria/title）。
    if (viewport.width > 1180) {
      const all = await everyNarration(page);
      assert.ok(all.targets.length > 3, `${label}: 目录应列出全部步骤和子点`);
      states.push(...all.states);
    } else {
      await waitNarration(page); states.push(...await texts(page));
      await openCourseToc(page); states.push(...await texts(page));
    }
    assert.deepEqual(badOf(states), [], `${label}: 界面文字不应出现「课程」措辞`);
    await h.closePage(page);
  }
  // 反例：禁词只放在最后一步的最后一个子点正文里，门禁也必须能抓到。
  const fixture = structuredClone(h.fixture);
  const last = fixture.lesson.steps.at(-1);
  const normal = (last.points ?? []).filter(p => p.role !== 'overview');
  const target = normal.length ? normal.at(-1) : last;
  if ('text' in target) target.text = `${target.text}\n\n本课程反例。`; else target.narration = `${target.narration}\n\n本课程反例。`;
  const page = await h.openPage({ viewport: { width: 1440, height: 900 }, fixture });
  await cameraSettled(page);
  // 反例只需走最后一步的条目（同一遍历函数），证明非首步正文也被读到。
  const { states } = await everyNarration(page, ([step]) => step === last.id);
  assert.ok(badOf(states).some(line => line.includes('本课程反例')), '非首步正文里的禁词必须让门禁失败');
  await h.closePage(page);
}
