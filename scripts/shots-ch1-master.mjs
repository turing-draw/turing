import { openCourseToc, waitNarration } from './e2e/helpers.mjs';
// After build:cloud, run this script against local dist. Requests are mocked from
// the final checked-in lesson; no backend, external page, or KV write is used.
import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sessionResponseWithLayouts } from '../server/session-response.mjs';
import { createHarness } from './e2e/harness.mjs';
import { cameraSettled } from './e2e/helpers.mjs';

export async function captureChapter(harness) {
  const folder = resolve(process.env.CONTENT_DIR || 'content/sessions');
  const files = process.env.SESSION ? [resolve(process.env.SESSION)] : (await readdir(folder)).filter(name => name.endsWith('.json')).map(name => resolve(folder, name));
  if (files.length !== 1) throw Error('请用 SESSION 指定本批课程 JSON；默认 content/sessions 必须只有一份课程。');
  const data = JSON.parse(await readFile(files[0], 'utf8'));
  const fixture = { ...await sessionResponseWithLayouts(data), test: true };
  assert.ok(fixture.lesson && fixture.sessionId, '课程需包含 lesson 和 sessionId');
  assert.equal(fixture.lessonError, null, '最终 lesson 应通过接口校验');
  assert.deepEqual(fixture.linkErrors, [], '最终 lesson 的链接需有效');
  const out = resolve(process.env.CH1_MASTER_OUT || 'review/ch1-master');
  await mkdir(out, { recursive: true });
  const evidence = { sessionId: fixture.sessionId, updatedAt: fixture.updatedAt, screenshots: [] };
  const scope = harness.forSpec('chapter-master-shots');
  try {
    for (const [device, width, height] of [['desktop',1440,900],['ipad',1024,1366]]) for (const theme of ['light','dark']) {
      const page = await scope.openPage({ fixture, viewport:{width,height}, theme, touch:device === 'ipad' });
      const shot = async name => {
        await cameraSettled(page);
        const filename = `${device}-${theme}-${name}.png`;
        await page.screenshot({ path: resolve(out, filename) });
        evidence.screenshots.push(filename);
      };
      await openCourseToc(page);
      await shot('toc');
      const first=fixture.lesson.steps[0];
      const points=(first.points || []).filter(point => point.role !== 'overview');
      assert.ok(points.length >= 4, '第一章截图需要至少四个普通子点');
      await page.locator(`.dl-toc-sub[data-step="${first.id}"][data-point="${points[2].id}"]`).click();
      await shot('point-1-3');
      await page.getByRole('button',{name:'下一步',exact:true}).click();
      assert.equal(await page.locator('.dl-pr-card').getAttribute('data-tag'), `${first.id}.4`, '下一子点不能跳到下一大步');
      await shot('point-1-4');
      await page.keyboard.press('ArrowDown');
      await shot('next-major');
      const markdownStep=fixture.lesson.steps.find(step=>step.id===5);
      const markdownPoint=markdownStep?.points?.find(point=>point.role!=='overview');
      if (markdownPoint) {
        await openCourseToc(page);
        await page.locator(`.dl-toc-sub[data-step="5"][data-point="${markdownPoint.id}"]`).click();
        await waitNarration(page);
        assert.ok(!(await page.locator('.dl-pr-body').innerText()).includes('**'), '5.1 不能露出 Markdown 星号');
        await shot('markdown-5-1');
      }
      for (const diagram of fixture.lesson.diagrams || []) {
        const close=page.getByRole('button',{name:'关闭讲解',exact:true});
        if (await close.isVisible()) await close.click();
        await page.locator(`.dl-diagram-tab[data-diagram="${diagram.id}"]`).click();
        await page.waitForFunction(id=>window.__dlDiag.current===id, diagram.id);
        await shot(`diagram-${diagram.id}`);
      }
      await scope.closePage(page);
    }
    assert.deepEqual(scope.errors, [], '浏览器不能报错');
    await writeFile(resolve(out,'evidence.json'), JSON.stringify(evidence,null,2)+'\n');
    console.log(`PASS chapter-master: ${evidence.screenshots.length} 张截图；${out}`);
  } finally { await scope.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.env.TURING_CLOUD_SYNC = '0';
  const harness=await createHarness();
  try { await captureChapter(harness); } finally { await harness.close(); }
}
