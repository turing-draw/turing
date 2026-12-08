import type { Lesson, LessonGroup, LessonNode } from './types';
import { elementDiagrams } from './lesson.mjs';
import { colors } from './lineStyle';
import { canvasLesson } from './noteRole';

export type ModuleChip = {
  owner: string;
  ownerType: 'node' | 'group';
  target: string;
  name: string;
  color: string;
  step: number;
};

/** 标签只取标题首行，去掉模块编号或类型前缀。 */
export function moduleName(element: Pick<LessonNode | LessonGroup, 'id' | 'label'>) {
  const first = (element.label ?? '').split(/\r?\n/, 1)[0].replace(/^\s*【[^】]*】\s*/, '').trim() || element.id;
  const chars = Array.from(first);
  return chars.length > 14 ? `${chars.slice(0, 14).join('')}…` : first;
}

/** 使用布局选择的第一个父组，沿父组链继承；只在节点覆盖父组时画节点标签。 */
export function moduleChips(lesson: Lesson, sub: Lesson): ModuleChip[] {
  const groups = sub.groups ?? [];
  if (![...sub.nodes, ...groups].some(item => item.module != null)) return [];
  const parents = new Map<string, string>();
  for (const group of groups) for (const child of group.children) if (!parents.has(child)) parents.set(child, group.id);
  const groupsById = new Map(groups.map(group => [group.id, group]));
  const visible = canvasLesson(lesson);
  const targets = new Map<string, LessonNode | LessonGroup>([...visible.nodes, ...(visible.groups ?? [])].map(item => [item.id, item]));
  const diagrams = elementDiagrams(lesson);
  const inherited = new Map<string, string | undefined>();
  const effective = (groupId: string, seen = new Set<string>()): string | undefined => {
    if (inherited.has(groupId)) return inherited.get(groupId);
    if (seen.has(groupId)) return undefined;
    seen.add(groupId);
    const group = groupsById.get(groupId);
    const parent = parents.get(groupId);
    const result = group?.module ?? (parent ? effective(parent, seen) : undefined);
    inherited.set(groupId, result);
    return result;
  };
  const chip = (owner: LessonNode | LessonGroup, ownerType: ModuleChip['ownerType'], targetId: string | undefined): ModuleChip | undefined => {
    if (typeof targetId !== 'string' || targetId === owner.id) return undefined;
    const target = targets.get(targetId);
    if (!target || !diagrams.has(owner.id) || diagrams.get(owner.id) === diagrams.get(targetId)) return undefined;
    return { owner: owner.id, ownerType, target: targetId, name: moduleName(target),
      color: target.color && Object.hasOwn(colors, target.color) ? target.color : 'gray', step: owner.step };
  };
  const out: ModuleChip[] = [];
  for (const group of groups) {
    const value = chip(group, 'group', effective(group.id));
    if (value) out.push(value);
  }
  for (const node of sub.nodes) {
    const parent = parents.get(node.id), groupModule = parent ? effective(parent) : undefined;
    const value = node.module ?? groupModule;
    if (value == null || value === groupModule) continue;
    const result = chip(node, 'node', value);
    if (result) out.push(result);
  }
  return out;
}

/** 色板描边加深后，浅底小字在日间及整体反相的夜间都能读清。 */
export function moduleChipColors(color: string): [string, string] {
  const [ink, background] = Object.hasOwn(colors, color) ? colors[color] : colors.gray;
  const text = `#${[1, 3, 5].map(i => Math.round(parseInt(ink.slice(i, i + 2), 16) * 0.7).toString(16).padStart(2, '0')).join('')}`;
  return [text, background];
}
