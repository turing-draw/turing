import assert from 'node:assert/strict';
import { positionToParams, buildPositionUrl, syncDeepLinkUrl } from '../src/lib/urlSync.mjs';
import { parseViewParams, resolveStart } from '../src/lib/embedParams.mjs';

const steps = [
  { id: 10, points: [{ id: 'ov', role: 'overview', title: '模块图位置' }, { id: 'p1' }, { id: 'p2' }] },
  { id: 20 },
  { id: 30, points: [{ id: 'p3' }] },
];

// positionToParams: normal points skip overview; step overview uses point=0 when step has normal points.
assert.deepEqual(positionToParams(steps, 10, 'p1', false), { step: 1, point: 1 });
assert.deepEqual(positionToParams(steps, 10, 'p2', false), { step: 1, point: 2 });
assert.deepEqual(positionToParams(steps, 10, null, false), { step: 1, point: 0 }, '有普通子点的整步概览编为 point=0');
assert.deepEqual(positionToParams(steps, 10, 'ov', false), { step: 1, point: 0 }, 'overview 子点回落为整步 point=0');
assert.deepEqual(positionToParams(steps, 20, null, false), { step: 2, point: null }, '无普通子点的步骤省略 point');
assert.deepEqual(positionToParams(steps, 10, 'p2', true), { step: 0, point: null }, '整图总览编为 step=0');
assert.equal(positionToParams(steps, 999, null, false), null);

// Round-trip with parseViewParams + resolveStart (standalone).
const urlPoint = buildPositionUrl('https://vllm.turing.cztcode.com/?theme=dark&lang=zh#sec', steps, 10, 'p2', false);
assert.equal(urlPoint, 'https://vllm.turing.cztcode.com/?theme=dark&lang=zh&step=1&point=2#sec');
assert.deepEqual(resolveStart(steps, parseViewParams(new URL(urlPoint).search).start), { stepId: 10, pointId: 'p2' });

const urlStepOverview = buildPositionUrl('https://vllm.turing.cztcode.com/?step=1&point=2', steps, 10, null, false);
assert.equal(urlStepOverview, 'https://vllm.turing.cztcode.com/?step=1&point=0');
assert.deepEqual(resolveStart(steps, parseViewParams(new URL(urlStepOverview).search).start), { stepId: 10, pointId: null }, '独立页 point=0 往返恢复整步概览');

// Embed mode keeps legacy point=0 -> point 1 contract.
assert.deepEqual(parseViewParams('?embed=1&step=1&point=0').start, { step: 1, point: 1 }, '嵌入模式 point=0 仍兼容打开第 1 子点');

const urlDiagramOverview = buildPositionUrl('https://vllm.turing.cztcode.com/?step=1&point=2&theme=dark', steps, 10, 'p2', true);
assert.equal(urlDiagramOverview, 'https://vllm.turing.cztcode.com/?step=0&theme=dark');
assert.equal(resolveStart(steps, parseViewParams(new URL(urlDiagramOverview).search).start), null);

// syncDeepLinkUrl preserves history.state and skips redundant replaceState.
const calls = [];
const fakeLoc = { href: 'https://vllm.turing.cztcode.com/?step=1&point=1&theme=dark#top' };
const fakeHistory = {
  state: { custom: 42 },
  replaceState(state, title, url) {
    calls.push({ state, title, url });
    fakeLoc.href = url;
  },
};
assert.equal(syncDeepLinkUrl(fakeLoc, fakeHistory, steps, 10, 'p1', false), false, '相同位置跳过 replaceState');
assert.equal(calls.length, 0);
assert.equal(syncDeepLinkUrl(fakeLoc, fakeHistory, steps, 10, 'p2', false), true, '位置变化写入新 URL');
assert.deepEqual(calls, [{ state: { custom: 42 }, title: '', url: 'https://vllm.turing.cztcode.com/?step=1&point=2&theme=dark#top' }]);

console.log('PASS urlSync: 位置编解码、整步 point=0 独立页往返、保留 query/hash/history.state');
