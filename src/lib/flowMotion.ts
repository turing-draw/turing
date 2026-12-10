import { darkCanvasInk } from './breathe.ts';
export type MotionPoint = readonly [number, number];
export type MotionPath = readonly MotionPoint[];
export type MotionStyle = 'process' | 'thread' | 'default';
export type MotionTrack = {
  path: MotionPath;
  color: string;
  style?: MotionStyle;
  /** Seconds from the start of this playback; equal delays run in parallel. */
  delay?: number;
  duration?: number;
  reverse?: boolean;
  /** A collision-free scene position for the retained sequence label. */
  marker?: { x: number; y: number; width: number; height: number };
  label?: string;
  direction?: 'outbound' | 'return' | 'both' | 'unknown';
};
export type MotionAppState = {
  scrollX: number;
  scrollY: number;
  zoom: { value: number };
  width: number;
  height: number;
  offsetLeft: number;
  offsetTop: number;
};
export type MotionFrame = { t: number; dots: { x: number; y: number }[] };
export type MotionDebug = { active: () => number; retained: () => number; lastFrame: () => MotionFrame };
export type MotionOptions = {
  speed?: number;
  /** Can opt into static playback; false never overrides the OS preference. */
  reducedMotion?: boolean;
  /** Keep completed paths and their labels until stop or the next playback. */
  retain?: boolean;
  onDone?: () => void;
};
export type MotionHandle = { stop: () => void };
export type MotionLayer = {
  play: (tracks: readonly MotionTrack[], opts?: MotionOptions) => MotionHandle;
  stop: () => void;
  destroy: () => void;
  /** Notify after appState changes, so reduced-motion markers follow the camera without rAF. */
  refresh: () => void;
  /** Copy completed retained paths for a local export. */
  snapshot: () => readonly MotionTrack[];
};

export const MOTION_STYLES = {
  process: { radius: 4.5, tail: 32, hollow: false },
  thread: { radius: 3, tail: 12, hollow: true },
  default: { radius: 3.5, tail: 20, hollow: false },
} as const;

/** Arrow points already describe the routed polyline, including elbowed edges. */
export function edgePath(el: { x: number; y: number; points?: MotionPath }): MotionPoint[] {
  return (el.points ?? []).map(([x, y]) => [el.x + x, el.y + y] as MotionPoint);
}

export function pathLength(path: MotionPath): number {
  let length = 0;
  for (let i = 1; i < path.length; i++) length += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  return length;
}

/** t is arc-length progress, not a segment index. Degenerate paths stay put. */
export function pointAt(path: MotionPath, t: number, reverse = false): MotionPoint {
  if (!path.length) return [0, 0];
  const progress = Math.max(0, Math.min(1, Number.isNaN(t) ? 0 : t));
  let distance = pathLength(path) * (reverse ? 1 - progress : progress);
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1], [bx, by] = path[i];
    const length = Math.hypot(bx - ax, by - ay);
    if (!length) continue;
    if (distance <= length) return [ax + (bx - ax) * distance / length, ay + (by - ay) * distance / length];
    distance -= length;
  }
  return path[path.length - 1];
}

export function sceneToScreen([x, y]: MotionPoint, state: MotionAppState): MotionPoint {
  return [(x + state.scrollX) * state.zoom.value + state.offsetLeft, (y + state.scrollY) * state.zoom.value + state.offsetTop];
}

/** Cull whole paths by their projected bounding boxes, before drawing any dots. */
export function pathIntersectsViewport(path: MotionPath, state: MotionAppState): boolean {
  if (!path.length || state.width <= 0 || state.height <= 0) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of path) {
    const [x, y] = sceneToScreen(point, state);
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return maxX >= state.offsetLeft && minX <= state.offsetLeft + state.width
    && maxY >= state.offsetTop && minY <= state.offsetTop + state.height;
}

export function motionStyleForEdge(strokeColor: string, strokeStyle = 'solid'): MotionStyle {
  const color = strokeColor.toLowerCase().trim();
  let rgb: number[] | undefined;
  if (/^#[\da-f]{6}$/i.test(color)) rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  else if (/^#[\da-f]{3}$/i.test(color)) rgb = [1, 2, 3].map(i => parseInt(color[i] + color[i], 16));
  else if (/^rgb\(/.test(color)) rgb = color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  const red = color === 'red' || !!rgb && rgb[0] > rgb[1] * 1.35 && rgb[0] > rgb[2] * 1.35;
  if (red && strokeStyle !== 'solid') return 'process';
  if (color === 'gray' || color === 'grey' || !!rgb && Math.max(...rgb) - Math.min(...rgb) <= 45) return 'thread';
  return 'default';
}

type PreparedTrack = MotionTrack & { delay: number; duration: number; length: number };
type Playback = { id: number; tracks: PreparedTrack[]; start: number; speed: number; retain: boolean; onDone?: () => void };

/** Only this overlay owns animation scheduling; it never mutates Excalidraw. */
export function createMotionLayer(container: HTMLElement, getAppState: () => MotionAppState): MotionLayer {
  const doc = container.ownerDocument;
  const view = doc.defaultView!;
  const canvas = doc.createElement('canvas');
  canvas.className = 'dl-motion-layer';
  canvas.setAttribute('aria-hidden', 'true');
  // 空闲时隐藏并缩到 1×1：不多一层合成、不占显存，也不挂 resize/scroll 监听（切图/点按不受影响）。
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '4', display: 'none' });
  canvas.width = canvas.height = 1;
  container.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  let playback: Playback | null = null;
  let staticPlayback: Playback | null = null;
  let raf: number | null = null;
  let timer: number | null = null;
  let generation = 0, destroyed = false, active = 0, attached = false;
  let rect = container.getBoundingClientRect();
  let frame: MotionFrame = { t: 0, dots: [] };
  const debug: MotionDebug = { active: () => active, retained: () => staticPlayback?.retain ? staticPlayback.tracks.length : 0,
    lastFrame: () => ({ t: frame.t, dots: frame.dots.map(dot => ({ ...dot })) }) };
  const debugWindow = view as Window & { __dlMotion?: MotionDebug };
  debugWindow.__dlMotion = debug;

  function syncCanvasSize() {
    const dpr = Number.isFinite(view.devicePixelRatio) && view.devicePixelRatio > 0 ? view.devicePixelRatio : 1;
    const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function clear(t = frame.t) {
    if (ctx) {
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.restore();
    }
    frame = { t, dots: [] };
  }

  const ink = (color: string) =>
    container.ownerDocument?.documentElement?.getAttribute('data-theme') === 'dark' ? darkCanvasInk(color) : color;

  function drawTrail(track: PreparedTrack, state: MotionAppState) {
    if (!ctx || !pathIntersectsViewport(track.path, state)) return;
    ctx.save();
    ctx.strokeStyle = ink(track.style === 'process' ? '#e03131' : track.color);
    ctx.lineWidth = 2; ctx.globalAlpha = 0.8; ctx.lineCap = 'round';
    ctx.setLineDash(track.style === 'process' ? [7, 5] : []);
    ctx.beginPath();
    track.path.forEach((point, index) => {
      const [x, y] = sceneToScreen(point, state);
      if (!index) ctx.moveTo(x - rect.left, y - rect.top); else ctx.lineTo(x - rect.left, y - rect.top);
    });
    ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    if (track.marker && track.label) {
      const [x, y] = sceneToScreen([track.marker.x, track.marker.y], state), z = Number(state.zoom.value) || 1;
      const w = track.marker.width * z, h = track.marker.height * z;
      ctx.fillStyle = ink(track.direction === 'return' ? '#fff0e2' : '#e7f2ff');
      ctx.fillRect(x - rect.left, y - rect.top, w, h);
      ctx.fillStyle = ink(track.direction === 'return' ? '#995022' : '#155b9c');
      ctx.font = `600 ${14 * z}px sans-serif`; ctx.textBaseline = 'middle';
      ctx.fillText(track.label, x - rect.left + 8 * z, y - rect.top + h / 2);
    }
    ctx.restore();
  }

  function render(run: Playback, now: number, reduced = false) {
    syncCanvasSize();
    const elapsed = (now - run.start) / 1000 * run.speed;
    clear(now - run.start);
    if (!ctx) return;
    const state = getAppState();
    ctx.save();
    ctx.beginPath();
    ctx.rect(state.offsetLeft - rect.left, state.offsetTop - rect.top, state.width, state.height);
    ctx.clip();
    for (const track of run.tracks) {
      if (run.retain && (reduced || elapsed >= track.delay + track.duration)) drawTrail(track, state);
      if (!reduced && (elapsed < track.delay || elapsed >= track.delay + track.duration)) continue;
      if (!pathIntersectsViewport(track.path, state)) continue;
      const progress = reduced ? 0.88 : (elapsed - track.delay) / track.duration;
      const [sx, sy] = sceneToScreen(pointAt(track.path, progress, track.reverse), state);
      const look = MOTION_STYLES[track.style ?? 'default'];
      ctx.strokeStyle = ctx.fillStyle = ink(track.color);
      if (!reduced) {
        const tail = look.tail / (track.length * state.zoom.value);
        ctx.lineCap = 'round'; ctx.lineWidth = look.radius * 0.8;
        for (let i = 0; i < 8; i++) {
          const a = Math.max(0, progress - tail * (1 - i / 8));
          const b = Math.max(0, progress - tail * (1 - (i + 1) / 8));
          const p = sceneToScreen(pointAt(track.path, a, track.reverse), state);
          const q = sceneToScreen(pointAt(track.path, b, track.reverse), state);
          ctx.globalAlpha = (i + 1) / 10;
          ctx.beginPath(); ctx.moveTo(p[0] - rect.left, p[1] - rect.top); ctx.lineTo(q[0] - rect.left, q[1] - rect.top); ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.beginPath(); ctx.arc(sx - rect.left, sy - rect.top, look.radius, 0, Math.PI * 2);
      if (look.hollow) { ctx.lineWidth = 1.8; ctx.stroke(); } else ctx.fill();
      if (sx >= state.offsetLeft && sx <= state.offsetLeft + state.width && sy >= state.offsetTop && sy <= state.offsetTop + state.height) frame.dots.push({ x: sx, y: sy });
    }
    ctx.restore();
  }

  function cancelSchedule() {
    if (raf !== null) view.cancelAnimationFrame(raf);
    if (timer !== null) view.clearTimeout(timer);
    raf = timer = null;
  }

  function attach() {
    if (attached || destroyed) return;
    attached = true;
    canvas.style.display = '';
    rect = container.getBoundingClientRect();
    observer?.observe(container);
    view.addEventListener('resize', onResize);
    view.addEventListener('scroll', onResize, true);
    syncCanvasSize();
  }

  function detach() {
    if (!attached) return;
    attached = false;
    observer?.disconnect();
    view.removeEventListener('resize', onResize);
    view.removeEventListener('scroll', onResize, true);
    canvas.style.display = 'none';
    canvas.width = canvas.height = 1;
    frame = { t: frame.t, dots: [] };
  }

  function stop() {
    generation++;
    cancelSchedule();
    playback = staticPlayback = null;
    active = 0;
    if (attached) { clear(); detach(); }
  }

  function tick(now: number) {
    raf = timer = null;
    const run = playback;
    if (!run || run.id !== generation || destroyed) return;
    const elapsed = (now - run.start) / 1000 * run.speed;
    const remaining = run.tracks.filter(track => elapsed < track.delay + track.duration);
    active = remaining.length;
    render(run, now);
    if (!remaining.length) {
      playback = null;
      if (run.retain) { staticPlayback = run; render(run, now, true); }
      else { clear(); detach(); }
      run.onDone?.();
      return;
    }
    if (run.id !== generation) return;
    if (remaining.some(track => elapsed >= track.delay)) raf = view.requestAnimationFrame(tick);
    else {
      const wait = (Math.min(...remaining.map(track => track.delay)) - elapsed) * 1000 / run.speed;
      timer = view.setTimeout(() => tick(view.performance.now()), Math.max(1, wait));
    }
  }

  function onResize() {
    if (destroyed) return;
    rect = container.getBoundingClientRect();
    if (playback) render(playback, view.performance.now());
    else if (staticPlayback) render(staticPlayback, view.performance.now(), true);
    else syncCanvasSize();
  }
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);

  return {
    play(tracks, opts = {}) {
      if (destroyed) return { stop() {} };
      stop();
      const id = generation;
      const handle = { stop: () => { if (id === generation) stop(); } };
      const prepared = tracks.flatMap(track => {
        const length = pathLength(track.path);
        const duration = track.duration ?? 0.6, delay = track.delay ?? 0;
        if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(delay)) return [];
        return [{ ...track, path: track.path.map(point => [...point] as MotionPoint), length, delay: Math.max(0, delay), duration }];
      });
      if (!prepared.length || !ctx) { opts.onDone?.(); return handle; }
      const speed = Number.isFinite(opts.speed) && opts.speed! > 0 ? opts.speed! : 1;
      attach();
      const run = { id, tracks: prepared, start: view.performance.now(), speed, retain: !!opts.retain, ...(opts.onDone ? { onDone: opts.onDone } : {}) };
      const reduced = opts.reducedMotion === true || (view.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
      if (reduced) {
        staticPlayback = run;
        render(run, run.start, true);
        if (!run.retain) timer = view.setTimeout(() => {
          if (id !== generation) return;
          timer = null; staticPlayback = null; clear(); detach();
        }, 1200);
        opts.onDone?.();
      } else {
        playback = run;
        tick(run.start);
      }
      return handle;
    },
    stop,
    refresh() {
      if (staticPlayback && !destroyed) render(staticPlayback, view.performance.now(), true);
    },
    snapshot() {
      if (!staticPlayback?.retain || destroyed) return [];
      return staticPlayback.tracks.map(track => ({ ...track,
        path: track.path.map(([x, y]) => [x, y] as const),
        ...(track.marker ? { marker: { ...track.marker } } : {}),
      }));
    },
    destroy() {
      if (destroyed) return;
      stop(); detach(); destroyed = true;
      canvas.remove();
      if (debugWindow.__dlMotion === debug) delete debugWindow.__dlMotion;
    },
  };
}
