// 建场景前先等画布字体就绪：Excalidraw 在创建文字元素时用 canvas 量字宽。
// 若此时 Excalifont / Xiaolai 还没加载，量到的是后备字体（偏窄 3–31%），
// 画出来的字比元素框宽，避让和命中框都会算错（2026-11-10 重叠普查发现）。
// 字体由 Excalidraw 挂载时注册；注册前 fonts.load 会立即返回空，所以先等注册，再等加载，
// 只有确认加载成功的字形才记为就绪。总等待有上限，超时就按当时的字体建场景。
import type { Lesson } from './types';

const loaded = new Set<string>();
const registered = (fonts: FontFaceSet, family: string) => [...fonts].some(face => face.family.replace(/["']/g, '') === family);
export async function sceneFontsReady(lesson: Lesson, timeoutMs = 8000) {
  const fonts = (globalThis as { document?: Document }).document?.fonts;
  if (!fonts?.load) return;
  const texts = [lesson.title, ...lesson.nodes.map(n => n.label), ...lesson.edges.map(e => e.label || ''), ...(lesson.groups || []).map(g => `${g.label || ''}${g.takeaway || ''}`)].join('');
  const chars = [...new Set(Array.from(texts))].filter(ch => !loaded.has(ch));
  if (!chars.length) return;
  const sample = chars.join('');
  const deadline = Date.now() + timeoutMs;
  const families = ['Excalifont', 'Xiaolai'];
  while (!families.every(f => registered(fonts, f)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  const work = Promise.all(families.map(family => fonts.load(`20px ${family}`, sample).catch(() => [])))
    .then(() => { if (families.every(f => registered(fonts, f))) chars.forEach(ch => loaded.add(ch)); });
  await Promise.race([work, new Promise(resolve => setTimeout(resolve, Math.max(0, deadline - Date.now())))]);
}
