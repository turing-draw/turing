import { frameFailure } from './frame-failure.mjs';
import assert from 'node:assert/strict';
import { pointFrames } from '../../src/lib/pointFraming.ts';
import { edgePath, pathLength, pointAt, sceneToScreen } from '../../src/lib/flowMotion.ts';

const distance = (point, path) => Math.min(...path.slice(1).map((b, i) => {
  const a = path[i], dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy);
}));

// Frame association uses the planner, but geometry, visibility, author-hop
// coverage, real motion samples and original-arrow distance are checked separately.
export async function proveLocalFrame(page, lesson, point, { screenshot, out, theme, direction = 'forward', onMeasurement } = {}) {
  const snapshot = await page.evaluate(() => {
    const s = window.__dlApi.getAppState(), i = window.__dlViewInsets;
    return { elements: window.__dlApi.getSceneElements(), state: { scrollX: s.scrollX, scrollY: s.scrollY, zoom: { value: s.zoom.value },
      width: s.width, height: s.height, offsetLeft: s.offsetLeft, offsetTop: s.offsetTop }, insets: i, frameInsets: window.__dlFrameInsets,
      caption: window.__dlFrames?.count > 1 ? window.__dlFrames.label : undefined,
      status: window.__dlFrames?.count > 1 ? `取景 ${window.__dlFrames.index + 1}/${window.__dlFrames.count}` : undefined,
      captionPx: null };
  });
  const { state: s, insets: i } = snapshot, z = s.zoom.value;
  const safe = { left: 28 + i.left, right: s.width - i.right - 28, top: Math.max(84, i.top), bottom: s.height - Math.max(28, i.bottom) };
  const f = snapshot.frameInsets;
  const frames = pointFrames(lesson, snapshot.elements, point.focus, s.width - 56 - f.left - f.right, s.height - Math.max(84, f.top) - Math.max(28, f.bottom), point.demo?.map(hop => hop.edge), point.frames);
  const index = snapshot.status ? +snapshot.status.match(/取景 (\d+)/)[1] - 1 : 0;
  const local = !!snapshot.status && frames.length > 0, frame = frames[index];
  const describe = () => ({
    viewport:{width:s.width,height:s.height}, theme, step:lesson.steps.find(step=>step.id===point.id || step.points?.some(p=>p.id===point.id))?.id ?? null,
    point:typeof point.id === 'string' ? point.id : null, frame:point.frames?.[index]?.id ?? index+1, direction,
    ids:frame?.ids ?? point.focus, safe, camera:{scrollX:s.scrollX,scrollY:s.scrollY,zoom:z}, elements:snapshot.elements,
    caption:snapshot.caption, status:snapshot.status, route:frame?.route,
  });
  onMeasurement?.(describe);
  try {
    if (local) {
      assert.equal(frame.label, snapshot.caption, '实际段标题与所选段一致');
      assert.equal(snapshot.status, `取景 ${index + 1}/${frames.length}`);
    }
    if (frame?.route) {
      assert.ok(z >= .6 - 1e-6, '沿线路径镜头保留可读比例');
      const edge = lesson.edges.find(edge => edge.id === frame.route.edge);
      const original = edgePath(snapshot.elements.find(element => element.id === edge.id));
      for (const point of frame.route.points) {
        const [x, y] = sceneToScreen(point, s);
        assert.ok(x >= s.offsetLeft + safe.left - 1 && x <= s.offsetLeft + safe.right + 1 && y >= s.offsetTop + safe.top - 1 && y <= s.offsetTop + safe.bottom + 1, '本沿线镜头的全部route.points必须完整进入安全区');
        assert.ok(distance(point, original) < .01, '沿线镜头不能创造不属于原箭头的捷径');
      }
    }
    const labels = [];
    if (frame) for (const id of frame.ids.filter(id => lesson.nodes.some(node => node.id === id))) {
      const subjects = snapshot.elements.filter(e => !e.isDeleted && !e.customData?.dlDecor && !e.customData?.dlModuleChip &&
        (e.id === id || e.containerId === id || e.customData?.dlOwner === id));
      assert.ok(subjects.length, `${id}: 当前段节点必须渲染`);
      for (const e of subjects) for (const [x, y] of e.points || [[0, 0], [e.width, e.height]]) {
        const sx = (e.x + x + s.scrollX) * z, sy = (e.y + y + s.scrollY) * z;
        assert.ok(sx >= safe.left - 1 && sx <= safe.right + 1 && sy >= safe.top - 1 && sy <= safe.bottom + 1, `${id}: 当前段节点完整位于安全区`);
      }
      const text = subjects.filter(e => e.type === 'text' && e.containerId === id && !e.customData?.dlCodeName);
      assert.ok(text.length && text.every(e => e.fontSize * z >= 12 - 1e-6), `${id}: 节点文字至少 12 CSS px`);
      assert.equal(subjects.find(e => e.id === id).opacity, 100, `${id}: 高亮不能丢失`);
      labels.push({ id, px: text.map(e => e.fontSize * z) });
    }
    // 2026-11-10 跟进：演示按钮已删除，这里只证明取景几何（主体完整、字号可读、高亮不丢）。
    if (screenshot) await page.screenshot({ path: screenshot });
    assert.equal(await page.locator('button.dl-demo').count(), 0, '演示按钮已删除');
    return { index, total: frames.length, caption: snapshot.caption, captionPx: snapshot.captionPx, route: frame?.route, camera: { scrollX: s.scrollX, scrollY: s.scrollY, zoom: z }, labels, tracks: [], observedHops: [], samples: [] };
  } catch (error) { throw frameFailure(error, out, 'local-motion-proof', describe); }
}


/** Exact arc-length union on each original arrow segment, independently of the frame planner. */
export function proveAuthorGeometry(frames, point, { complete = true } = {}) {
  const tracks = frames.flatMap(frame => frame.tracks), proof = [];
  for (const [index, hop] of (point.demo || []).entries()) {
    const local = tracks.filter(track => track.hopIndex === index);
    assert.ok(local.length, `${hop.edge}: 作者hop不能漏播`);
    const original = local[0].original; let length = 0, uncoveredLength = 0;
    const gaps = [];
    for (let k = 1; k < original.length; k++) {
      const a = original[k - 1], b = original[k], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      if (len < 1e-8) continue;
      length += len;
      const intervals = [];
      for (const track of local) for (let j = 1; j < track.path.length; j++) {
        const c = track.path[j - 1], d = track.path[j];
        const cross = q => Math.abs(dx * (q[1] - a[1]) - dy * (q[0] - a[0])) / len;
        if (cross(c) > 1e-5 || cross(d) > 1e-5) continue;
        const at = q => ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (len * len);
        const u = at(c), v = at(d), lo = Math.max(0, Math.min(u, v)), hi = Math.min(1, Math.max(u, v));
        if (hi > lo + 1e-8) intervals.push([lo, hi]);
      }
      intervals.sort((a, b) => a[0] - b[0]); let end = 0;
      for (const [start, stop] of intervals) {
        if (start > end + 1e-6) { gaps.push({ segment: k - 1, from: end, to: start }); uncoveredLength += (start - end) * len; }
        end = Math.max(end, stop);
      }
      if (end < 1 - 1e-6) { gaps.push({ segment: k - 1, from: end, to: 1 }); uncoveredLength += (1 - end) * len; }
    }
    const row = { hopIndex: index, edge: hop.edge, length, uncoveredLength, geometryCoverage: length ? 1 - uncoveredLength / length : 1, gaps };
    proof.push(row);
    if (complete) assert.ok(uncoveredLength < .01, `${hop.edge}: 原折线中段仍有${uncoveredLength.toFixed(2)}场景单位未覆盖`);
  }
  return proof;
}
