import { openCourseToc, revealTocPoint, cameraSettled, frameStatus } from '../helpers.mjs';
import assert from 'node:assert/strict';
import { stepDiagram } from '../../../src/lib/lesson.mjs';

export const name = 'steps-keys';
export const tier = 'fast';
export async function run(h) {
  const page = await h.openPage();
  let chapters = h.fixture.lesson.steps;
  const points = chapter => (chapter.points || []).filter(point => point.role !== 'overview');
  assert.ok(chapters.length >= 5, 'fixture 需要至少五章');
  assert.ok(points(chapters[0]).length >= 3 && points(chapters[1]).length >= 2,
    'fixture 前两章需要多个子要点');

  const check = async (chapterIndex, point, reason) => {
    const chapter = chapters[chapterIndex];
    const pointIndex = point ? points(chapter).findIndex(item => item.id === point.id) : -1;
    const overview = !!point && pointIndex < 0;
    const tag = overview ? `${chapter.id} · 模块图位置` : point ? `${chapter.id}.${pointIndex + 1}` : `${chapter.id}`;
    const title = point?.title ?? chapter.title;
    await page.waitForFunction(({ step, pointId, overview, tag, title }) => {
      const card = document.querySelector('.dl-pr-card');
      return card && Number(card.dataset.step) === step && card.dataset.point === (pointId ?? '')
        && card.dataset.tag === tag && card.querySelector('.dl-pr-title').getAttribute('title') === title;
    }, { step: chapter.id, pointId: point?.id ?? null, overview, tag, title }, { timeout: 5000 })
      .catch(error => { throw new Error(`方向键未到预期位置 ${tag}（${reason}）`, { cause: error }); });
  };
  const onDiagram = (chapterIndex, point) => page.waitForFunction(id => window.__dlDiag?.current === id,
    stepDiagram(h.fixture.lesson, chapters[chapterIndex], point), { timeout: 5000 });
  const press = async (key, chapterIndex, point, reason) => {
    await page.keyboard.press(key);
    await check(chapterIndex, point, reason);
  };
  const stay = async (key, chapterIndex, point, reason) => {
    await page.keyboard.press(key);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await check(chapterIndex, point, reason);
  };
  const select = async (chapterIndex, point) => {
    const chapter = chapters[chapterIndex];
    
    const selector = point
      ? `${point.role === 'overview' ? '.dl-toc-ov' : '.dl-toc-row'}[data-step="${chapter.id}"][data-point=${JSON.stringify(point.id)}]`
      : `.dl-toc-row[data-step="${chapter.id}"]:not(.dl-toc-sub)`;
    await openCourseToc(page);
    if (point && point.role !== 'overview') await revealTocPoint(page, point.id);
    await page.locator(selector).click();
    await page.evaluate(() => document.activeElement?.blur());
    await check(chapterIndex, point, '目录选择');
  };

  await cameraSettled(page);
  await page.evaluate(() => {
    window.__chapterKeysCamera = [];
    const start = performance.now();
    const sample = now => {
      const s = window.__dlApi.getAppState();
      window.__chapterKeysCamera.push(`${s.scrollX.toFixed(3)}|${s.scrollY.toFixed(3)}|${Number(s.zoom.value).toFixed(4)}`);
      if (now - start < 2000) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  // 2026-11-11（作者）：←/→ 固定切大步（落到该步第一个子点），↑/↓ 只在本步子点间走，到头停住。
  await press('ArrowDown', 0, points(chapters[0])[0], '概览向下进入第一个子要点');
  await page.waitForFunction(() => new Set(window.__chapterKeysCamera).size >= 3, null, { timeout: 5000 });
  await press('ArrowRight', 1, points(chapters[1])[0], '向右换到下一步第一个子要点');
  await press('ArrowDown', 1, points(chapters[1])[1], '向下同步下一个子要点');
  await press('ArrowUp', 1, points(chapters[1])[0], '向上同步上一个子要点');
  await stay('ArrowUp', 1, points(chapters[1])[0], '本步第一个子要点向上不跨步');
  await press('ArrowLeft', 0, points(chapters[0])[0], '向左回到上一步第一个子要点');
  await stay('ArrowLeft', 0, points(chapters[0])[0], '第一步向左不能循环');
  await press('ArrowDown', 0, points(chapters[0])[1], '向下进入同步下一项');
  await press('ArrowRight', 1, points(chapters[1])[0], '从步内直接跳到下一步首个子要点');
  await press('ArrowLeft', 0, points(chapters[0])[0], '从别的子点向左也落到上一步首个子要点');

  await select(0, points(chapters[0]).at(-1));
  await stay('ArrowDown', 0, points(chapters[0]).at(-1), '步末向下不能跨步');
  assert.equal(await page.getByRole('button',{name:'下一个子点',exact:true}).count(),0,'讲解卡不再放下一个子点按钮');
  await select(1,points(chapters[1])[0]);
  await stay('ArrowUp', 1, points(chapters[1])[0], '步首向上不能跨步');
  assert.equal(await page.getByRole('button',{name:'上一个子点',exact:true}).count(),0,'讲解卡不再放上一个子点按钮');
  // #72 splits the large chapter-end focus. Check the actual first handoff
  // segment, including its routed edges, instead of centering the whole group.
  await select(2, points(chapters[2])[0]);
  await stay('ArrowUp', 2, points(chapters[2])[0], '第三步首向上停住');
  await select(1, points(chapters[1]).at(-1));
  const cameraPoint = points(chapters[1]).at(-1);
  const handoffs = h.fixture.lesson.edges.filter(edge => cameraPoint.focus.includes(edge.id));
  assert.equal(handoffs.length, 2, 'fixture 章末第一段包含两条连续交接');
  const ids = [...new Set(handoffs.flatMap(edge => [edge.from, edge.id, edge.to]))];
  await cameraSettled(page);
  assert.match((await frameStatus(page)), /^取景 1\/[2-9]\d*$/, '跨章进入子点从第一段开始');
  const projection = await page.evaluate(ids => {
    const state = window.__dlApi.getAppState(), zoom = Number(state.zoom.value);
    const targets = window.__dlApi.getSceneElements().filter(item => !item.isDeleted
      && !item.customData?.dlDecor && !item.customData?.dlModuleChip
      && (ids.includes(item.id) || ids.includes(item.containerId) || ids.includes(item.customData?.dlOwner)));
    const i = window.__dlViewInsets;
    const safe = {left:28+i.left,right:state.width-i.right-28,top:Math.max(84,i.top),bottom:state.height-Math.max(28,i.bottom)};
    const points = targets.flatMap(item => (item.points || [[0,0],[item.width,item.height]])
      .map(([x,y]) => [(item.x+x+state.scrollX)*zoom,(item.y+y+state.scrollY)*zoom]));
    const labels = targets.filter(item => item.type==='text' && item.containerId && !item.customData?.dlCodeName);
    const bounds = {left:Math.min(...points.map(p=>p[0])),right:Math.max(...points.map(p=>p[0])),
      top:Math.min(...points.map(p=>p[1])),bottom:Math.max(...points.map(p=>p[1]))};
    return {safe,bounds,ids:targets.map(item=>item.id),labelPx:labels.map(item=>item.fontSize*zoom)};
  }, ids);
  assert.ok(ids.every(id=>projection.ids.includes(id)), '跨章后第一段不能丢交接或两端节点');
  assert.ok(projection.labelPx.length>=3 && projection.labelPx.every(px=>px>=12-1e-6), '跨章后节点标签至少12 CSS px');
  const {bounds,safe}=projection;
  assert.ok(bounds.left>=safe.left-1 && bounds.right<=safe.right+1 && bounds.top>=safe.top-1 && bounds.bottom<=safe.bottom+1,
    '跨章后第一段节点、连线及标签均完整进入安全区');
  assert.ok(Math.abs((bounds.left+bounds.right-safe.left-safe.right)/2)<20
    && Math.abs((bounds.top+bounds.bottom-safe.top-safe.bottom)/2)<20, '跨章后镜头应居中于当前交接段');

  // 2026-11-10 批次 1：讲解跟着图走，每次导航后停在该讲解的图上。
  await select(2, points(chapters[2]).at(-1));
  await onDiagram(2, points(chapters[2]).at(-1));
  await stay('ArrowDown', 2, points(chapters[2]).at(-1), '步末向下停住');
  await select(3, points(chapters[3])[0]);
  await onDiagram(3, points(chapters[3])[0]);
  await stay('ArrowUp', 3, points(chapters[3])[0], '步首向上停住');
  await select(2, points(chapters[2]).at(-1));
  await onDiagram(2, points(chapters[2]).at(-1));
  await press('ArrowRight', 3, points(chapters[3])[0], '向右进入下一步');
  await onDiagram(3, points(chapters[3])[0]);
  await press('ArrowLeft', 2, points(chapters[2])[0], '向左进入上一步');
  await onDiagram(2, points(chapters[2])[0]);
  await press('ArrowRight', 3, points(chapters[3])[0], '重新进入第四步');
  // Reopening the popup directory reveals the active item, then dismissal restores canvas navigation.
  await openCourseToc(page);
  await page.waitForFunction(() => {
    const box = document.querySelector('.dl-toc-list'), row = document.querySelector('.dl-toc-row.on');
    if (!box || !row) return false;
    const bounds = box.getBoundingClientRect(), current = row.getBoundingClientRect();
    return current.top >= bounds.top - 1 && current.bottom <= bounds.bottom + 1;
  });
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.activeElement?.blur());

  await select(3, points(chapters[3]).at(-1));
  await stay('ArrowDown', 3, points(chapters[3]).at(-1), '步末向下不能进入模块图或下一步');
  await select(4, points(chapters[4])[0]);
  await stay('ArrowUp', 4, points(chapters[4])[0], '步首向上不能进入模块图或上一步');
  // 2026-11-10：目录不再列「模块图」入口，概览点只在讲解里作为普通子点按钮出现。

  const last = chapters.length - 1;
  await select(last, points(chapters[last]).at(-1));
  await stay('ArrowDown', last, points(chapters[last]).at(-1), '最后一个子要点不能向下循环');
  await stay('ArrowRight', last, points(chapters[last]).at(-1), '最后一步不能向右循环');
  await press('ArrowLeft', last-1, points(chapters[last-1])[0], '最后一步向左回到前一步');
  await press('ArrowRight', last, points(chapters[last])[0], '最后一步仍可从前一步进入');

  // 取景选择框已删除（2026-11-10）；聚焦取景链接时方向键照常切换，见 ui-simplify。
  await select(1, points(chapters[1])[1]);
  await page.evaluate(() => {
    const area = document.createElement('div');
    area.id = 'chapter-keys-inputs';
    area.innerHTML = '<input id="key-input" value="abcdef"><textarea id="key-textarea">abc\ndef</textarea>'
      + '<div id="key-editable" contenteditable="true">abc<span>def</span></div>'
      + '<select id="key-select"><option>one</option><option>two</option></select>';
    document.body.append(area);
    window.__chapterKeysEvents = [];
    area.addEventListener('keydown', event => window.__chapterKeysEvents.push({
      target: event.target.id, key: event.key, defaultPrevented: event.defaultPrevented,
    }));
  });
  const controls = ['key-input', 'key-textarea', 'key-editable', 'key-select'];
  const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  for (const control of controls) {
    await page.locator(`#${control}`).focus();
    for (const key of keys) await page.keyboard.press(key);
  }
  assert.deepEqual(await page.evaluate(() => window.__chapterKeysEvents),
    controls.flatMap(target => keys.map(key => ({ target, key, defaultPrevented: false }))),
    '聚焦输入控件时方向键应正常传递，不能阻止默认操作');
  await check(1, points(chapters[1])[1], '输入控件中的方向键不能切换子要点');
  await page.evaluate(() => document.querySelector('#chapter-keys-inputs').remove());

  // 旧课程允许章节没有普通子要点，模块图入口也不能当作普通子要点。
  const overview = chapters[3].points.find(point => point.role === 'overview');
  const sparse = structuredClone(h.fixture);
  delete sparse.lesson.steps[1].points;
  sparse.lesson.steps[2].points = [{ ...overview, role: undefined, title: '在模块图里的位置' }];
  await page.route('**/api/session/current', route => route.fulfill({ json: sparse }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__dlApi?.getSceneElements().length > 0
    && document.querySelector('.dl-pr-card[data-step="1"]')
    && !document.querySelector('.dl-toc-row[data-step="2"][data-point]'), null, { timeout: 30000 });
  chapters = sparse.lesson.steps;
  await press('ArrowDown', 0, points(chapters[0])[0], '空章节课程进入首项');
  await press('ArrowRight', 1, null, '向右进入没有子要点的步');
  await press('ArrowRight', 2, null, '向右进入只有模块图入口的步');
  await press('ArrowRight', 3, points(chapters[3])[0], '从空步向右进入下一步首项');
  await press('ArrowLeft', 2, null, '向左进入只有模块图入口的步');
  await press('ArrowLeft', 1, null, '向左进入没有子要点的步');
  await press('ArrowLeft', 0, points(chapters[0])[0], '从空步向左进入上一步首项');
  await select(0, points(chapters[0]).at(-1));
  await stay('ArrowDown', 0, points(chapters[0]).at(-1), '步末向下不能跳进空步');
  await select(3, points(chapters[3])[0]);
  await stay('ArrowUp', 3, points(chapters[3])[0], '步首向上不能跳进空步');
  await press('ArrowLeft', 2, null, '向左重新进入只有模块图入口的步');
  await stay('ArrowDown', 2, null, '只有模块入口的步向下停住');
  await stay('ArrowUp', 2, null, '只有模块入口的步向上停住');
  await press('ArrowLeft', 1, null, '向左重新进入空步');
  await stay('ArrowDown', 1, null, '空步向下停住');
  assert.equal(await page.getByRole('button', {name:'下一个子点',exact:true}).count(),0,'没有子点的步也不再放子点按钮');
  await h.closePage(page);
}
