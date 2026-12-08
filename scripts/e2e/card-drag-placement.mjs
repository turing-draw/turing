import { deckPanOut } from '../../src/lib/deckPan.ts';

// These measurements use canvas-local CSS pixels, as does deckPanOut.
export function readPlacement() {
  const wrap = document.querySelector('.canvas-wrap'), wr = wrap.getBoundingClientRect();
  const r = document.querySelector('.dl-pr-card').getBoundingClientRect();
  const tabs = document.querySelector('.dl-diagram-tabs')?.getBoundingClientRect();
  // Ordinary reader navigation has no active teaching box.
  return {card:{x:r.left-wr.left, y:r.top-wr.top, width:r.width, height:r.height},
    view:{width:wrap.clientWidth, height:wrap.clientHeight, top:tabs ? tabs.bottom-wr.top+12 : 20, bottom:80}};
}

// Each navigation gets a fresh observer. The card publishes data-deck-pans after the decision,
// before the first animation frame of a requested pan. Capture the actual focus and camera together.
export async function observeEntry(page, navigate) {
  const observation = await page.evaluateHandle(() => {
    const wrap = document.querySelector('.canvas-wrap');
    let seen = window.__dlDeckAim;
    const moves = new Map(), last = new Map();
    function sample() {
      const card = document.querySelector('.dl-pr-card'), own = window.__dlDeckOwn;
      const aim = window.__dlDeckAim;
      if (!own || !card || !aim || aim.point !== card.dataset.point) return null;
      const wr = wrap.getBoundingClientRect(), cr = card.getBoundingClientRect(), st = window.__dlApi.getAppState();
      return {point:aim.point, step:Number(card.dataset.step), own:{...own},
        card:{x:cr.left-wr.left, y:cr.top-wr.top, width:cr.width, height:cr.height},
        camera:{scrollX:st.scrollX, scrollY:st.scrollY, zoom:Number(st.zoom.value)}};
    }
    function record() {
      const aim = window.__dlDeckAim;
      if (aim === seen) return;
      seen = aim;
      const entry = sample();
      if (!entry) return;
      last.set(entry.point, entry);
      if (aim.moved && !moves.has(entry.point)) moves.set(entry.point, entry);
    }
    const observer = new MutationObserver(record);
    observer.observe(wrap, {subtree:true, attributes:true, attributeFilter:['data-deck-pans']});
    return {stop:()=>observer.disconnect(), result() {
      record();
      const current = sample(), point = current?.point, moved = moves.get(point);
      const fresh = last.get(point);
      // Without a dodge the settled camera itself is the return witness, including on no-pan mutants.
      const settled = current && fresh && current.camera.scrollX===fresh.camera.scrollX
        && current.camera.scrollY===fresh.camera.scrollY && current.camera.zoom===fresh.camera.zoom;
      return {current, primary:moved ?? (settled ? current : null), source:moved ? 'dodge-start' : 'settled'};
    }};
  });
  try {
    await navigate();
    return await observation.evaluate(o => o.result());
  } finally {
    await observation.evaluate(o => o.stop());
    await observation.dispose();
  }
}

export function overlaps(own, card) {
  return own.x+own.width>card.x+4 && own.x<card.x+card.width-4
    && own.y+own.height>card.y+4 && own.y<card.y+card.height-4;
}
export function legalPan(own, card, view) {
  const room = own.width<=card.x-24 || own.width<=view.width-card.x-card.width-24
    || own.height<=card.y-80 || own.height<=view.height-card.y-card.height-96;
  return room && own.x>=0 && own.y>=0 && own.x+own.width<=view.width && own.y+own.height<=view.height
    && own.width<view.width*.6 && own.height<view.height*.6 ? deckPanOut(card,own,view) : null;
}

// An integer card origin must overlap both the settled and primary highlight by the original 4px.
// Try interior positions before the endpoints, which also cover narrow but feasible side clearances.
function positions(low, high, preferred) {
  if (low>high) return [];
  return [...new Set([Math.max(low, Math.min(high, Math.round(preferred))),
    ...[.5,.75,.25,1,0].map(t=>Math.round(low+(high-low)*t))])];
}
export function choosePlacement(current, primary, card, view) {
  const cx = current.x+current.width/2;
  const wantedX = cx+card.width+16+current.width<=view.width-8 ? cx : cx-card.width;
  const xs = positions(Math.max(0, Math.floor(Math.max(current.x,primary.x)+4-card.width)+1),
    Math.min(Math.floor(view.width-card.width), Math.ceil(Math.min(current.x+current.width,primary.x+primary.width)-4)-1), wantedX);
  const ys = positions(Math.max(Math.ceil(view.top), Math.floor(Math.max(current.y,primary.y)+4-card.height)+1),
    Math.min(Math.floor(view.height-card.height), Math.ceil(Math.min(current.y+current.height,primary.y+primary.height)-4)-1),
    current.y+(current.height-card.height)/2);
  for (const y of ys) for (const x of xs) {
    const candidate = {...card,x,y};
    if (legalPan(primary,candidate,view) && legalPan(current,candidate,view)) return candidate;
  }
  return null;
}
