// Read-only screenshot/recording replay. No backend, publishing or KV writes.
// DIST=dist OUT=/.../shots [FIXTURE=/path/to/session.json] [URL=http://127.0.0.1:5297] node scripts/shots-popup-reader.mjs
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHarness } from './e2e/harness.mjs';
import { cameraSettled, canvasPoint, pointerClick, waitNarration, openCourseToc } from './e2e/helpers.mjs';
import { glossaryFixture, showFirstNarration } from './e2e/glossary-fixture.mjs';
import { sessionResponseWithLayouts } from '../server/session-response.mjs';
import { toDiskSession } from './sync-content.mjs';

const out = resolve(process.env.OUT || join(process.env.CX_BATCH_DIR || '/tmp/popup-final', 'shots'));
await mkdir(out, { recursive: true });
const raw = JSON.parse(await readFile(process.env.FIXTURE || 'scripts/fixtures/authored-course.json', 'utf8'));
const fixture = { ...await sessionResponseWithLayouts(toDiskSession(raw, raw.sessionId)), test: true };
assert.equal(fixture.lessonError, null);
process.env.PORT ||= '5297';
const h = await createHarness({ dist: process.env.DIST || 'dist', ...(process.env.URL ? { base: process.env.URL } : {}) });
const scope = h.forSpec('popup-final-evidence');
const manifest = { run_id: process.env.CX_RUN_ID, baseline: '20e4129cf376fb21883f1e0d0b53d931e3518df7', sessionId: fixture.sessionId, updatedAt: fixture.updatedAt, screenshots: [], video: null,
  limitations: ['Chromium desktop/iPad simulation; not real iPad Safari', 'Term comparison adds only the existing synthetic glossary fixture to the read-only replay'] };
async function shot(page, file) {
  await cameraSettled(page);
  await page.waitForFunction(() => [...document.querySelectorAll('.dl-pr-card,.dl-term-popover')].every(el => el.getAnimations().every(a => a.playState !== 'running')));
  await page.screenshot({ path: join(out, file) }); manifest.screenshots.push(file);
}
async function visibleNode(page) {
  const ids = fixture.lesson.nodes.map(n => n.id);
  const id = await page.evaluate(ids => {
    const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
    const candidates = api.getSceneElements().filter(e => ids.includes(e.id) && !e.isDeleted).sort((a, b) => b.strokeWidth - a.strokeWidth);
    for (const e of candidates) {
      const x = (e.x + e.width / 2 + s.scrollX) * z + s.offsetLeft, y = (e.y + e.height / 2 + s.scrollY) * z + s.offsetTop;
      if (x < 20 || x > innerWidth - 20 || y < 80 || y > innerHeight - 90) continue;
      if (document.elementFromPoint(x, y)?.tagName === 'CANVAS' && window.__dlPick.sceneHit(x, y) === e.id) return e.id;
    }
    return null;
  }, ids);
  assert.ok(id, '当前图应有可点击节点');
  return id;
}
try {
  for (const [device, viewport, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1180, height: 820 }, true]]) {
    const page = await scope.openPage({ fixture, viewport, touch });
    await shot(page, `${device}-open.png`);
    await page.keyboard.press('ArrowRight'); await shot(page, `${device}-step-changed.png`);
    const id = await visibleNode(page);
    await pointerClick(page, await canvasPoint(page, id), touch); await shot(page, `${device}-node.png`);
    await waitNarration(page); await shot(page, `${device}-expanded.png`);
    await openCourseToc(page); await shot(page, `${device}-toc.png`);
    await page.keyboard.press('Escape');
    const settings = page.getByRole('button', { name: '设置', exact: true });
    if (touch) await settings.tap(); else await settings.click();
    await shot(page, `${device}-settings.png`);
    await page.getByRole('radio', { name: '暗色', exact: true }).click(); await shot(page, `${device}-dark-menu.png`);
    await page.keyboard.press('Escape'); await shot(page, `${device}-dark.png`);
    const blank = await canvasPoint(page);
    await page.mouse.move(blank.x, blank.y); await page.mouse.down();
    await page.mouse.move(blank.x + 140, blank.y + 70, { steps: 12 }); await page.mouse.up();
    await shot(page, `${device}-dragged.png`);
    await scope.closePage(page);
  }
  const compare = await scope.openPage({ viewport: { width: 1440, height: 900 }, fixture: await glossaryFixture(fixture) });
  await showFirstNarration(compare, false);
  await compare.locator('.dl-pr-body .dl-term-link[data-term-id="spawn"]').click();
  await shot(compare, 'compare-term-vs-reader.png'); await scope.closePage(compare);

  const started = Date.now();
  const videoPage = await scope.openPage({ fixture, viewport: { width: 1440, height: 900 }, recordVideo: { dir: join(out, 'recordings'), size: { width: 1440, height: 900 } } });
  const video = videoPage.video();
  await cameraSettled(videoPage); await videoPage.waitForTimeout(1200);
  await videoPage.keyboard.press('ArrowRight'); await cameraSettled(videoPage); await videoPage.waitForTimeout(1000);
  await pointerClick(videoPage, await canvasPoint(videoPage, await visibleNode(videoPage))); await cameraSettled(videoPage);
  await waitNarration(videoPage); await videoPage.waitForTimeout(1600);
  await openCourseToc(videoPage); await videoPage.waitForTimeout(1400); await videoPage.keyboard.press('Escape');
  await videoPage.getByRole('button', { name: '设置', exact: true }).click(); await videoPage.waitForTimeout(700);
  await videoPage.getByRole('radio', { name: '暗色', exact: true }).click(); await videoPage.waitForTimeout(900);
  await videoPage.keyboard.press('Escape'); await videoPage.waitForTimeout(400);
  const blank = await canvasPoint(videoPage);
  await videoPage.mouse.move(blank.x, blank.y); await videoPage.mouse.down();
  await videoPage.mouse.move(blank.x + 120, blank.y + 60, { steps: 20 }); await videoPage.mouse.up();
  await videoPage.waitForTimeout(Math.max(200, 15500 - (Date.now() - started)));
  await scope.closePage(videoPage);
  const input = await video.path(), target = join(out, 'popup-reader-demo.mp4');
  const result = spawnSync('ffmpeg', ['-y', '-i', input, '-t', '15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', target], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr?.slice(-1200)); manifest.video = 'popup-reader-demo.mp4';
  assert.deepEqual(scope.errors, [], '截图/录屏浏览器无报错');
} finally {
  await h.close();
  await writeFile(join(out, 'evidence.json'), JSON.stringify(manifest, null, 2) + '\n');
}
console.log(`Popup evidence: ${manifest.screenshots.length} screenshots, ${manifest.video || 'no video'} in ${out}`);
