// Offline geometry. Both recorded and proposed cameras go through the same per-box checks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { replayAimFit } from '../e2e/aim-fit-evidence.mjs';

export const { ipad, desktop } = JSON.parse(readFileSync(new URL('../fixtures/deck-geometry-cx673.json', import.meta.url)));
export const worldBoxes = ipad.boxes.map(({ id, x, y, width, height }) => ({
  id, x: x / ipad.camera.zoom - ipad.camera.scrollX, y: y / ipad.camera.zoom - ipad.camera.scrollY,
  width: width / ipad.camera.zoom, height: height / ipad.camera.zoom,
}));

function coveredFraction(r, other) {
  const width = Math.max(0, Math.min(r.x + r.width, other.x + other.width) - Math.max(r.x, other.x));
  const height = Math.max(0, Math.min(r.y + r.height, other.y + other.height) - Math.max(r.y, other.y));
  return width * height / (r.width * r.height);
}

export function measure(camera, view = ipad.view, boxes = worldBoxes) {
  const c = ipad.card;
  return boxes.map(box => {
    const z = camera.zoom;
    const r = { x: (box.x + camera.scrollX) * z, y: (box.y + camera.scrollY) * z,
      width: box.width * z, height: box.height * z };
    const safe = r.x >= view.left && r.x + r.width <= view.width - view.right
      && r.y >= view.top && r.y + r.height <= view.height - view.bottom;
    const gap4 = r.x + r.width + 4 <= c.x || c.x + c.width + 4 <= r.x
      || r.y + r.height + 4 <= c.y || c.y + c.height + 4 <= r.y;
    return { id: box.id, ...r, fontPx: ipad.fontSizes[box.id] * z, safe, gap4,
      on: coveredFraction(r, { x: 0, y: 0, width: view.width, height: view.height }), under: coveredFraction(r, c) };
  });
}

export function checkCamera(camera, rows, contract) {
  assert.ok(camera.zoom >= ipad.derivedMinZoom, 'zoom ≥ minZoom');
  assert.deepEqual(rows.map(r => r.id), ipad.boxes.map(b => b.id));
  for (const row of rows) {
    assert.ok(row.fontPx >= ipad.labelFloorPx, row.id + ' 标签字号');
    assert.ok(row.on >= .95 && row.under === 0, row.id + ' 原断言 on≥.95 且 under===0');
    if (contract === 'A') assert.ok(row.safe && row.gap4, row.id + ' 完整进入安全区且卡片间距至少 4px');
  }
}

export function replayCurrent() {
  const { boxes, card, view, camera, derivedMinZoom } = ipad;
  return replayAimFit(boxes, card, view, camera, derivedMinZoom);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [contract, ...numbers] = process.argv.slice(2);
  assert.ok(['A', 'B'].includes(contract) && [0, 3].includes(numbers.length),
    '用法：node scripts/lib/aim-contract-check.mjs A|B [scrollX scrollY zoom]');
  const [scrollX, scrollY, zoom] = numbers.map(Number);
  const camera = numbers.length ? { scrollX, scrollY, zoom } : replayCurrent().to ?? ipad.camera;
  const rows = measure(camera);
  console.log(JSON.stringify({ contract, source: numbers.length ? 'offline supplied camera' : 'cx673 replay target', camera, rows }));
  checkCamera(camera, rows, contract);
}
