export type NoteRole = 'legend' | 'scope' | 'note';

export interface NoteRoleInput {
  kind?: string;
  role?: string;
  label?: string;
}

/** 仅 note 节点参与识别；显式 role 优先，旧数据按首行兼容。 */
export function noteRole(node: NoteRoleInput | null | undefined): NoteRole {
  if (node?.kind !== 'note') return 'note';
  if (node.role === 'legend' || node.role === 'scope' || node.role === 'note') return node.role;
  const first = String(node.label ?? '').split(/\r\n|\n|\r/, 1)[0];
  if (first === '图例') return 'legend'; // content-zh
  if (first.endsWith('范围')) return 'scope'; // content-zh
  return 'note';
}

export function isOffCanvasNote(node: NoteRoleInput | null | undefined): boolean {
  return node?.kind === 'note' && noteRole(node) !== 'note';
}

export interface CanvasLessonLike<
  N extends NoteRoleInput & { id: string } = NoteRoleInput & { id: string },
  E extends { from: string; to: string } = { from: string; to: string },
  G extends { children: string[] } = { children: string[] },
> {
  nodes: N[];
  edges: E[];
  groups?: G[];
}

/** 保留原文，只从绘图投影中移除图例/范围说明块及其相连的边。 */
export function canvasLesson<L extends CanvasLessonLike>(lesson: L): L {
  const removed = new Set(lesson.nodes.filter(isOffCanvasNote).map(node => node.id));
  if (!removed.size) return lesson;
  return {
    ...lesson,
    nodes: lesson.nodes.filter(node => !removed.has(node.id)),
    edges: lesson.edges.filter(edge => !removed.has(edge.from) && !removed.has(edge.to)),
    ...(lesson.groups
      ? { groups: lesson.groups.map(group => ({ ...group, children: group.children.filter(id => !removed.has(id)) })) }
      : {}),
  };
}
