import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replayAimFit } from './e2e/aim-fit-evidence.mjs';

const { aim } = JSON.parse(readFileSync(new URL('./fixtures/deck-geometry-cx671.json', import.meta.url)));
const { boxes, card, view, camera, minZoom, fontSizes } = aim;
const ids = boxes.map(box => box.id);
const fit = floor => replayAimFit(boxes, card, view, camera, floor);

// cx671 desktop assertion-read. Only the inputs, observed occlusion and old targets are PC evidence.
assert.equal(minZoom, 0.6);
assert.deepEqual(Object.values(fontSizes), [20, 20, 20, 20]);
assert.deepEqual(aim.oldClear, ids.slice(0, 3));
assert.ok(aim.observed.station_011.under > 0.99);
assert.deepEqual(fit(0.3).to, aim.comfortableTarget, '舒适边距有解时保持原目标');
const unionWidth = Math.max(...boxes.map(b => b.x + b.width)) - Math.min(...boxes.map(b => b.x));
const maxCompactZoom = camera.zoom * (card.x - 4 - view.left) / unionWidth;
assert.ok(maxCompactZoom >= minZoom);

const result = fit(minZoom);
console.log('AIM_FLOOR ' + JSON.stringify({ source: 'cx671 desktop', recorded: aim.observed,
  offline: { maxCompactZoom, zoom: result.zoom, clear: result.clear, projected: result.projected } }));
assert.deepEqual(result.clear, ids, '12px 下限应保留四框');
assert.ok(result.to && result.zoom >= minZoom);
for (const b of result.projected) {
  const on = Math.max(0, Math.min(b.x + b.width, view.width) - Math.max(0, b.x))
    * Math.max(0, Math.min(b.y + b.height, view.height) - Math.max(0, b.y)) / (b.width * b.height);
  assert.ok(b.safe && on >= .95 && b.under === 0, b.id);
  assert.ok(b.x + b.width <= card.x - 4, b.id + ' 满足 fine 的间距');
  assert.ok(fontSizes[b.id] * result.zoom >= aim.labelFloorPx, b.id + ' 字号');
}
// Synthetic fractional card edges exercise the same strict contract after conversion back to world coordinates.
for (const x of [749.1,749.3,749.4,749.5,749.7,750.25]) {
  const fractional = {...card,x};
  const layout = replayAimFit(boxes,fractional,view,camera,minZoom);
  assert.ok(layout.to && layout.zoom>=minZoom && layout.projected.every(b =>
    b.safe && b.under===0 && b.x+b.width<=x-4), '紧凑目标换算后仍满足硬边界 x='+x);
}
console.log('PASS exact cx671 four-box fit; comfortable target preserved');
