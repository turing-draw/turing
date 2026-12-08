// 连续滑动的避让平移：卡片在屏幕上不动，盖住当前高亮时只平移镜头（11-11 20:42）。
import { beginCamera, deckCameraReady } from './cameraControl.ts';
export { cancelCamera as cancelDeckPan } from './cameraControl.ts';
type Rect = { x: number; y: number; width: number; height: number };
type CamApi = { getAppState: () => { scrollX: number; scrollY: number; zoom: { value: number } }; updateScene: (scene: { appState: { scrollX: number; scrollY: number }; captureUpdate: 'NEVER' }) => void };
type ZoomApi = { getAppState: CamApi['getAppState']; updateScene: (scene: { appState: { scrollX: number; scrollY: number; zoom: { value: number } }; captureUpdate: 'NEVER' }) => void };
export type DeckCamera = { scrollX: number; scrollY: number; zoom: number };

/** 把高亮平移到卡片外（左/右/上/下取最短且仍在可见区内）所需的屏幕位移；放不下返回 null。 */
export function deckPanOut(card: Rect, own: Rect, view: { width: number; height: number; top: number; bottom: number }): { dx: number; dy: number } | null {
  const gap = 16, opts: { dx: number; dy: number }[] = [];
  const left = card.x - gap - (own.x + own.width), right = card.x + card.width + gap - own.x;
  const up = card.y - gap - (own.y + own.height), down = card.y + card.height + gap - own.y;
  if (own.x + left >= 8) opts.push({ dx: left, dy: 0 });
  if (own.x + own.width + right <= view.width - 8) opts.push({ dx: right, dy: 0 });
  if (own.y + up >= view.top) opts.push({ dx: 0, dy: up });
  if (own.y + own.height + down <= view.height - view.bottom) opts.push({ dx: 0, dy: down });
  opts.sort((a, b) => Math.abs(a.dx) + Math.abs(a.dy) - Math.abs(b.dx) - Math.abs(b.dy));
  return opts[0] ?? null;
}

/** 内容实时更新（SSE/云端）保留镜头期间不做避让平移：只有用户导航进入的子点才平移。 */
export function deckPanAllowed(o: { preserveCamera: boolean; visitLesson: unknown; lesson: unknown },
  camera?: { api: object; navigation: object; remeasure?: () => void }) {
  return !o.preserveCamera && o.visitLesson === o.lesson && (!camera || deckCameraReady(camera.api, camera.navigation, camera.remeasure));
}

/** 平移动画；镜头被别人移动（不在上一帧设的位置）或有新的平移/取消时立即停。 */
export function deckPanCamera(api: CamApi, shift: { dx: number; dy: number }, opts?: { reduceMotion?: boolean; raf?: (cb: () => void) => void; now?: () => number }) {
  const raf = opts?.raf ?? ((cb: () => void) => requestAnimationFrame(cb)), now = opts?.now ?? (() => performance.now());
  const signal = beginCamera(api);
  const start = api.getAppState(), z = Number(start.zoom.value) || 1, t0 = now(), ms = 260;
  const from = { x: start.scrollX, y: start.scrollY }, to = { x: start.scrollX + shift.dx / z, y: start.scrollY + shift.dy / z };
  if (opts?.reduceMotion ?? (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)) { api.updateScene({ appState: { scrollX: to.x, scrollY: to.y }, captureUpdate: 'NEVER' }); return; }
  let last = from;
  const step = () => {
    if (signal.aborted) return;
    const cur = api.getAppState();
    if (Math.abs(cur.scrollX - last.x) > 0.5 || Math.abs(cur.scrollY - last.y) > 0.5 || Math.abs(Number(cur.zoom.value) - z) > 1e-4) return;
    const k = Math.min(1, (now() - t0) / ms), e = 1 - (1 - k) ** 3;
    last = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
    api.updateScene({ appState: { scrollX: last.x, scrollY: last.y }, captureUpdate: 'NEVER' });
    if (k < 1) raf(step);
  };
  raf(step);
}

type View = { width: number; height: number; left: number; right: number; top: number; bottom: number };
const inside = (r: Rect, view: View) => r.x >= view.left && r.x + r.width <= view.width - view.right
  && r.y >= view.top && r.y + r.height <= view.height - view.bottom;
const meets = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
const unionOf = (rs: Rect[]): Rect => {
  const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y));
  return { x, y, width: Math.max(...rs.map(r => r.x + r.width)) - x, height: Math.max(...rs.map(r => r.y + r.height)) - y };
};

/**
 * 当前子点的高亮框（屏幕矩形，第一个是取景主体）有的被卡片盖住或在屏外时，求一个新镜头：
 * 卡片不动，只平移（必要时缩小，不低于 minZoom）把这些框整体放进卡片旁边的空白区（11-12 19:15）。
 * 全部放不下时按离取景主体由近到远保留能放下的最多几个；都好好的或连主体都放不下返回 null。
 */
export function deckFitBoxes(boxes: Rect[], card: Rect, view: View, cam: DeckCamera, minZoom: number): DeckCamera | null {
  if (!boxes.length || boxes.every(b => inside(b, view) && !meets(b, card, 4))) return null;
  const left = view.left, right = view.width - view.right;
  const top = view.top, bottom = view.height - view.bottom;
  // 卡片可能在预留条内或跨过安全区边界。四个候选空白区都先与安全区取交集。
  const region = (x: number, y: number, endX: number, endY: number): Rect => ({ x, y, width: endX - x, height: endY - y });
  const regions = (gap: number, minSize: number) => [
    region(left, top, Math.min(right, card.x - gap), bottom),
    region(Math.max(left, card.x + card.width + gap), top, right, bottom),
    region(left, top, right, Math.min(bottom, card.y - gap)),
    region(left, Math.max(top, card.y + card.height + gap), right, bottom),
  ].filter(r => r.width > minSize && r.height > minSize);
  const comfortable = regions(16, 40), compact = regions(4, 0);
  const a = boxes[0], ac = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
  const order = [a, ...boxes.slice(1).sort((p, q) => Math.hypot(p.x + p.width / 2 - ac.x, p.y + p.height / 2 - ac.y) - Math.hypot(q.x + q.width / 2 - ac.x, q.y + q.height / 2 - ac.y))];
  const fit = (set: Rect[], u: Rect, available: Rect[], pad: number) => {
    let best: { target: DeckCamera; k: number; move: number } | null = null;
    const sx = u.x / cam.zoom - cam.scrollX, sy = u.y / cam.zoom - cam.scrollY;
    // 紧贴硬边时，屏幕→世界→屏幕可能向外舍入。仅在精确目标回投失败时，在允许区间内向内取值。
    const ulpMargin = Number.EPSILON * 16 * Math.max(1, view.width, view.height, Math.abs(u.x), Math.abs(u.y),
      Math.abs(sx * cam.zoom), Math.abs(sy * cam.zoom), Math.abs(cam.scrollX * cam.zoom), Math.abs(cam.scrollY * cam.zoom));
    for (const r of available) {
      const uw = Math.max(1, u.width), uh = Math.max(1, u.height);
      const maxK = Math.min(1, (r.width - 2 * pad) / uw, (r.height - 2 * pad) / uh);
      if (maxK <= 0 || cam.zoom * maxK < minZoom) continue;
      for (const rounding of pad ? [0] : [0, ulpMargin]) {
        const k = rounding && maxK < 1 ? Math.min(maxK, Math.max(minZoom / cam.zoom,
          Math.min((r.width - 2 * rounding) / uw, (r.height - 2 * rounding) / uh))) : maxK;
        const w = u.width * k, h = u.height * k;
        const px = pad + Math.min(rounding, Math.max(0, (r.width - w) / 2));
        const py = pad + Math.min(rounding, Math.max(0, (r.height - h) / 2));
        const x = Math.max(r.x + px, Math.min(r.x + r.width - px - w, u.x));
        const y = Math.max(r.y + py, Math.min(r.y + r.height - py - h, u.y));
        const z = cam.zoom * k, target = { scrollX: x / z - sx, scrollY: y / z - sy, zoom: z };
        if (!pad && (z < minZoom || !set.every(b => {
          const projected = { x: (b.x / cam.zoom - cam.scrollX + target.scrollX) * z,
            y: (b.y / cam.zoom - cam.scrollY + target.scrollY) * z, width: b.width * (z / cam.zoom), height: b.height * (z / cam.zoom) };
          return inside(projected, view) && !meets(projected, card, 4);
        }))) continue;
        const move = Math.abs(x - u.x) + Math.abs(y - u.y);
        if (!best || k > best.k + 1e-3 || Math.abs(k - best.k) <= 1e-3 && move < best.move) best = { target, k, move };
        break;
      }
    }
    return best?.target ?? null;
  };
  // 放得下的子集不比现在已经好好露出的框多（且主体本来就好好的）就不动镜头。
  const fine = (b: Rect) => inside(b, view) && !meets(b, card, 4), okNow = boxes.filter(fine).length;
  for (let n = order.length; n >= 1; n--) {
    if (n <= okNow && fine(a)) return null;
    const set = order.slice(0, n), bounds = unionOf(set);
    // 先保留舒适边距。丢弃最远框前，再用与 fine 相同的安全区和卡片间距。
    const target = fit(set, bounds, comfortable, 12) ?? fit(set, bounds, compact, 0);
    if (target) return target;
  }
  return null;
}

/** 平移+缩放动画（同 deckPanCamera 的打断规则）。 */
export function deckMoveCamera(api: ZoomApi, to: DeckCamera, opts?: { reduceMotion?: boolean; raf?: (cb: () => void) => void; now?: () => number }) {
  const raf = opts?.raf ?? ((cb: () => void) => requestAnimationFrame(cb)), now = opts?.now ?? (() => performance.now());
  const signal = beginCamera(api);
  const start = api.getAppState(), t0 = now(), ms = 320;
  const from = { scrollX: start.scrollX, scrollY: start.scrollY, zoom: Number(start.zoom.value) || 1 };
  if (opts?.reduceMotion ?? (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)) { api.updateScene({ appState: { scrollX: to.scrollX, scrollY: to.scrollY, zoom: { value: to.zoom } }, captureUpdate: 'NEVER' }); return; }
  const at = (e: number) => ({ scrollX: from.scrollX + (to.scrollX - from.scrollX) * e, scrollY: from.scrollY + (to.scrollY - from.scrollY) * e, zoom: from.zoom + (to.zoom - from.zoom) * e });
  let last = from;
  const step = () => {
    if (signal.aborted) return;
    const cur = api.getAppState();
    if (Math.abs(cur.scrollX - last.scrollX) > 0.5 || Math.abs(cur.scrollY - last.scrollY) > 0.5 || Math.abs(Number(cur.zoom.value) - last.zoom) > 1e-4) return;
    const k = Math.min(1, (now() - t0) / ms), e = 1 - (1 - k) ** 3;
    last = k >= 1 ? { ...to } : at(e);
    api.updateScene({ appState: { scrollX: last.scrollX, scrollY: last.scrollY, zoom: { value: last.zoom } }, captureUpdate: 'NEVER' });
    if (k < 1) raf(step);
  };
  raf(step);
}
