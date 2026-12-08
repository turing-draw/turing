import { elementDiagrams } from './lesson.mjs';
import type { DemoHop, Lesson, LessonPoint, LessonStep } from './types';
import { canvasLesson } from './noteRole.ts';

/** 当前选择的焦点独立生效；当前图显式边优先，单节点可取直接邻边。 */
function inferredStepEdges(lesson: Lesson, step: LessonStep | undefined, point: LessonPoint | null | undefined, diagram: string) {
  if (!step) return [];
  const focus = new Set((point == null ? step.focus : point.focus) ?? []);
  if (!focus.size) return [];
  const diagrams = elementDiagrams(lesson);
  const canvas = canvasLesson(lesson);
  const edges = canvas.edges.filter(edge => diagrams.get(edge.id) === diagram);
  const byId = new Map(edges.map(edge => [edge.id, edge]));
  const explicit = [...focus].flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
  if (explicit.length) return explicit;
  const nodes = new Set(canvas.nodes.filter(node => diagrams.get(node.id) === diagram && focus.has(node.id)).map(node => node.id));
  return edges.filter(edge => nodes.size === 1
    ? nodes.has(edge.from) || nodes.has(edge.to)
    : nodes.has(edge.from) && nodes.has(edge.to));
}

/** demo 独立于 focus；重复边和每段方向原样保留，空路径不触发自动推导。 */
export function relatedStepHops(lesson: Lesson, step: LessonStep | undefined, point: LessonPoint | null | undefined, diagram: string) {
  if (!step) return [];
  const owner = point ?? step;
  if (owner.demo === undefined) return inferredStepEdges(lesson, step, point, diagram).map(edge => ({ edge, reverse: false, direction: undefined }));
  const diagrams = elementDiagrams(lesson);
  const edges = new Map(canvasLesson(lesson).edges.filter(edge => diagrams.get(edge.id) === diagram).map(edge => [edge.id, edge]));
  return owner.demo.flatMap((hop: DemoHop) => {
    const edge = edges.get(hop.edge);
    return edge ? [{ edge, reverse: hop.reverse ?? false, direction: hop.direction ?? 'unknown' }] : [];
  });
}

/** 旧调用者仍只需边对象，但也必须尊重显式禁播与作者顺序。 */
export function relatedStepEdges(lesson: Lesson, step: LessonStep | undefined, point: LessonPoint | null | undefined, diagram: string) {
  return relatedStepHops(lesson, step, point, diagram).map(hop => hop.edge);
}
