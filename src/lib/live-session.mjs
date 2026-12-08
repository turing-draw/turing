import { lessonDiagrams, stepDiagram } from "./lesson.mjs";

// 手动切图尚在取景时，记住目标而不是中途的插值；新图还没有目标则稍后重新取总览。
export function cameraForHistory(diagram, current, pending) {
  return pending?.diagram === diagram ? pending.camera : current;
}

// 尚未绘制的连续推送合并新增 ID；删除的元素不进入最终动画。
export function liveAppearIds(previous, next, { previousSessionId, sessionId, renderedSessionId }, pending) {
  if (!previous || !sessionId || previousSessionId !== sessionId || renderedSessionId !== sessionId) return undefined;
  const ids = lesson => [...lesson.nodes, ...lesson.edges, ...(lesson.groups || [])].map(element => element.id);
  const oldIds = new Set(ids(previous)), nextIds = new Set(ids(next));
  const added = new Set();
  for (const id of pending || []) if (nextIds.has(id)) added.add(id);
  for (const id of nextIds) if (!oldIds.has(id)) added.add(id);
  return added.size ? added : undefined;
}

// 替换课程时保留已有位置；被删除的步骤、子点和图按旧下标夹到合法范围。
export function livePosition(previous, next, { step, point, diagram }) {
  const nextStep = next.steps.length ? Math.max(1, Math.min(step || 1, next.steps.length)) : 1;
  const target = next.steps.find(s => s.id === nextStep), points = target?.points || [];
  let nextPoint = point && points.some(p => p.id === point) ? point : null;
  if (point && !nextPoint && points.length) {
    const oldPoints = previous?.steps.find(s => s.id === step)?.points || [];
    const index = oldPoints.findIndex(p => p.id === point);
    nextPoint = points[Math.max(0, Math.min(index, points.length - 1))].id;
  }
  const diagrams = lessonDiagrams(next);
  let nextDiagram = diagram;
  if (!previous) nextDiagram = stepDiagram(next, target, points.find(p => p.id === nextPoint));
  else if (!diagrams.some(d => d.id === diagram)) {
    const index = lessonDiagrams(previous).findIndex(d => d.id === diagram);
    nextDiagram = diagrams[Math.max(0, Math.min(index, diagrams.length - 1))].id;
  }
  return { step: nextStep, point: nextPoint, diagram: nextDiagram };
}
