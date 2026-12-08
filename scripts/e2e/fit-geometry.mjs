// Independent screen-space measurement: scene points and actual visible DOM controls.
// Insets are returned for diagnostics only; they never define the expected visible canvas.
export function measureFitGeometry() {
  const rect = el => {
    if (!el) return null;
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    if (!r.width || !r.height || s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0
      || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return null;
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const wrap = rect(document.querySelector('.canvas-wrap'));
  const visible = { left: Math.max(0, wrap.left) + 8, right: Math.min(innerWidth, wrap.right) - 8,
    top: Math.max(0, wrap.top) + 8, bottom: Math.min(innerHeight, wrap.bottom) - 8 };
  const controls = {};
  for (const selector of ['.dl-diagram-tabs', '.dl-compact-tools', '.dl-zoom', '.dl-pr-bar', '.dl-toc', '.dl-pr-card', '.dl-pop']) {
    const r = rect(document.querySelector(selector));
    if (r) controls[selector] = r;
  }
  for (const selector of ['.dl-diagram-tabs', '.dl-compact-tools']) {
    if (controls[selector]) visible.top = Math.max(visible.top, controls[selector].bottom + 8);
  }
  for (const selector of ['.dl-zoom', '.dl-pr-bar']) {
    const r = controls[selector];
    if (!r) continue;
    if ((r.top + r.bottom) / 2 < innerHeight / 2) visible.top = Math.max(visible.top, r.bottom + 8);
    else visible.bottom = Math.min(visible.bottom, r.top - 8);
  }
  for (const selector of ['.dl-toc', '.dl-pr-card', '.dl-pop']) {
    const r = controls[selector];
    if (!r) continue;
    // Use the largest unobstructed rectangle adjoining an edge of this real occluder.
    const regions = [
      { ...visible, right: Math.min(visible.right, r.left - 8) },
      { ...visible, left: Math.max(visible.left, r.right + 8) },
      { ...visible, bottom: Math.min(visible.bottom, r.top - 8) },
      { ...visible, top: Math.max(visible.top, r.bottom + 8) },
    ];
    const area = b => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
    Object.assign(visible, regions.sort((a, b) => area(b) - area(a))[0]);
  }
  const api = window.__dlApi, s = api.getAppState(), z = Number(s.zoom.value);
  const points = api.getSceneElements().filter(el => !el.isDeleted).flatMap(el =>
    (el.points?.length ? el.points : [[0, 0], [el.width, el.height]])
      .map(([x, y]) => [(el.x + x + s.scrollX) * z + s.offsetLeft, (el.y + y + s.scrollY) * z + s.offsetTop]));
  const box = { left: Math.min(...points.map(p => p[0])), right: Math.max(...points.map(p => p[0])),
    top: Math.min(...points.map(p => p[1])), bottom: Math.max(...points.map(p => p[1])) };
  const dx = (box.left + box.right - visible.left - visible.right) / 2;
  const dy = (box.top + box.bottom - visible.top - visible.bottom) / 2;
  return { width: innerWidth, height: innerHeight, canvas: { width: s.width, height: s.height, left: s.offsetLeft, top: s.offsetTop },
    zoom: z, box, visible, dx, dy, dxPercent: dx / innerWidth * 100, dyPercent: dy / innerHeight * 100,
    controls, insets: window.__dlViewInsets, pad: window.__dlOverviewPad };
}
