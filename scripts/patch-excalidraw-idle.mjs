// Excalidraw 0.18.1 keeps its collaboration laser manager on rAF even when
// there are no collaborators. Keep the local trail intact, and restart the
// manager as soon as a collaborator is added to the scene.
export function patchIdleLaser(code) {
  const frame = /onFrame\(\)\s*\{\s*this\.updateCollabTrails\(\);?\s*\}/g;
  const update = /componentDidUpdate\(([^)]*)\)\s*\{\s*this\.updateEmbeddables\(\);?/g;
  if ([...code.matchAll(frame)].length !== 1 || [...code.matchAll(update)].length !== 1) {
    throw new Error('Excalidraw laser patch no longer matches the installed version');
  }
  return code
    .replace(frame, 'onFrame(){this.updateCollabTrails();return this.app.state.collaborators.size===0}')
    .replace(update, (_match, args) => `componentDidUpdate(${args}){if(this.state.collaborators.size)this.animationFrameHandler.start(this.laserTrails);this.updateEmbeddables();`);
}

// 大元素直接画：Excalidraw 把每个元素先画到一张按 zoom×DPR 缩放的离屏 canvas（最大 16.7M 像素）再贴图。
// 我们的分组外框和长箭头很大，缩放后重建这些离屏 canvas 在低端设备上要几百毫秒到 1 秒多，
// 期间只能拉伸旧位图（先糊后清）。页面通过 globalThis.__dlDirectDraw(element, appState) 选出大元素，
// 走 Excalidraw 导出时用的「直接画到画布」分支：矢量每帧重画，任何 zoom 都清晰，也不再分配大 canvas。
const DIRECT = [
  { re: /if\(he\.generateElementShape\(e,i\),i\.isExporting\)\{/g, to: 'if(he.generateElementShape(e,i),i.isExporting||globalThis.__dlDirectDraw?.(e,a)){' },
  { re: /ShapeCache\.generateElementShape\(element, renderConfig\);\n(\s*)if \(renderConfig\.isExporting\) \{/g, to: 'ShapeCache.generateElementShape(element, renderConfig);\n$1if (renderConfig.isExporting || globalThis.__dlDirectDraw?.(element, appState)) {' },
];
export function patchDirectDraw(code) {
  let hits = 0, out = code;
  for (const { re, to } of DIRECT) { const n = [...code.matchAll(re)].length; if (n) { hits += n; out = out.replace(re, to); } }
  return { code: out, hits };
}

const EXCALIDRAW = /[/\\]@excalidraw[/\\]excalidraw[/\\]dist[/\\](?:dev|prod)[/\\][^/\\]+\.js(?:\?|$)/;
export function idleLaserPatch() {
  return {
    name: 'excalidraw-idle-laser',
    transform(code, id) {
      if (!EXCALIDRAW.test(id)) return null;
      let out = code;
      if (/[/\\]index\.js(?:\?|$)/.test(id)) out = patchIdleLaser(out);
      const direct = patchDirectDraw(out);
      if (direct.hits > 1) throw new Error('Excalidraw direct-draw patch matched more than once');
      out = direct.code;
      return out === code ? null : { code: out, map: null };
    },
  };
}
