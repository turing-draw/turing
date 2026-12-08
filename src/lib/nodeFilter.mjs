import { isOverviewPoint } from './lesson.mjs';

// 点框 → 它出现过的步骤（方案 B，2026-11-11）。
// 每步取「最贴近这个框」的位置：包含它、focus 最少的普通子点；同样少取靠前的；
// 没有普通子点包含它时用整步（步骤 focus 或模块图位置点）。
// refs 来自 buildRefIndex；kind=intro 只是「引入步」兜底，不算出现在该步。
export function nodeStops(lesson, refs) {
  const steps = new Map((lesson?.steps ?? []).map(step => [step.id, step]));
  const byStep = new Map();
  for (const ref of refs ?? []) {
    if (ref.kind === 'intro' || !steps.has(ref.stepId)) continue;
    const point = ref.pointId ? steps.get(ref.stepId).points?.find(item => item.id === ref.pointId) : undefined;
    // 普通子点按 focus 数排序；整步与模块图位置点排在所有普通子点之后。
    const size = point && !isOverviewPoint(point) ? new Set(point.focus ?? []).size : Infinity;
    const rank = point && !isOverviewPoint(point) ? 0 : ref.kind === 'step' ? 1 : 2;
    const best = byStep.get(ref.stepId);
    if (!best || rank < best.rank || (rank === best.rank && size < best.size)) byStep.set(ref.stepId, { ref, rank, size });
  }
  return [...byStep.values()].map(item => item.ref).sort((a, b) => a.stepId - b.stepId);
}

// 打开时先停在哪一站：当前步在其中就留在当前步，避免点框把阅读位置甩走；否则第一站。
export function initialStop(stops, currentStep) {
  if (!stops.length) return -1;
  const here = stops.findIndex(stop => stop.stepId === currentStep);
  return here >= 0 ? here : 0;
}

// 筛选态里左右只在这几站之间走，到头停住。
// index < 0：当前步不在站里（hop 只选中、不换步），左右走到当前步两侧最近的站。
export function stopNeighbors(stops, index, currentStep) {
  if (index >= 0) {
    return { previous: index > 0 ? stops[index - 1] : null, next: index < stops.length - 1 ? stops[index + 1] : null };
  }
  if (currentStep == null) return { previous: null, next: null };
  let previous = null, next = null;
  for (const stop of stops ?? []) {
    if (stop.stepId < currentStep) previous = stop;
    else if (stop.stepId > currentStep && next == null) next = stop;
  }
  return { previous, next };
}

// 当前步的步骤 focus 或任一子点 focus 里有这条边。
export function stepHasEdge(lesson, stepId, edgeId) {
  const step = lesson?.steps?.find(item => item.id === stepId);
  if (!step || !edgeId) return false;
  if ((step.focus || []).includes(edgeId)) return true;
  return (step.points || []).some(point => (point.focus || []).includes(edgeId));
}

// 从流动线 hop 到框：框的站里没有当前步时只选中框、不换步。
export function hopKeepsStep(stops, currentStep) {
  return currentStep != null && !(stops ?? []).some(stop => stop.stepId === currentStep);
}
