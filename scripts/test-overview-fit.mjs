// 总览取景：默认保留 84px 顶栏和 0.9 缩放上限；嵌入 step=0 用 12px 边距、允许缩放到 1.0。不裁切外框。
import assert from 'node:assert/strict';
import { overviewCamera, OVERVIEW_PAD, EMBED_OVERVIEW_PAD } from '../src/lib/overviewFit.mjs';

function screenBox(bounds, cam) {
  const z = cam.zoom;
  return {
    left: (bounds.minX + cam.scrollX) * z,
    right: (bounds.maxX + cam.scrollX) * z,
    top: (bounds.minY + cam.scrollY) * z,
    bottom: (bounds.maxY + cam.scrollY) * z,
  };
}

function assertInside(box, safe, label) {
  const tol = 1e-6;
  assert.ok(box.left >= safe.left - tol && box.right <= safe.right + tol && box.top >= safe.top - tol && box.bottom <= safe.bottom + tol,
    `${label}: 图被裁到安全区外 ${JSON.stringify({ box, safe })}`);
}

function safeOf(view, pad) {
  const top = Math.max(pad.top, view.insetTop ?? 0);
  const bottom = Math.max(pad.bottom, view.insetBottom ?? 0);
  return {
    left: (view.insetLeft ?? 0) + pad.side,
    right: view.width - (view.insetRight ?? 0) - pad.side,
    top,
    bottom: view.height - bottom,
  };
}

const view = { width: 1440, height: 900 };
const small = { minX: 0, minY: 0, maxX: 800, maxY: 500 }; // 缩小后本来可以放到 1.0 以上
const wide = { minX: 0, minY: 0, maxX: 2000, maxY: 900 };

const defaultSmall = overviewCamera(small, view, { centerVertically: true });
assert.ok(defaultSmall);
assert.equal(defaultSmall.zoom, 0.9, '默认总览缩放上限是 0.9，即使图还装得下');
assertInside(screenBox(small, defaultSmall), safeOf(view, OVERVIEW_PAD), '默认小图');

const tightSmall = overviewCamera(small, view, { centerVertically: true, pad: EMBED_OVERVIEW_PAD });
assert.ok(tightSmall);
assert.equal(tightSmall.zoom, 1, '嵌入总览允许缩放到 1.0');
const tightBox = screenBox(small, tightSmall);
assertInside(tightBox, safeOf(view, EMBED_OVERVIEW_PAD), '嵌入小图');
assert.ok(tightBox.top >= 12 - 1e-6 && view.height - tightBox.bottom >= 12 - 1e-6, '四周至少 12px');
assert.ok(tightBox.left >= 12 - 1e-6 && view.width - tightBox.right >= 12 - 1e-6, '左右至少 12px');

const defaultWide = overviewCamera(wide, view, { centerVertically: true });
const tightWide = overviewCamera(wide, view, { centerVertically: true, pad: EMBED_OVERVIEW_PAD });
assert.ok(defaultWide && tightWide);
assertInside(screenBox(wide, defaultWide), safeOf(view, OVERVIEW_PAD), '默认宽图');
assertInside(screenBox(wide, tightWide), safeOf(view, EMBED_OVERVIEW_PAD), '嵌入宽图');
assert.ok(tightWide.zoom > defaultWide.zoom, `嵌入总览应收紧边距从而放大：${defaultWide.zoom} → ${tightWide.zoom}`);
assert.ok(tightWide.zoom <= 1, '即使得以放大，也不超过 1.0');
// 宽图受宽度限制：左右边距至少 12px，且比默认 28px 边距更贴边（缩放会向下取整，可能略大于 12）。
const tightWideBox = screenBox(wide, tightWide), defaultWideBox = screenBox(wide, defaultWide);
assert.ok(tightWideBox.left >= 12 - 1e-6 && view.width - tightWideBox.right >= 12 - 1e-6,
  `宽图左右边距不应小于 12px：${tightWideBox.left}, ${view.width - tightWideBox.right}`);
assert.ok(tightWideBox.left < defaultWideBox.left, `嵌入总览左右应比默认更贴边：${tightWideBox.left} vs ${defaultWideBox.left}`);

// 高图受高度限制：默认顶边 84px，嵌入总览收到约 12px，不再为隐藏顶栏留位置。
const tall = { minX: 0, minY: 0, maxX: 600, maxY: 1600 };
const defaultTall = overviewCamera(tall, view, { centerVertically: true });
const tightTall = overviewCamera(tall, view, { centerVertically: true, pad: EMBED_OVERVIEW_PAD });
assert.ok(defaultTall && tightTall);
assertInside(screenBox(tall, defaultTall), safeOf(view, OVERVIEW_PAD), '默认高图');
assertInside(screenBox(tall, tightTall), safeOf(view, EMBED_OVERVIEW_PAD), '嵌入高图');
const defaultTop = screenBox(tall, defaultTall).top;
const tightTop = screenBox(tall, tightTall).top;
assert.ok(defaultTop >= 84 - 1e-6, `默认顶边应避开 84px 顶栏，实际 ${defaultTop}`);
assert.ok(tightTop >= 12 - 1e-6 && tightTop < 28, `嵌入总览顶边应收紧到约 12px（缩放取整后可能略大），实际 ${tightTop}`);
assert.ok(tightTop < defaultTop - 40, `去掉 84px 顶栏后顶边应明显上移：${defaultTop} → ${tightTop}`);
assert.ok(tightTall.zoom > defaultTall.zoom, `去掉 84px 顶栏后高图应更大：${defaultTall.zoom} → ${tightTall.zoom}`);

// 已有 inset（例如可见控件）仍生效，不会小于 pad。
const withInset = overviewCamera(wide, { ...view, insetTop: 40, insetBottom: 72 }, { centerVertically: true, pad: EMBED_OVERVIEW_PAD });
assert.ok(withInset);
const insetBox = screenBox(wide, withInset);
assert.ok(insetBox.top >= 40 - 1e-6, `inset 40 应大于 12px pad，实际顶边 ${insetBox.top}`);
assert.ok(view.height - insetBox.bottom >= 72 - 1e-6, '底部 inset 仍保留');

// 非嵌入、step>0 不走这里：默认常量保持原值，避免误改。
assert.deepEqual(OVERVIEW_PAD, { top: 84, bottom: 28, side: 28, maxZoom: 0.9 });
assert.deepEqual(EMBED_OVERVIEW_PAD, { top: 12, bottom: 12, side: 12, maxZoom: 1 });

console.log('PASS overview fit: 默认 84px/0.9，嵌入总览 12px/1.0，图不被裁切');
