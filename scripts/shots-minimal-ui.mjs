// 极简界面验收截图（11-11）：OUT=目录 DIST=dist node scripts/shots-minimal-ui.mjs
import { mkdir, rename, readdir } from 'node:fs/promises';
import { createHarness } from './e2e/harness.mjs';
import { cameraSettled, canvasPoint, pointerClick, waitNarration, pickToc } from './e2e/helpers.mjs';
import { popupFixture } from './e2e/popup-fixture.mjs';
import { sessionResponseWithLayouts } from '../server/session-response.mjs';

const out = process.env.OUT; if (!out) throw new Error('需要 OUT');
await mkdir(out, { recursive: true });
const base = await popupFixture();
const lesson = structuredClone(base.lesson);
lesson.steps[1].narration = '接收结果，完成这次交接。\n\n### 补充：结果怎样回到入口\n\n处理对象把结果写回队列，入口按请求编号取回。\n\n#### 读取顺序\n\n- 先读状态\n- 再读结果内容';
lesson.steps[1].analysis = '这一步把结果交回入口：入口只负责转交，计算都在处理对象里完成。结果按请求编号对应，多条请求并行时也能各自取回。\n\n返回路径和输入路径方向相反，所以图上的箭头从处理对象指向返回结果。';
for (let id = 3; id <= 24; id++) lesson.steps.push({ id, title: `后续 ${id}`, narration: `第 ${id} 段说明。`, focus: ['c'] });
const data = await sessionResponseWithLayouts({ sessionId: 'test-minimal-shots', test: true, updatedAt: '2099-01-01T00:00:00Z', lesson });
const h = await createHarness({ dist: process.env.DIST || 'dist' });
const s = h.forSpec('shots-minimal-ui');
try {
  for (const [dev, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    for (const theme of ['light', 'dark']) {
      const page = await s.openPage({ viewport, touch, theme, fixture: data, storage: { 'draw-learn-theme': theme } });
      const card = page.locator('.dl-pr-card');
      await card.waitFor({ state: 'visible' }); await waitNarration(page); await page.waitForTimeout(400);
      const p = name => page.screenshot({ path: `${out}/${dev}-${theme}-${name}.png` });
      await p('step-flow');
      if (!touch) { await page.getByRole('button', { name: '看全图', exact: true }).hover(); await page.waitForTimeout(600); await p('fit-tooltip'); await page.mouse.move(700, 20); }
      await cameraSettled(page);
      await pointerClick(page, await canvasPoint(page, 'b'), touch); await page.waitForTimeout(500);
      await p('node-flow');
      await pickToc(page, 2); await card.waitFor({ state: 'visible' }); await waitNarration(page); await page.waitForTimeout(500);
      await p('heading-analysis');
      if (!touch) { await page.locator('.dl-pr-toc-btn').hover(); await page.waitForTimeout(600); await p('toc-tooltip'); await page.mouse.move(700, 20); }
      await page.locator('.dl-settings-btn').click(); await page.waitForTimeout(250);
      await p('settings');
      await page.keyboard.press('Escape');
      await s.closePage(page);
    }
  }
  // 3 秒流动录像（桌面浅色，点中框后）。
  const vdir = `${out}/video-tmp`;
  const page = await s.openPage({ viewport: { width: 1440, height: 900 }, fixture: data, recordVideo: { dir: vdir, size: { width: 1440, height: 900 } } });
  await page.locator('.dl-pr-card').waitFor({ state: 'visible' }); await waitNarration(page);
  await pointerClick(page, await canvasPoint(page, 'b'), false);
  await page.waitForTimeout(3200);
  await s.closePage(page);
  const [file] = (await readdir(vdir)).filter(f => f.endsWith('.webm'));
  if (file) await rename(`${vdir}/${file}`, `${out}/desktop-flow-3s.webm`);
} finally { await s.dispose?.(); await h.close?.(); }
console.log('shots done', out);
