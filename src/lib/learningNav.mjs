import { t } from "./i18n.mjs";
import { isOverviewPoint } from './lesson.mjs';

// Chapter overviews belong to the reading sequence; diagram-only shortcuts do not.
export function readingSequence(steps, locale = "zh") {
  return steps.flatMap(step => [
    { stepId: step.id, pointId: null, label: t(locale, "stepOverview", { step: step.id }) },
    ...(step.points ?? []).filter(point => !isOverviewPoint(point)).map((point, i) => ({
      stepId: step.id, pointId: point.id, label: t(locale, "point", { step: step.id, point: i + 1 }),
    })),
  ]);
}
export function readingNeighbors(steps, stepId, pointId, locale = "zh") {
  const sequence = readingSequence(steps, locale);
  let index = sequence.findIndex(item => item.stepId === stepId && item.pointId === pointId);
  if (index < 0) index = sequence.findIndex(item => item.stepId === stepId && item.pointId === null);
  return { previous: index > 0 ? sequence[index - 1] : null, next: index >= 0 ? sequence[index + 1] ?? null : null };
}

// Left/right stays within ordinary subpoints. Overview can enter the first point,
// but no subpoint arrow goes back to an overview or crosses a chapter boundary.
export function subpointNeighbors(steps, stepId, pointId, locale = "zh") {
  const points = stepItems(steps, stepId, locale);
  const index = points.findIndex(item => item.pointId === pointId);
  return { previous: index > 0 ? points[index - 1] : null, next: points[index + 1] ?? null };
}

// 一步之内的普通子点（竖排圆点、上下键、卡片 ↑/↓ 共用）。到头停住，不跨步；
// 概览只能往下进入第一个子点，不能从子点退回概览（沿用 subpointNeighbors 的规则）。
export function stepItems(steps, stepId, locale = "zh") {
  return readingSequence(steps.filter(step => step.id === stepId), locale).filter(item => item.pointId !== null);
}
export function stepItemNeighbors(steps, stepId, pointId, locale = "zh") {
  return subpointNeighbors(steps, stepId, pointId, locale);
}
// 左右键换步时落到该步第一个子点；没有子点就停在该步概览。
export function stepEntry(steps, stepId, locale = "zh") {
  return stepItems(steps, stepId, locale)[0] ?? { stepId, pointId: null, label: t(locale, "stepOverview", { step: stepId }) };
}
