import assert from 'node:assert/strict';
import { createDeckWheelState, decideDeckWheel } from '../src/lib/deckWheel.ts';
import { displayTitle, plainTitle } from '../src/lib/lesson.mjs';

// 1. Unscrollable short card (e.g., Step 7 with 2 short subpoints): wheel steps subpoints and swallows canvas scroll.
{
  const s = createDeckWheelState();
  const base = { deltaX: 0, scrollTop: 0, scrollHeight: 240, clientHeight: 240, hasPrev: false, hasNext: true };
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaY: 20, now: 100 }), { action: 'consume', preventDefault: true });
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaY: 25, now: 120 }), { action: 'step', dir: 1, preventDefault: true });
  // Cooldown suppresses immediate inertia right after stepping.
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaY: 80, now: 200 }), { action: 'consume', preventDefault: true });
  // Continuous trackpad momentum tail past 260ms stays latched while event gaps <= 140ms (prevents double-skip).
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaY: 60, now: 310 }), { action: 'consume', preventDefault: true });
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaY: 60, now: 410 }), { action: 'consume', preventDefault: true });
  // Stepping from a short card into scrollable content and hitting its edge within the same tail keeps latch intact.
  const scrollableMid = { deltaX: 0, scrollTop: 100, scrollHeight: 800, clientHeight: 300, hasPrev: true, hasNext: true };
  assert.deepEqual(decideDeckWheel(s, { ...scrollableMid, deltaY: 60, now: 460 }), { action: 'native', preventDefault: false });
  assert.deepEqual(decideDeckWheel(s, { ...scrollableMid, scrollTop: 500, deltaY: 120, now: 474 }), { action: 'consume', preventDefault: true });
  // After a quiet gap > 140ms and past cooldown, a deliberate second gesture steps cleanly.
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaY: 50, now: 660 }), { action: 'step', dir: 1, preventDefault: true });
  // At first point scrolling up cannot step, but still prevents leaking wheel to canvas behind unscrollable card.
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaY: -80, now: 950 }), { action: 'consume', preventDefault: true });
  // Scrolling up when hasPrev=true steps backward after cooldown.
  assert.deepEqual(decideDeckWheel(s, { ...base, hasPrev: true, hasNext: false, deltaY: -45, now: 1200 }), { action: 'step', dir: -1, preventDefault: true });
}

// 2. Scrollable card: middle uses native scroll; pushing past edge requires deliberate threshold.
{
  const s = createDeckWheelState();
  const mid = { deltaX: 0, scrollTop: 120, scrollHeight: 800, clientHeight: 300, hasPrev: true, hasNext: true };
  assert.deepEqual(decideDeckWheel(s, { ...mid, deltaY: 60, now: 100 }), { action: 'native', preventDefault: false });
  const top = { ...mid, scrollTop: 0 };
  assert.deepEqual(decideDeckWheel(s, { ...top, deltaY: 60, now: 200 }), { action: 'native', preventDefault: false });
  assert.deepEqual(decideDeckWheel(s, { ...top, deltaY: -50, now: 220 }), { action: 'consume', preventDefault: false });
  assert.deepEqual(decideDeckWheel(s, { ...top, deltaY: -60, now: 240 }), { action: 'step', dir: -1, preventDefault: true });
}

// 3. Pinch-zoom (ctrl/meta), Shift+wheel (horizontal scroll), and horizontal wheel are ignored.
{
  const s = createDeckWheelState();
  const base = { scrollTop: 0, scrollHeight: 240, clientHeight: 240, hasPrev: true, hasNext: true, now: 100 };
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaX: 0, deltaY: 100, ctrlKey: true }), { action: 'ignore', preventDefault: false });
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaX: 0, deltaY: 100, shiftKey: true }), { action: 'ignore', preventDefault: false });
  assert.deepEqual(decideDeckWheel(s, { ...base, deltaX: 80, deltaY: 20 }), { action: 'ignore', preventDefault: false });
}

// 4. plainTitle / displayTitle strip inline markdown backticks (single & multi) without truncating real identifiers.
assert.equal(plainTitle('每个 `image_pad` 展开成 N 个占位'), '每个 image_pad 展开成 N 个占位');
assert.equal(plainTitle('`AsyncMPClient` 编码请求'), 'AsyncMPClient 编码请求');
assert.equal(plainTitle('支持 ``a`b`` 与 `` `foo` `` 写法'), '支持 a`b 与 `foo` 写法');
assert.equal(displayTitle('细节 14 · `AsyncMPClient` 编码请求'), 'AsyncMPClient 编码请求');
assert.equal(displayTitle('`module.exports` 的加载路径'), 'module.exports 的加载路径');
assert.equal(displayTitle('module.exports 的加载路径'), 'module.exports 的加载路径');
assert.equal(displayTitle('Module 2. Request pipeline'), 'Request pipeline');
assert.equal(displayTitle('module 2: Request pipeline'), 'Request pipeline');
assert.equal(displayTitle('HTTP 进来'), 'HTTP 进来');

console.log('PASS deckWheel and plainTitle');
