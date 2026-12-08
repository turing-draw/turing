import { openCourseToc, waitNarration } from './e2e/helpers.mjs';
// 对比同一张卡；SOURCE 和 AFTER 都是只读快照，不写入后端会话。
import { readFile } from 'node:fs/promises';
import { createHarness } from './e2e/harness.mjs';
import { cameraSettled } from './e2e/helpers.mjs';

const [variant, output] = process.argv.slice(2);
if (!['before', 'after'].includes(variant) || !output || !process.env.SOURCE)
  throw new Error('用法：SOURCE=<只读响应 JSON> [AFTER=<改写 JSON>] node scripts/shots-ch1-copy.mjs before|after <截图路径>');
const fixture = JSON.parse(await readFile(process.env.SOURCE, 'utf8'));
if (variant === 'after') {
  if (!process.env.AFTER) throw new Error('after 需要 AFTER=<改写 JSON>');
  const rewrite = JSON.parse(await readFile(process.env.AFTER, 'utf8'));
  fixture.lesson.steps = rewrite.lesson.steps;
  fixture.steps = rewrite.lesson.steps;
}
const harness = await createHarness({ dist: process.env.DIST || 'dist' });
const scope = harness.forSpec(`chapter-copy-${variant}`);
try {
  const page = await scope.openPage({ fixture, viewport: { width: 1440, height: 900 }, dpr: 1 });
  await openCourseToc(page);
  await page.locator('.dl-toc-row[data-step="1"][data-point="p1_split"]').click();
  await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.tag.trim() === '1.1');
  await waitNarration(page);
  await cameraSettled(page);
  await page.locator('.dl-pr-body').evaluate(el => { el.scrollTop = 0; });
  await page.screenshot({ path: output });
  if (scope.errors.length) throw new Error(scope.errors.join('\n'));
  console.log(`截图 ${output}，卡片 ${await page.locator('.dl-pr-card').getAttribute('data-tag')}`);
} finally {
  await scope.close();
  await harness.close();
}
