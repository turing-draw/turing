import { elementDiagrams, isOverviewPoint, stepDiagram } from "./lesson.mjs";

// 每张图记住最后看过的讲解位置（步 + 子点），手动切图时回到那里（2026-11-10 作者）。
// 内存一份，localStorage 按课程各存一份；步骤导航自动切图不读这里。
export const DIAGRAM_POSITIONS_PREFIX = "draw-learn-diagram-pos:";

export function readDiagramPositions(storage, course) {
  const map = new Map();
  if (!course) return map;
  try {
    const raw = JSON.parse(storage?.getItem(DIAGRAM_POSITIONS_PREFIX + course) ?? "null");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [diagram, value] of Object.entries(raw)) {
        if (value && Number.isSafeInteger(value.step) && (value.point === null || typeof value.point === "string")) map.set(diagram, { step: value.step, point: value.point });
      }
    }
  } catch { /* 存储不可用或内容损坏时当作没有记忆 */ }
  return map;
}

export function writeDiagramPositions(storage, course, map) {
  if (!course) return;
  try { storage?.setItem(DIAGRAM_POSITIONS_PREFIX + course, JSON.stringify(Object.fromEntries(map))); } catch { /* ignore */ }
}

// 当前讲解位置真正落在 diagram 上时才记；返回是否有变化。
export function recordDiagramPosition(map, lesson, elementIndex, position) {
  const step = lesson?.steps.find(item => item.id === position.step);
  if (!step) return false;
  const point = position.point ? step.points?.find(item => item.id === position.point) : undefined;
  if (position.point && !point) return false;
  if (stepDiagram(lesson, step, point, elementIndex) !== position.diagram) return false;
  const old = map.get(position.diagram);
  const value = { step: step.id, point: point ? point.id : null };
  if (old && old.step === value.step && old.point === value.point) return false;
  map.set(position.diagram, value);
  return true;
}

// 有效记忆、该图第一整步、只在子点出现时的第一普通子点。
export function diagramEntryPosition(map, lesson, elementIndex, diagram) {
  if (!lesson) return null;
  elementIndex ??= elementDiagrams(lesson);
  const saved = map.get(diagram);
  if (saved) {
    const step = lesson.steps.find(item => item.id === saved.step);
    const point = saved.point ? step?.points?.find(item => item.id === saved.point) : undefined;
    if (step && (!saved.point || point) && stepDiagram(lesson, step, point, elementIndex) === diagram) return { step: step.id, point: point ? point.id : null, remembered: true };
  }
  const first = lesson.steps.find(item => stepDiagram(lesson, item, undefined, elementIndex) === diagram);
  if (first) return { step: first.id, point: null, remembered: false };
  for (const step of lesson.steps) {
    const point = step.points?.find(item => !isOverviewPoint(item) && stepDiagram(lesson, step, item, elementIndex) === diagram);
    if (point) return { step: step.id, point: point.id, remembered: false };
  }
  return null;
}
