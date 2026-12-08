import assert from 'node:assert/strict';
import test from 'node:test';
import { clipBoxCamera, filterBoxReader } from './e2e/specs/filter-box-subpoints.mjs';

function scene(width, height) {
  const state = { width, height, zoom: { value: 0.72 }, scrollX: 55.55555555555555, scrollY: 592.3333333333333 };
  const elements = [
    { id: 'hub', x: 20, y: -150, width: 120, height: 100 },
    { id: 'label', containerId: 'hub', x: -28, y: -175, width: 208, height: 90 },
    { id: 'deleted', containerId: 'hub', isDeleted: true, x: -8000, y: -8000, width: 5, height: 5 },
    { id: 'n0', x: 4000, y: 4000, width: 20, height: 30 },
  ];
  const api = { getAppState: () => state, getSceneElements: () => elements };
  const read = filterBoxReader('hub', () => api);
  return { read, state, elements };
}

for (const [label, width, height] of [['desktop', 1440, 900], ['ipad', 1180, 820]]) {
  test(`${label} 用本体边界切开 hub，实际投影在可点击的高度`, () => {
    const { read, state } = scene(width, height);
    const initial = read();
    assert.deepEqual(initial.bounds, { left: 20, right: 140, top: -150, bottom: -50 });
    assert.ok(initial.screen.left > 0);
    assert.equal(initial.clipped, false);
    Object.assign(state, clipBoxCamera(initial));
    const { screen, camera, clipped } = read();
    assert.deepEqual(camera, [-80, height / (2 * 0.72) + 100, 0.72]);
    assert.ok(clipped && screen.left < 0 && screen.right > 10);
    assert.ok(screen.top >= 70 && screen.bottom < height);
    assert.equal((screen.top + screen.bottom) / 2, height / 2);
  });
}

test('构造必须在实际相机上继续成立，取景复位或框全部出屏就拒绝', () => {
  const { read, state } = scene(1440, 900);
  const initial = read();
  Object.assign(state, clipBoxCamera(initial));
  assert.equal(read().clipped, true);
  state.scrollX = initial.camera[0];
  assert.equal(read().clipped, false);
  state.scrollX = -200;
  assert.equal(read().clipped, false);
  Object.assign(state, clipBoxCamera(initial));
  state.scrollY = 2000;
  assert.equal(read().clipped, false);
});

test('绑定文字跨过左缘，但 hub 本体完整在屏内', () => {
  const { read, state, elements } = scene(1180, 820);
  state.scrollX = 0;
  assert.ok((elements[1].x + state.scrollX) * state.zoom.value < 0);
  assert.ok((elements[0].x + state.scrollX) * state.zoom.value > 0);
  assert.equal(read().clipped, false);
});

test('本体删除或没有面积时，单靠仍可见的绑定文字不能构造切边', () => {
  const { read, elements, state } = scene(1440, 900);
  state.scrollX = 0;
  elements[0].width = 0;
  assert.equal(read()?.clipped ?? false, false);
  elements[0].isDeleted = true;
  assert.equal(read(), null);
});
