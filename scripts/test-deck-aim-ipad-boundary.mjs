// cx673 assertion-read. Mathematical feasibility controls; no browser or product camera writes.
import assert from 'node:assert/strict';
import { replayAimFit } from './e2e/aim-fit-evidence.mjs';
import { ipad, desktop, worldBoxes, measure, checkCamera, replayCurrent } from './lib/aim-contract-check.mjs';

function bounds(boxes) {
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  const right = Math.max(...boxes.map(b => b.x + b.width)), bottom = Math.max(...boxes.map(b => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
}

const u = bounds(worldBoxes), { card, view, derivedMinZoom: floor } = ipad;
const left = view.left, right = view.width - view.right, top = view.top, bottom = view.height - view.bottom;
const safeWidth = right - left, safeHeight = bottom - top;
const cameraAt = (x, y, zoom) => ({ scrollX: x / zoom - u.x, scrollY: y / zoom - u.y, zoom });
const last = worldBoxes.find(b => b.id === 'station_011');
const lastDy = last.y - u.y;
const cap = Math.min(safeWidth / u.width, safeHeight / u.height);

function regionCaps(gap, pad) {
  const space = {
    left: [Math.min(right, card.x - gap) - left, safeHeight],
    right: [right - Math.max(left, card.x + card.width + gap), safeHeight],
    top: [safeWidth, Math.min(bottom, card.y - gap) - top],
    bottom: [safeWidth, bottom - Math.max(top, card.y + card.height + gap)],
  };
  return Object.fromEntries(Object.entries(space).map(([side, [w, h]]) => {
    const width = Math.max(0, w - 2 * pad), height = Math.max(0, h - 2 * pad);
    return [side, { width, height, maxZoom: width && height ? Math.min(width / u.width, height / u.height) : null }];
  }));
}

// Round-off comparisons only check reconstruction of recorded numbers. All pass/fail geometry below is strict.
function close(actual, expected) { assert.ok(Math.abs(actual - expected) < 1e-9, actual + ' ≠ ' + expected); }
assert.deepEqual([left, right, top, bottom], [28, 612, 84, 748]);
assert.deepEqual(worldBoxes.map(({ width, height }) => [width, height]), [[308,82],[212,82],[240,82],[344,132]]);
assert.deepEqual(Object.values(ipad.fontSizes), [20,20,20,20]);
assert.equal(floor, ipad.labelFloorPx / 20);
close(u.width, 3550 / 3);
close(u.height, 440);
const observed = measure(ipad.camera);
for (const r of observed) {
  const source = ipad.observed[r.id];
  for (const [field, key] of [['x','x'],['y','y'],['width','w'],['height','h']]) close(r[field], source.r[key]);
  close(r.under, source.under);
  close(r.on, source.on);
}
assert.ok(ipad.observed.station_011.under > .99);
assert.throws(() => checkCamera(ipad.camera, observed, 'B'), /station_011 原断言/);

// For every translation and every z >= floor, containment of all four implies containment of their x extent.
assert.ok(u.width * floor > safeWidth);
close(u.width * floor - safeWidth, 126);
const comfortable = regionCaps(16, 12), compact = regionCaps(4, 0);
for (const r of [...Object.values(comfortable), ...Object.values(compact)]) {
  assert.ok(r.maxZoom === null || r.maxZoom < floor);
}
close(cap, 876 / 1775);

// A witness for the weaker iPad assertion. Put 011 below the actual card, with an extra CSS pixel of clearance.
const weakCamera = cameraAt(left + 2, card.y + card.height + 5 - lastDy * floor, floor);
const weakRows = measure(weakCamera);
checkCamera(weakCamera, weakRows, 'B');
assert.ok(weakRows.every(r => r.gap4));
assert.deepEqual(weakRows.filter(r => !r.safe).map(r => r.id), ['station_010','station_011']);
assert.throws(() => checkCamera(weakCamera, weakRows, 'A'), /安全区/);

// With only the right reserve changed, 011 still cannot pass above/below the card inside the original vertical band.
const highestUnionTopAbove = card.y - 4 - (lastDy + last.height) * floor;
const lowestUnionBottomBelow = card.y + card.height + 4 + (u.height - lastDy) * floor;
assert.ok(highestUnionTopAbove < top && lowestUnionBottomBelow > bottom);
assert.ok(left + u.width * floor > card.x - 4); // 011 owns the union's right edge.
assert.ok(card.x + card.width + 4 + last.width * floor > view.width);

// Counterfactuals only. A near-maximal smaller zoom exhibits the geometric cap's tightness.
// Enlarging both right and bottom to encompass the weak witness is separately sufficient at 12px.
const reducedCamera = cameraAt(left + .01, 528, .4935);
const reducedRows = measure(reducedCamera);
assert.ok(reducedRows.every(r => r.safe && r.gap4 && r.under === 0 && r.fontPx < ipad.labelFloorPx));
const expanded = { ...view, right: view.width - 740, bottom: view.height - 774 };
checkCamera(weakCamera, measure(weakCamera, expanded), 'A');

// Desktop control on its own PC record, including the strict safe, labels and no-op at its already settled camera.
const d = desktop;
assert.deepEqual(d.targets.map(r => r.id), ipad.boxes.map(b => b.id));
assert.deepEqual([d.view.width,d.view.height,d.camera.zoom], [1440,900,.6065070422535126]);
const deskBoxes = d.targets.map(({ id, r }) => ({id, x:r.x, y:r.y, width:r.w, height:r.h}));
const deskFit = replayAimFit(deskBoxes, { x:d.card.x, y:d.card.y, width:d.card.w, height:d.card.h }, d.view, d.camera, floor);
assert.equal(deskFit.to, null);
assert.deepEqual(deskFit.clear, deskBoxes.map(b => b.id));
for (const r of d.targets) {
  assert.ok(r.on >= .95 && r.under === 0 && r.labelPx.length && r.labelPx.every(px => px >= 12));
}

console.log(JSON.stringify({
  source: 'cx673 PC input; subsequent cameras and projections are offline',
  ipad: { card, view, measuredCamera: ipad.camera, recorded011Under: ipad.observed.station_011.under },
  worldBoxes, union: u, safe: { left,right,top,bottom,width:safeWidth,height:safeHeight },
  minZoom: floor, floorExtent: { width:u.width*floor,height:u.height*floor }, maxSafeZoom: cap,
  comfortable, compact, measuredCameraReplay: replayCurrent(),
  A: { feasible:false, missingWidth:u.width*floor-safeWidth },
  B: { feasible:true, camera:weakCamera, cssTranslation:[weakCamera.scrollX*floor,weakCamera.scrollY*floor], boxes:weakRows },
  counterfactuals: { highestUnionTopAbove, lowestUnionBottomBelow, reducedCamera, reducedRows, expanded },
  desktop: { camera:d.camera, unchangedTarget:deskFit.to, clear:deskFit.clear, targets:d.targets },
}, null, 2));
