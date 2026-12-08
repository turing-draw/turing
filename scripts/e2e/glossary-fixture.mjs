import { openCourseToc, waitNarration } from './helpers.mjs';
import { readFile } from 'node:fs/promises';

// 在测试回放中叠加术语；源课程和线上会话不改动。
export async function glossaryFixture(base, { long = false } = {}) {
  const values = JSON.parse(await readFile(new URL('../fixtures/glossary.json', import.meta.url), 'utf8'));
  const fixture = structuredClone(base);
  fixture.lesson.glossary = values.glossary;
  fixture.lesson.steps[0].narration = long ? values.longNarration : values.narration;
  fixture.lesson.steps[0].points[0].text = values.pointText;
  return fixture;
}

export async function showFirstNarration(page, compact, touch = false) {
  const click = locator => touch ? locator.tap() : locator.click();
  await openCourseToc(page);
  await click(page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)'));
  await waitNarration(page);
  await page.locator('.dl-pop-body .dl-term-link[data-term-id="spawn"]').waitFor({ state: 'visible' });
}
