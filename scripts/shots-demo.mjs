import { openCourseToc } from './e2e/helpers.mjs';
// 演示按钮、沿线中间帧和目录导语。只启动本地 preview，所有课程请求由 fixture 响应。
// DIST=dist FIXTURE=/tmp/turing-shot-session.json OUT=../review/demo THEME=dark LABEL=run node scripts/shots-demo.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { isOverviewPoint, stepDiagram } from '../src/lib/lesson.mjs';
import { relatedStepEdges } from '../src/lib/stepMotion.ts';
import { freePort, spawnPreview } from './lib/preview.mjs';

const OUT = process.env.OUT || '../review/demo', LABEL = process.env.LABEL || 'run', THEME = process.env.THEME || 'dark';
const DIST = process.env.DIST || 'dist', PORT = await freePort(), BASE = `http://127.0.0.1:${PORT}/`;
const fixture = JSON.parse(readFileSync(process.env.FIXTURE || '/tmp/turing-shot-session.json', 'utf8'));
const lesson = fixture.lesson;
const candidates = lesson.steps.flatMap(step => [null, ...(step.points || []).filter(point => !isOverviewPoint(point))].map(point => {
  const diagram = stepDiagram(lesson, step, point);
  return { step, point, diagram, edges: relatedStepEdges(lesson, step, point, diagram) };
})).filter(candidate => candidate.edges.length > 0);
const selected = candidates.find(candidate => candidate.step.narration?.trim()) || candidates[0];
assert.ok(selected, 'fixture 需要至少一个有相关边的步骤或子点');
const introStep = selected.step.narration?.trim() ? selected.step : lesson.steps.find(step => step.narration?.trim());
assert.ok(introStep, 'fixture 需要至少一个有 narration 的章节');
mkdirSync(OUT, { recursive: true });

const viewports = {
  ipad: { width: 1180, height: 820, isMobile: true, hasTouch: true },
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true },
};
const rect = locator => locator.boundingBox().then(box => box && Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value)])));
const res = { theme: THEME, step: selected.step.id, point: selected.point?.id ?? null, diagram: selected.diagram, edges: selected.edges.map(edge => edge.id), views: {} };
const srv = spawnPreview(DIST, PORT);
let browser;
try {
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.equal(await (await fetch(BASE)).text(), readFileSync(`${DIST}/index.html`, 'utf8'), `端口 ${PORT} 上不是 ${DIST}`);
  browser = await chromium.launch();
  for (const [name, viewport] of Object.entries(viewports)) {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 2, isMobile: !!viewport.isMobile, hasTouch: !!viewport.hasTouch, reducedMotion: 'no-preference' });
    try {
      const page = await context.newPage();
      await page.addInitScript(theme => localStorage.setItem('draw-learn-theme', theme), THEME);
      await page.route('**/api/**', route => {
        const path = new URL(route.request().url()).pathname;
        return route.fulfill({ json: path === '/api/rev' ? { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } : path === '/api/session/current' ? fixture : [] });
      });
      const tap = locator => viewport.hasTouch ? locator.tap() : locator.click();
      const openToc = () => openCourseToc(page);
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__dlApi && window.__dlMotion, null, { timeout: 120000 });
      await page.waitForTimeout(2500);
      await openToc();
      const selector = selected.point
        ? `.dl-toc-row[data-step="${selected.step.id}"][data-point=${JSON.stringify(selected.point.id)}]`
        : `.dl-toc-row[data-step="${selected.step.id}"]:not(.dl-toc-sub)`;
      await tap(page.locator(selector));
      await page.waitForTimeout(2500);
      const button = page.locator('button.dl-demo');
      await button.waitFor({ state: 'visible' });
      await button.scrollIntoViewIfNeeded();
      const result = res.views[name] = { buttonExists: await button.isVisible(), button: await rect(button) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${name}-1-button.png` });
      await page.evaluate(() => {
        const api = window.__dlApi, original = api.updateScene;
        window.__demoSceneProbe = { calls: 0, elementCalls: 0, before: JSON.stringify(api.getSceneElements()), original };
        api.updateScene = function (update, ...rest) {
          window.__demoSceneProbe.calls++;
          if (update?.elements) window.__demoSceneProbe.elementCalls++;
          return original.call(this, update, ...rest);
        };
      });
      try {
        await tap(button);
        await page.waitForTimeout(500);
        Object.assign(result, await page.evaluate(() => {
          const frame = window.__dlMotion.lastFrame(), probe = window.__demoSceneProbe;
          return { lastFrame: frame, dots: frame.dots.length, active: window.__dlMotion.active(), updateSceneCalls: probe.calls, elementUpdateCalls: probe.elementCalls, sceneElementsChanged: probe.before !== JSON.stringify(window.__dlApi.getSceneElements()) };
        }));
        await page.screenshot({ path: `${OUT}/${LABEL}-${name}-2-motion.png` });
        if ((await button.textContent())?.includes('停止')) await tap(button);
        await page.waitForTimeout(100);
        Object.assign(result, await page.evaluate(() => {
          const probe = window.__demoSceneProbe;
          return { updateSceneCalls: probe.calls, elementUpdateCalls: probe.elementCalls, sceneElementsChanged: probe.before !== JSON.stringify(window.__dlApi.getSceneElements()) };
        }));
        assert.ok(result.dots > 0, `${name} 演示约 0.5s 应有可见运动点`);
        assert.equal(result.updateSceneCalls, 0, `${name} 演示不能调用 updateScene`);
        assert.equal(result.sceneElementsChanged, false, `${name} 演示不能改场景元素`);
      } finally {
        await page.evaluate(() => { window.__dlApi.updateScene = window.__demoSceneProbe.original; delete window.__demoSceneProbe; });
      }
      await openToc();
      await page.waitForTimeout(700);
      const intro = page.locator(`.dl-toc-intro[data-step="${introStep.id}"] .dl-toc-intro-toggle, .dl-toc-intro-toggle[data-step="${introStep.id}"]`);
      await intro.scrollIntoViewIfNeeded();
      const beforeIntro = await page.evaluate(() => {
        const { scrollX, scrollY, zoom } = window.__dlApi.getAppState();
        return { camera: [scrollX, scrollY, zoom.value], selected: document.querySelector('.dl-toc-row.on')?.textContent };
      });
      assert.equal(await intro.getAttribute('aria-expanded'), 'false', '目录导语默认折叠');
      await tap(intro);
      await page.waitForTimeout(400);
      result.introExpanded = await intro.getAttribute('aria-expanded') === 'true';
      const afterIntro = await page.evaluate(() => {
        const { scrollX, scrollY, zoom } = window.__dlApi.getAppState();
        return { camera: [scrollX, scrollY, zoom.value], selected: document.querySelector('.dl-toc-row.on')?.textContent };
      });
      result.introKeepsCamera = JSON.stringify(beforeIntro.camera) === JSON.stringify(afterIntro.camera);
      result.introKeepsStep = beforeIntro.selected === afterIntro.selected;
      await page.screenshot({ path: `${OUT}/${LABEL}-${name}-3-intro.png` });
      assert.equal(result.introExpanded, true);
      assert.equal(result.introKeepsCamera, true, '展开目录导语不能移动镜头');
      assert.equal(result.introKeepsStep, true, '展开目录导语不能切步');
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  srv.kill();
  writeFileSync(`${OUT}/demo-${LABEL}.json`, JSON.stringify(res, null, 2));
}
console.log(JSON.stringify(res));
