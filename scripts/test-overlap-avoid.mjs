// 渲染期避让：连线标签压到别的线会挪开、组标题被竖线穿过时竖线横移、干净场景原样返回。
import assert from 'node:assert/strict';
import { avoidOverlaps } from '../src/lib/overlapAvoid.ts';
import { detectOverlaps } from '../src/lib/overlapGeom.mjs';

const text = (id, x, y, w, owner, extra = {}) => ({ id, type: 'text', x, y, width: w, height: 20, fontSize: 16, lineHeight: 1.25, text: id, containerId: null, isDeleted: false, opacity: 100, customData: { dlOwner: owner, ...extra } });
const arrow = (id, pts, start, end) => ({ id, type: 'arrow', x: pts[0][0], y: pts[0][1], points: pts.map(([x, y]) => [x - pts[0][0], y - pts[0][1]]), width: 0, height: 0, isDeleted: false, opacity: 100,
  startBinding: start ? { elementId: start } : null, endBinding: end ? { elementId: end } : null, customData: {} });
const rect = (id, x, y, w, h, extra = {}) => ({ id, type: 'rectangle', x, y, width: w, height: h, isDeleted: false, opacity: 100, customData: { ...extra } });

// 1) 横线 a 的标签正好压在竖线 b 上 → 标签挪开，且仍贴着自己的线。
{
  const els = [arrow('a', [[0, 100], [400, 100]]), arrow('b', [[200, 0], [200, 300]]), text('a_label', 160, 76, 80, 'a')];
  assert.equal(detectOverlaps(els).textLine.length, 1);
  const out = avoidOverlaps(els, new Set(), new Map());
  const label = out.find(e => e.id === 'a_label');
  assert.deepEqual(detectOverlaps(out).textLine, [], '挪开后不再压线');
  assert.ok(Math.abs(label.y + 10 - 100) <= 30, '仍贴着自己那条横线');
  assert.ok(label.customData.dlNudged, '标记挪动量，便于排查');
}
// 2) 组标题被进组的竖线穿过，节点够宽 → 末段竖线横移到标题之外，不新增拐点。
{
  const els = [rect('g', 0, 0, 600, 200, { dlGroup: true }), text('g_title', 12, 8, 200, 'g'), rect('n', 0, 60, 500, 80),
    arrow('e', [[300, -200], [300, -100], [100, -100], [100, 60]], null, 'n')];
  const nodeIds = new Set(['n']);
  const out = avoidOverlaps(els, nodeIds, new Map([['g', 'g_title']]));
  assert.deepEqual(detectOverlaps(out, { nodeIds }).textLine, []);
  const e = out.find(x => x.id === 'e');
  assert.equal(e.points.length, 4, '不新增拐点');
  const endX = e.x + e.points[3][0];
  assert.ok(endX > 12 + 200 && endX <= 500 - 14, '终点仍落在节点上边');
}
// 3) 没有重叠时原样返回（同一个数组对象）。
{
  const els = [arrow('a', [[0, 100], [400, 100]]), text('a_label', 160, 70, 80, 'a')];
  assert.equal(avoidOverlaps(els, new Set(), new Map()), els);
}
console.log('PASS overlap avoid: label off foreign line / title crossing shifts entry segment / clean scene untouched');
