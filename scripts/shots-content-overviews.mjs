// Local, read-only evidence: never starts a backend or writes a real session.
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createHarness } from './e2e/harness.mjs';
import { cameraSettled, movePointFrame } from './e2e/helpers.mjs';
import { sessionResponseWithLayouts } from '../server/session-response.mjs';
import { toDiskSession } from './sync-content.mjs';

assert.ok(process.env.OUT, 'OUT must name this batch’s screenshot directory');
const raw = await readFile('scripts/fixtures/authored-course.json', 'utf8');
const data = JSON.parse(raw);
const fixture = await sessionResponseWithLayouts(toDiskSession(data, data.sessionId));
fixture.sessionId = 'test-content-overviews';
fixture.test = true;
const selected = process.argv.slice(2).map(Number);
const rows = [];
const harness = await createHarness();
const scope = harness.forSpec('content-overviews');
await mkdir(process.env.OUT, { recursive: true });
try {
  for (const [width, height] of [[1440, 900], [1024, 768]]) for (const theme of (process.env.THEMES || 'light,dark').split(',')) {
    const page = await scope.openPage({ fixture, viewport: { width, height }, touch: width === 1024, theme });
    for (const step of fixture.lesson.steps.filter(s => !selected.length || selected.includes(s.id))) {
      await page.locator(`.dl-diagram-tab[data-diagram="${step.diagram}"]`).click();
      await page.locator(`.dl-toc-row[data-step="${step.id}"]:not(.dl-toc-sub)`).click();
      await cameraSettled(page);
      const count = await page.evaluate(() => window.__dlFrames?.count || 1);
      for (let index = 0; index < count; index++) {
        if (index) { await movePointFrame(page, 1); await cameraSettled(page); }
        const screen = await page.evaluate(() => {
          const api = window.__dlApi, state = api.getAppState(), z = state.zoom.value;
          const reader = document.querySelector('.dl-reader')?.getBoundingClientRect();
          const els = api.getSceneElements().filter(e => !e.isDeleted);
          const visible = els.filter(e => e.type === 'text' && e.containerId && !e.customData?.dlCodeName).map(e => ({
            id: e.containerId, px: e.fontSize * z, opacity: els.find(o => o.id === e.containerId)?.opacity,
            left: (e.x + state.scrollX) * z + state.offsetLeft, top: (e.y + state.scrollY) * z + state.offsetTop,
            width: e.width * z, height: e.height * z,
          })).filter(e => e.left >= 20 && e.top >= 75 && e.left + e.width <= (reader?.left ?? innerWidth) - 20 && e.top + e.height <= innerHeight - 20 && e.px >= 12 - 1e-6);
          return { zoom: z, scrollX: state.scrollX, scrollY: state.scrollY, visible,
            highlighted: [...new Set(els.filter(e => e.customData?.dlHighlight && e.containerId).map(e => e.containerId))] };
        });
        const focus = step.frames?.[index]?.focus ?? step.focus;
        const descendants = id => [id, ...(fixture.lesson.groups.find(g => g.id === id)?.children ?? []).flatMap(descendants)];
        const subjects = new Set(focus.flatMap(descendants));
        const file = `${width}x${height}-${theme}-step-${step.id}-frame-${index + 1}.png`;
        await page.screenshot({ path: `${process.env.OUT}/${file}` });
        rows.push({ step: step.id, goal: step.narration, declaredFocus: step.focus, frame: index + 1, count, width, height, theme, file, ...screen });
        assert.ok(screen.visible.some(e => e.opacity === 100 && subjects.has(e.id) && screen.highlighted.includes(e.id)), `${width}/${theme} step ${step.id}/${index + 1}: readable highlighted teaching subject`);
      }
      console.log(`PASS ${width}x${height} ${theme} step ${step.id}: ${count} stable scenes`);
    }
    await scope.closePage(page);
  }
  assert.deepEqual(scope.errors, []);
} finally {
  await writeFile(`${process.env.OUT}/overview-records.json`, JSON.stringify({ sha256: createHash('sha256').update(raw).digest('hex'), browser: 'Playwright Chromium, simulated desktop/iPad viewport', rows }, null, 2) + '\n');
  await scope.close(); await harness.close();
}
