import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { assertLastPointAim, measure } from './e2e/specs/deck-card-aim.mjs';
import { specFailure } from './e2e/specs.mjs';
import geometry from './fixtures/deck-geometry-cx673.json' with { type: 'json' };
import cx673 from './fixtures/release-gate-cx673.json' with { type: 'json' };
import { classifyReleaseResults, writeReleaseReport } from './lib/release-gate.mjs';

const scopedPolicy = {
  id: 'desktop-priority-20261120',
  authorization: 'Jellow，2026-11-20 22:55 UTC+8：「按电脑优先调整本次发布标准，电脑测试必须通过，iPad 已知失败保留记录但不阻塞发布，然后上线。」',
  knownFailure: {
    spec: 'deck-card-aim',
    viewport: 'ipad 1180×820',
    point: 'point_02_07',
    box: 'station_011',
    messagePrefix: 'ipad: 7/7 高亮框 station_011 在画面里且不在卡片下',
    errorName: 'AssertionError',
    errorCode: 'ERR_ASSERTION',
    failureKind: 'test-failure',
  },
  restore: 'iPad 横屏讲解卡布局修复并通过电脑与 iPad 验收后，移除此项豁免，恢复 required。',
};

const [known, dragPass] = cx673.results;
const message = 'ipad: 7/7 高亮框 station_011 在画面里且不在卡片下';
const shiftedBox = { id: 'station_011', r: { x: 520, y: 390, w: 201, h: 80 }, on: 0.98, under: 0.75 };
const withBox = box => `AssertionError [ERR_ASSERTION]: ${message}（${JSON.stringify(box)}）`;

// 在断言生产者之外列出合同，删除一个检查时，这里的期望不会随之缩短。
const expected = ['card', 'pointer', 'station_008', 'station_009', 'station_010', 'station_011', 'scrollable', 'secOffset'];
const allPass = () => expected.map(id => ({ id, status: 'pass' }));
function liveKnown(fields = {}) {
  const row = { ...known, ...fields };
  const { error, errorName, errorCode, failureKind } = row;
  const assertions = allPass().map(check => check.id === 'station_011'
    ? { ...check, status: 'fail', error, errorName, errorCode, failureKind } : check);
  return { ...row, assertions };
}

// cx673 的卡片和框来自实测；指针、初始卡位与滚动状态为本机受控输入。
const { x, y, width: w, height: h } = geometry.ipad.card;
const card = { x, y, w, h };
const anchor = geometry.ipad.observed.station_008.r;
function sample() {
  return { point: geometry.point, count: '7/7', card, box: geometry.ipad.observed, side: 'right',
    tail: anchor.y + anchor.h / 2 - y, scrollable: true, secPoint: geometry.point, secOffset: 0 };
}
function sampleRow(m, start = { card }, anchorId = 'station_008') {
  const name = 'deck-card-aim';
  try {
    return { name, ok: true, assertions: assertLastPointAim('ipad', m, start, anchorId) };
  } catch (error) {
    return { name, ok: false, ...specFailure(error) };
  }
}
function checkOutcomes(row, failedIds) {
  assert.deepEqual(row.assertions.map(({ id }) => id).sort(), [...expected].sort());
  for (const entry of row.assertions) assert.equal(entry.status, failedIds.includes(entry.id) ? 'fail' : 'pass', entry.id);
  assert.equal(row.ok, failedIds.length === 0);
  // Default production policy has no exemptions: any failure blocks release.
  assert.deepEqual(classifyReleaseResults([row]), { allowed: [], blocking: row.ok ? [] : [row], requiredGreen: row.ok });
  // Scoped override policy tests narrow known-failure matching.
  const gate = classifyReleaseResults([row], scopedPolicy);
  const allowed = failedIds.length === 1 && failedIds[0] === 'station_011';
  assert.deepEqual(gate, { allowed: allowed ? [row] : [], blocking: !row.ok && !allowed ? [row] : [], requiredGreen: row.ok || allowed });
}

// 06 的段首固定在正文顶部；只移动 .on 时，07 的实际位置不变。用规格本身的 DOM 回调采样。
function measureSections(cardPoint, activePoint, lastOffset, occluded) {
  const bodyTop = 100;
  const sections = [['point_02_06', 0], [geometry.point, lastOffset]].map(([point, offset]) => ({
    className: point === activePoint ? 'dl-pr-sec on' : 'dl-pr-sec', dataset: { point },
    getBoundingClientRect: () => ({ top: bodyTop + offset }),
  }));
  const body = { scrollHeight: 400, clientHeight: 200, getBoundingClientRect: () => ({ top: bodyTop }),
    querySelector: sel => sel === '.dl-pr-sec.on' ? sections.find(s => s.className === 'dl-pr-sec on') ?? null : null };
  const elements = Object.values(geometry.ipad.observed).map(({ id, r }) => ({
    id, x: id === 'station_011' && !occluded ? 80 : r.x, y: r.y, width: r.w, height: r.h,
  }));
  const nodes = {
    '.dl-pr-card': { dataset: { point: cardPoint, side: 'right' }, style: { getPropertyValue: () => String(sample().tail) },
      getBoundingClientRect: () => ({ left: x, top: y, width: w, height: h }), querySelector: sel => sel === '.dl-pr-body' ? body : null },
    '.canvas-wrap': { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1180, height: 820 }) },
    '.dl-pr-count': { textContent: '7/7' },
  };
  const document = { querySelector: sel => nodes[sel] ?? null };
  const window = { __dlDeckFocus: elements.map(e => e.id), __dlApi: { getSceneElements: () => elements,
    getAppState: () => ({ width: 1180, height: 820, scrollX: 0, scrollY: 0, zoom: { value: 1 } }) } };
  return measure({ evaluate: (fn, collect) => runInNewContext(`(${fn})(collect)`, { window, document, collect }) });
}

const previousPoint = 'point_02_06', lastPoint = 'point_02_07';
for (const [why, cardPoint, activePoint, lastOffset, readOffset, occluded, failed] of [
  ['07 偏 80px、.on 仍在 06 的 0px 处，且 011 遮挡', lastPoint, previousPoint, 80, 0, true, ['station_011', 'secOffset']],
  ['同一错段，四框全部可见', lastPoint, previousPoint, 80, 0, false, ['secOffset']],
  ['同一 80px 偏移，.on 回到 07', lastPoint, lastPoint, 80, 80, true, ['station_011', 'secOffset']],
  ['活动段对齐但卡片仍是 06', previousPoint, lastPoint, 0, 0, false, ['secOffset']],
  ['卡片与活动段相同但都停在 06', previousPoint, previousPoint, 80, 0, false, ['secOffset']],
  ['没有活动段', lastPoint, null, 0, null, false, ['secOffset']],
  ['卡片和活动段均为 07，+2px 且仅 011 遮挡', lastPoint, lastPoint, 2, 2, true, ['station_011']],
  ['卡片和活动段均为 07，−2px 且四框清晰', lastPoint, lastPoint, -2, -2, false, []],
]) {
  test(why, async () => {
    const m = await measureSections(cardPoint, activePoint, lastOffset, occluded);
    assert.equal(m.point, cardPoint);
    assert.equal(m.secOffset, readOffset);
    const row = sampleRow(m);
    assert.equal((await writeReleaseReport([row], {}, scopedPolicy)).requiredGreen, !failed.includes('secOffset'));
    assert.equal((await writeReleaseReport([row], {})).requiredGreen, failed.length === 0);
    checkOutcomes(row, failed);
    assert.equal(m.secPoint, activePoint);
  });
}

for (const [title, scrollable, secOffset, additional] of [
  ['仅 011 遮挡，段首在 2px 内', true, 2, []],
  ['011 遮挡且正文不可滚', false, 0, ['scrollable']],
  ['011 遮挡且段首偏 9px', true, 9, ['secOffset']],
  ['011 遮挡、正文不可滚且段首偏 9px', false, 9, ['scrollable', 'secOffset']],
  ...[null, NaN, Infinity, -Infinity, '0'].map(value => ['011 遮挡且段首为 ' + String(value), true, value, ['secOffset']]),
]) {
  test(title, () => {
    const read = new Set();
    const row = sampleRow({ ...sample(),
      get scrollable() { read.add('scrollable'); return scrollable; },
      get secOffset() { read.add('secOffset'); return secOffset; } });
    assert.deepEqual([...read], ['scrollable', 'secOffset']);
    checkOutcomes(row, ['station_011', ...additional]);
    assert.equal(row.error.split('\n')[0], known.error.split('\n')[0]);
    assert.equal(row.assertions.find(a => a.id === 'station_011').error, row.error);
  });
}

test('末点卡位或指针失败均阻塞，并收齐其余检查', () => {
  checkOutcomes(sampleRow(sample(), { card: { ...card, x: x + 3 } }), ['card', 'station_011']);
  checkOutcomes(sampleRow({ ...sample(), tail: 0 }), ['pointer', 'station_011']);
  checkOutcomes(sampleRow(sample(), { card }, 'missing-anchor'), ['pointer', 'station_011']);
});

test('更早的框失败仍会收齐 011 和段首', () => {
  const box = { ...geometry.ipad.observed, station_008: null };
  checkOutcomes(sampleRow({ ...sample(), box, secOffset: 9 }), ['pointer', 'station_008', 'station_011', 'secOffset']);
});

test('末点八项均为 PASS，卡位与段首的 2px 边界仍可通过', () => {
  const box = { ...geometry.ipad.observed, station_011: { ...geometry.ipad.observed.station_011, under: 0 } };
  checkOutcomes(sampleRow({ ...sample(), box, secOffset: -2 }, { card: { ...card, x: x + 2 } }), []);
});

for (const offset of [null, NaN, Infinity, -Infinity, '0']) {
  test('四框均可见时也拒绝段首 ' + String(offset), () => {
    const box = { ...geometry.ipad.observed, station_011: { ...geometry.ipad.observed.station_011, under: 0 } };
    assert.throws(() => assertLastPointAim('ipad', { ...sample(), box, secOffset: offset }, { card }, 'station_008'), /段首对齐正文顶/);
  });
}

const valid = liveKnown();
const omit = id => valid.assertions.filter(a => a.id !== id);
const replace = (id, fields) => valid.assertions.map(entry => entry.id === id ? { ...entry, ...fields } : entry);
for (const [why, assertions] of [
  ['缺字段', undefined], ['空值', null], ['非数组', {}], ['空数组', []],
  ['截首', valid.assertions.slice(1)], ['截尾', valid.assertions.slice(0, -1)], ['截掉指针', omit('pointer')],
  ['只剩 011', valid.assertions.filter(a => a.id === 'station_011')],
  ['重复 011 取代了首项', [valid.assertions.find(a => a.id === 'station_011'), ...valid.assertions.slice(1)]],
  ['额外重复', [...valid.assertions, valid.assertions[0]]], ['额外未知项', [...valid.assertions, { id: 'unknown', status: 'pass' }]],
  ['等长未知项', replace('card', { id: 'unknown' })], ['空条目', [null, ...valid.assertions.slice(1)]],
  ['没有 id', replace('card', { id: undefined })], ['没有状态', replace('card', { status: undefined })],
  ['尚未完成', replace('pointer', { status: 'pending' })],
  ['011 失败缺类型', replace('station_011', { errorName: undefined })],
  ['011 失败缺原文', replace('station_011', { error: '' })],
  ['011 收到未知错误', replace('station_011', { failureKind: 'browser-closed' })],
  ['PASS 仍附带错误', replace('card', { error: 'unexpected error' })],
]) {
  test('结构化记录' + why + ' 仍阻塞', () => {
    assert.equal(classifyReleaseResults([{ ...valid, assertions }], scopedPolicy).requiredGreen, false);
  });
}

test('外层 ok 必须与完整记录一致', () => {
  for (const row of [{ ...valid, ok: true }, { ...valid, assertions: allPass() },
    { name: known.name, ok: true }, { name: known.name, ok: true, assertions: allPass().slice(1) }]) {
    assert.equal(classifyReleaseResults([row], scopedPolicy).requiredGreen, false);
  }
});

test('完整记录也不能盖过外层超时或浏览器错误', () => {
  const passed = { name: known.name, ok: true, assertions: allPass() };
  for (const row of [{ ...valid, error: 'TimeoutError: waitForFunction' },
    { ...passed, browserErrors: ['pageerror'] }, { ...passed, error: 'Error: unexpected' }]) {
    assert.equal(classifyReleaseResults([row], scopedPolicy).requiredGreen, false);
  }
});

test('实时规格提前抛出同样 011 首错时阻塞', () => {
  assert.throws(() => assert.fail(`${message}（${JSON.stringify(geometry.ipad.observed.station_011)}）`), error => {
    const row = { name: known.name, ok: false, ...specFailure(error) };
    assert.equal(row.error.split('\n')[0], known.error.split('\n')[0]);
    assert.equal(classifyReleaseResults([row], scopedPolicy).requiredGreen, false);
    return true;
  });
});

test('旧 cx673 与缺少逐项状态的错误列表均不能放行，正式报告也阻塞', async t => {
  assert.deepEqual(classifyReleaseResults(cx673.results, scopedPolicy), { allowed: [], blocking: [known], requiredGreen: false });
  for (const collectedFailures of [[], [known], [known, known]]) {
    assert.equal(classifyReleaseResults([{ ...known, collectedFailures }], scopedPolicy).requiredGreen, false);
  }
  const dir = await mkdtemp(join(tmpdir(), 'release-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'results.json');
  assert.deepEqual(await writeReleaseReport(cx673.results, { E2E_RESULTS: file }), { requiredGreen: false, summary: '' });
  assert.equal(JSON.parse(await readFile(file, 'utf8')).releaseGate.requiredGreen, false);
});

test('混合失败在报告中保留同一条 FAIL、截图路径和两个原始栈', async t => {
  const row = { ...sampleRow({ ...sample(), scrollable: false }), screenshot: 'fail-deck-card-aim.png' };
  const dir = await mkdtemp(join(tmpdir(), 'release-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'results.json');
  assert.equal((await writeReleaseReport([row], { E2E_RESULTS: file })).requiredGreen, false);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved.results, [row]);
  assert.deepEqual(saved.releaseGate.blocking, [known.name]);
  assert.deepEqual(saved.releaseGate.allowed, []);
  const failures = row.assertions.filter(a => a.status === 'fail');
  assert.equal(failures.length, 2);
  assert.match(failures[1].error, /正文超出卡片/);
});

test('默认严格策略下 011 遮挡也阻塞，仅显式豁免策略允许', () => {
  const otherRun = liveKnown({ error: withBox(shiftedBox) });
  assert.deepEqual(classifyReleaseResults([otherRun]), { allowed: [], blocking: [otherRun], requiredGreen: false });
  assert.deepEqual(classifyReleaseResults([otherRun], scopedPolicy), { allowed: [otherRun], blocking: [], requiredGreen: true });
});

for (const [reason, fields] of [
  ['桌面 011', { error: known.error.replace('ipad:', 'desktop:') }],
  ['桌面字号', { error: 'AssertionError [ERR_ASSERTION]: station_011 标签至少 12 CSS px' }],
  ['iPad 008', { error: known.error.replaceAll('station_011', 'station_008') }],
  ['iPad 010', { error: known.error.replaceAll('station_011', 'station_010') }],
  ['iPad 指针', { error: known.error.replace(message, 'ipad: 7/7 指针对准取景主体 station_011') }],
  ['iPad 卡位', { error: known.error.replace(message, 'ipad: 7/7 卡片位置和尺寸不变') }],
  ['iPad 段首', { error: known.error.replace(message, 'ipad: 最后一个子点段首对齐正文顶') }],
  ['名称相似的 spec', { name: 'deck-card-aim-other' }],
  ['card-drag', { name: 'card-drag' }],
  ['近似文案', { error: known.error.replace('卡片下（', '卡片下方（') }],
  ['仅栈中含匹配文本', { error: 'Error: 超时\n' + known.error }],
  ['可见面积不足且有遮挡', { error: withBox({ ...shiftedBox, on: 0.94 }) }],
  ['只有可见面积不足', { error: withBox({ ...shiftedBox, on: 0.94, under: 0 }) }],
  ['没有遮挡', { error: withBox({ ...shiftedBox, under: 0 }) }],
  ['框缺失', { error: withBox(null) }],
  ['测量 ID 不同', { error: withBox({ ...shiftedBox, id: 'station_010' }) }],
  ['测量缺字段', { error: withBox({ id: 'station_011', on: 1 }) }],
  ['测量损坏', { error: withBox(shiftedBox).replace('{"id"', '{id') }],
  ['超时', { errorName: 'TimeoutError', error: 'TimeoutError: waitForFunction timed out' }],
  ['browser-closed', { failureKind: 'browser-closed' }],
  ['非 AssertionError', { errorName: 'Error' }],
  ['异常码不符', { errorCode: 'ERR_OTHER' }],
  ['分类缺失', { failureKind: undefined }],
  ['同时有独立的浏览器错误', { browserErrors: ['pageerror: render failed'] }],
  ['失败截图时页面已关闭', { screenshotError: 'Target page has been closed' }],
]) {
  test(`${reason} 仍阻塞`, () => {
    const failure = liveKnown(fields);
    assert.deepEqual(classifyReleaseResults([failure], scopedPolicy), { allowed: [], blocking: [failure], requiredGreen: false });
  });
}

test('已知项与其他失败并存时 required 失败', async () => {
  const other = { ...dragPass, ok: false, error: 'Error: card-drag failed' };
  const results = [valid, other];
  assert.deepEqual(classifyReleaseResults(results, scopedPolicy), { allowed: [valid], blocking: [other], requiredGreen: false });
  const report = await writeReleaseReport(results, {}, scopedPolicy);
  assert.equal(report.requiredGreen, false);
  assert.match(report.summary, /required 未通过（1 项阻塞）/);
});

test('全绿无需豁免', async () => {
  const results = [{ name: 'deck-card-aim', ok: true, assertions: allPass() }, dragPass];
  assert.deepEqual(classifyReleaseResults(results), { allowed: [], blocking: [], requiredGreen: true });
  assert.deepEqual(await writeReleaseReport(results, {}), { requiredGreen: true, summary: '' });
});

test('原始 FAIL、截图路径、授权与恢复事项随发布判断留存', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'release-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { E2E_RESULTS: join(dir, 'results.json'), GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_OUTPUT: join(dir, 'output') };
  await writeFile(env.GITHUB_STEP_SUMMARY, 'existing summary\n');
  const failed = { ...valid, screenshot: 'fail-deck-card-aim-899-1795177522916.png' };
  const results = [failed, dragPass];
  const { requiredGreen, summary } = await writeReleaseReport(results, env, scopedPolicy);
  assert.equal(requiredGreen, true);
  const saved = JSON.parse(await readFile(env.E2E_RESULTS, 'utf8'));
  assert.deepEqual(saved.results, results);
  assert.equal(saved.results[0].ok, false);
  assert.deepEqual(saved.releaseGate, { policy: 'desktop-priority-20261120', requiredGreen: true, allowed: ['deck-card-aim'], blocking: [] });
  for (const evidence of ['ALLOWED_FAILURE', 'required 通过，1 项已记录的允许失败', 'Jellow，2026-11-20 22:55 UTC+8',
    '按电脑优先调整本次发布标准', 'point_02_07', '恢复 required', failed.error, failed.screenshot]) {
    assert.ok(summary.includes(evidence), evidence);
  }
  assert.equal(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), 'existing summary\n' + summary + '\n');
  assert.equal(await readFile(env.GITHUB_OUTPUT, 'utf8'), 'recorded_failure=true\n');
});
