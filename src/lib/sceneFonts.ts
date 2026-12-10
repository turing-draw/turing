// 建场景前先等画布字体就绪：Excalidraw 在创建文字元素时用 canvas 量字宽。
// 若此时 Excalifont / Xiaolai / Nunito 还没加载，量到的是后备字体（偏窄或偏宽），
// 画出来的字比元素框宽，避让和命中框都会算错（2026-11-10 重叠普查发现）。
// 字体由 Excalidraw 挂载时注册；注册前 fonts.load 会立即返回空，所以先等注册，再等加载，
// 只有全部加载成功的字形才记为就绪。总等待有上限，超时后若字体迟到完成，会通知场景缓存失效重建。
import type { Lesson } from './types';
import { canvasFontSpecs, DEFAULT_CANVAS_FONT, normalizeCanvasFont, type CanvasFontStyle } from './canvasFont.mjs';

const loadedByStyle = new Map<CanvasFontStyle, Set<string>>();
const styleReadyListeners = new Set<(style: CanvasFontStyle) => void>();
const pendingWakers = new Set<{ style: CanvasFontStyle; wake: () => void }>();
// 并行徽标（await、×N）与模块标签（▸）的字形由场景代码生成，纯中文课程也要确保拉丁/符号子集就绪。
const GENERATED_SCENE_CHARS = 'await×0123456789▸';

const registered = (fonts: FontFaceSet, family: string) => [...fonts].some(face => face.family.replace(/["']/g, '') === family);

function lessonChars(lesson: Lesson) {
  const texts = [
    lesson.title,
    ...lesson.nodes.map(n => n.label),
    ...lesson.edges.map(e => e.label || ''),
    ...(lesson.groups || []).map(g => `${g.label || ''}${g.takeaway || ''}`),
    GENERATED_SCENE_CHARS,
  ].join('');
  return [...new Set(Array.from(texts))];
}

export function onSceneFontsLoaded(listener: (style: CanvasFontStyle) => void) {
  styleReadyListeners.add(listener);
  return () => { styleReadyListeners.delete(listener); };
}

/** 切换字体风格时立即结束旧风格的慢加载等待，避免首帧被旧字体超时拖住。 */
export function cancelOtherSceneFontWaits(activeStyle: CanvasFontStyle) {
  const style = normalizeCanvasFont(activeStyle);
  for (const entry of [...pendingWakers]) {
    if (entry.style !== style) entry.wake();
  }
}

export function areSceneFontsLoaded(lesson: Lesson, fontStyle: CanvasFontStyle = DEFAULT_CANVAS_FONT) {
  const fonts = (globalThis as { document?: Document }).document?.fonts;
  if (!fonts?.load) return true;
  const loaded = loadedByStyle.get(normalizeCanvasFont(fontStyle));
  if (!loaded) return false;
  return lessonChars(lesson).every(ch => loaded.has(ch));
}

export async function sceneFontsReady(lesson: Lesson, timeoutMs = 8000, fontStyle: CanvasFontStyle = DEFAULT_CANVAS_FONT): Promise<boolean> {
  const fonts = (globalThis as { document?: Document }).document?.fonts;
  if (!fonts?.load) return true;
  const style = normalizeCanvasFont(fontStyle);
  let loaded = loadedByStyle.get(style);
  if (!loaded) {
    loaded = new Set<string>();
    loadedByStyle.set(style, loaded);
  }
  const chars = lessonChars(lesson).filter(ch => !loaded.has(ch));
  if (!chars.length) return true;
  const sample = chars.join('');
  const deadline = Date.now() + timeoutMs;
  const specs = canvasFontSpecs(style);
  let woken = false;
  let wakeWait: (() => void) | null = null;
  const waiter = { style, wake: () => { woken = true; wakeWait?.(); } };
  pendingWakers.add(waiter);
  try {
    while (!woken && !specs.every(spec => registered(fonts, spec.family)) && Date.now() < deadline) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 50);
        wakeWait = () => { clearTimeout(timer); resolve(); };
      });
      wakeWait = null;
    }
    if (woken || !specs.every(spec => registered(fonts, spec.family))) return false;
    let allOk = true;
    let settledInTime = false;
    const work = Promise.all(specs.map(spec => fonts.load(spec.descriptor, sample).catch(() => { allOk = false; return []; })))
      .then(() => {
        if (!allOk || !specs.every(spec => registered(fonts, spec.family))) return false;
        chars.forEach(ch => loaded.add(ch));
        if (!settledInTime) {
          for (const listener of styleReadyListeners) listener(style);
        }
        return true;
      });
    const remaining = Math.max(0, deadline - Date.now());
    const ok = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), remaining);
      wakeWait = () => { clearTimeout(timer); resolve(false); };
      void work.then(result => {
        clearTimeout(timer);
        settledInTime = true;
        resolve(result);
      });
    });
    return ok;
  } finally {
    pendingWakers.delete(waiter);
  }
}
