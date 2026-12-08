import { deckFitBoxes } from '../../src/lib/deckPan.ts';

export function replayAimFit(boxes, card, view, camera, minZoom) {
  const to = deckFitBoxes(boxes, card, view, camera, minZoom);
  const end = to ?? camera;
  const k = end.zoom / camera.zoom;
  const projected = boxes.map(box => {
    const x = (box.x / camera.zoom - camera.scrollX + end.scrollX) * end.zoom;
    const y = (box.y / camera.zoom - camera.scrollY + end.scrollY) * end.zoom;
    const width = box.width * k, height = box.height * k;
    const overlapX = Math.max(0, Math.min(x+width,card.x+card.width)-Math.max(x,card.x));
    const overlapY = Math.max(0, Math.min(y+height,card.y+card.height)-Math.max(y,card.y));
    const safe = x>=view.left && x+width<=view.width-view.right && y>=view.top && y+height<=view.height-view.bottom;
    return { id:box.id, x, y, width, height, dx:x-box.x, dy:y-box.y, safe, under:overlapX*overlapY/(width*height) };
  });
  return {minZoom,to,zoom:end.zoom,projected,clear:projected.filter(b=>b.safe && b.under===0).map(b=>b.id)};
}
