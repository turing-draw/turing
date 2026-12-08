import { openCourseToc, waitNarration, cameraSettled } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

export const name = 'chapter-navigation';
export const tier = 'fast';
const source = JSON.parse(await readFile('scripts/fixtures/code-names-lesson.json', 'utf8'));
const longTitle = '完整子点标题：纸卡经过登记工位、传送篮和折叠工位后送入验收台';
const longCode = 'WorkshopDispatch.process_all_card_orders_waiting_for_delivery';
const tag = (page, value) => page.waitForFunction(value => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? '').trim() === value, value, { timeout:8000 }).catch(async error => {
  throw new Error(`导航未到预期位置 ${value}，当前 ${(await page.evaluate(() => (document.querySelector('.dl-pop .dl-pop-tag')?.textContent ?? document.querySelector('.dl-pr-card')?.dataset.tag ?? ''))).trim()}`, { cause:error });
});
async function shot(page, name) {
  if (!process.env.CH1_UI_OUT) return;
  await mkdir(process.env.CH1_UI_OUT, { recursive: true });
  await page.screenshot({ path: resolve(process.env.CH1_UI_OUT, `${name}.png`) });
}
export async function run(h) {
  for (const [name, width, height, theme] of [
    ['desktop-light',1440,900,'light'], ['ipad-wide-dark',1024,768,'dark'], ['ipad-tall-light',820,1180,'light'],
  ]) {
    const fixture = structuredClone(source);
    fixture.test = true;
    fixture.lesson.diagrams[0].kind = "detail";
    fixture.sessionId = 'chapter-ui-fixture';
    fixture.updatedAt = '2099-01-01T00:00:00.000Z';
    fixture.lesson.nodes.find(item => item.id === 'station_037').refs[0].code = longCode;
    const step = fixture.lesson.steps[0];
    step.analysis = '**整步分析**。';
    step.points = Array.from({ length: 7 }, (_, i) => ({
      id: `p${i}`, title: longTitle + ` · ${i + 1}`, focus: ['station_037', 'link_146'],
      text: '通过**[工单传送篮](node:link_146)**交接。再开一个**[待办登记工位](node:station_037)**，等待结束。',
      more: `**分析结论 ${i + 1}**：这里保留源码取舍说明。`,
    }));
    delete fixture.layouts;
    const page = await h.openPage({ fixture, viewport:{width,height}, theme });
    await openCourseToc(page);
    const row = page.locator('.dl-toc-sub[data-step="1"][data-point="p3"]');
    await row.scrollIntoViewIfNeeded();
    const geometry = await row.locator('.dl-toc-text').evaluate(el => ({width:el.clientWidth,scrollWidth:el.scrollWidth,height:el.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(el).lineHeight)}));
    assert.ok(geometry.scrollWidth <= geometry.width + 1 && geometry.height > geometry.lineHeight * 1.4, '子点长标题须完整换行');
    await shot(page, `${name}-toc`);
    await row.click(); await tag(page,'1.4');
    assert.equal(await page.getByRole('navigation',{name:'子点导航'}).count(),0,'讲解卡不再放子点导航按钮');
    assert.equal(await page.locator('.dl-pr-count').innerText(),'第 1 步 · 子点 4/7','进度显示当前子点');
    assert.equal(await page.getByRole('button',{name:'下一个子点',exact:true}).count(),0,'讲解卡不再放下一个子点按钮');
    assert.equal(await page.getByRole('button',{name:'下一大步',exact:true}).count(),0,'顶部不再重复大步箭头');
    await page.locator('.canvas-wrap').focus();
    await page.keyboard.press('ArrowUp'); await tag(page,'1.3');
    await page.keyboard.press('ArrowDown'); await tag(page,'1.4');
    await waitNarration(page);
    const body=page.locator('.dl-pr-body');
    assert.ok(!(await body.innerText()).includes('**'),'正文不得露出 Markdown 星号');
    assert.equal(await body.locator('.dl-pr-sec.on strong a.dl-link').count(),2,'中文邻接的强调链接须解析为 strong');
    await cameraSettled(page);
    const before=await page.evaluate(()=>{const s=window.__dlApi.getAppState();return [s.scrollX,s.scrollY,s.zoom.value]});
    // 分析默认可见、在正文滚动区内、没有开关（11-11）；原位更新不移动镜头。
    const analysis=page.locator('.dl-pr-card .dl-pop-body');
    assert.equal(await analysis.isVisible(),true,'分析默认可见');
    assert.equal(await analysis.evaluate(el=>!!el.closest('.dl-pr-body')),true,'分析在正文滚动区内');
    assert.equal(await page.locator('.dl-pr-card details, .dl-pr-card summary').count(),0,'分析没有开关');
    fixture.lesson.steps[0].points[3].more='**更新分析**原位显示。';
    fixture.updatedAt='2099-01-01T00:00:01.000Z';
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(()=>document.querySelector('.dl-pr-card .dl-pop-body')?.textContent.includes('更新分析'),null,{timeout:12000});
    assert.deepEqual(await page.evaluate(()=>{const s=window.__dlApi.getAppState();return [s.scrollX,s.scrollY,s.zoom.value]}),before,'分析原位更新不移动镜头');
    await page.locator('.canvas-wrap').focus(); await page.keyboard.press('ArrowDown'); await tag(page,'1.5');
    await waitNarration(page);
    assert.equal(await page.locator('.dl-pr-card details, .dl-pr-card summary').count(),0,'换子点后也没有分析开关');
    await shot(page,`${name}-point`);
    // 2026-11-10 17:35：源码功能已删除，子点里不再有源码入口。
    assert.equal(await page.locator('.dl-point-sources, .dl-source-card, [aria-label="源码引用"]').count(),0,'子点不再有源码入口');
    await page.locator('.canvas-wrap').focus();
    await page.keyboard.press('ArrowDown'); await tag(page,'1.6');
    await page.keyboard.press('ArrowDown'); await tag(page,'1.7');
    await page.keyboard.press('ArrowDown'); await tag(page,'1.7');
    await openCourseToc(page);await page.locator('.dl-toc-row[data-step="2"]:not(.dl-toc-sub)').click(); await tag(page,'2');
    await openCourseToc(page);await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click(); await tag(page,'1');
    assert.equal(await page.locator('.dl-demo').count(),0,'演示按钮已删除');
    await page.locator('.canvas-wrap').focus();
    await page.keyboard.press('ArrowDown'); await tag(page,'1.1');
    await page.keyboard.press('ArrowUp'); await tag(page,'1.1');
    await openCourseToc(page);await page.locator('.dl-toc-row[data-step="1"]:not(.dl-toc-sub)').click(); await tag(page,'1');
    await h.closePage(page);
  }
}
