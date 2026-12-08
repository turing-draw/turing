import type { Lesson, LessonNode } from './types';

export type NoteRole = 'legend' | 'scope' | 'note';

/** 仅 note 节点参与识别；显式 role 优先，旧课程按首行兼容。 */
export function noteRole(node: Pick<LessonNode, 'kind' | 'role' | 'label'>): NoteRole {
  if (node.kind !== 'note') return 'note';
  if (node.role === 'legend' || node.role === 'scope' || node.role === 'note') return node.role;
  const first = node.label.split(/\r\n|\n|\r/, 1)[0];
  if (first === '图例') return 'legend'; // content-zh
  if (first.endsWith('范围')) return 'scope'; // content-zh
  return 'note';
}

/** 保留课程原文，只从绘图投影中移除说明块及其相连的边。 */
export function canvasLesson(lesson: Lesson): Lesson {
  const removed = new Set(lesson.nodes.filter(node => node.kind === 'note' && noteRole(node) !== 'note').map(node => node.id));
  if (!removed.size) return lesson;
  return {
    ...lesson,
    nodes: lesson.nodes.filter(node => !removed.has(node.id)),
    edges: lesson.edges.filter(edge => !removed.has(edge.from) && !removed.has(edge.to)),
    ...(lesson.groups ? { groups: lesson.groups.map(group => ({ ...group, children: group.children.filter(id => !removed.has(id)) })) } : {}),
  };
}
