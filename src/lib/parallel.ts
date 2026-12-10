import type { Lesson, LessonGroup, LessonNode } from './types';

export type ParallelInfo = { kind: 'pool' | 'loop' | 'thread'; n: number | null; nLabel: string };
type Item = LessonGroup | LessonNode;

/** A declaration anywhere in the course disables guessing in every diagram. */
export function parallelInferenceEnabled(lesson: Lesson): boolean {
  if ([...lesson.nodes, ...(lesson.groups || [])].some(item => Object.hasOwn(item, 'parallel'))) return false;
  if (typeof window === 'undefined') return true;
  if (new URLSearchParams(window.location?.search ?? '').get('parallelInfer') === '0') return false;
  try { return window.localStorage?.getItem('dlParallelInfer') !== '0'; }
  catch { return true; }
}

// Keep all compatibility guesses here so the fallback can be removed together.
function inferParallel(lesson: Lesson, item: Item): { info: ParallelInfo; countNode?: LessonNode } | null {
  const countIn = (text: string, allowBareVariable = false): { n: number | null; label: string } | null => {
    const variable = text.match(/([a-z_][a-z0-9_]*)(?:\s+|\s*个\s*)(?:线程|workers?)/i)?.[1] // content-zh
      ?? (allowBareVariable ? text.match(/\b([a-z_][a-z0-9_]*_(?:workers?|threads?))\b/i)?.[1] : undefined);
    const number = text.match(/(?:默认|固定)\s*(\d+)\s*(?:个\s*)?(?:线程|workers?)?/i) // content-zh
      ?? text.match(/(\d+)\s*(?:个\s*)?(?:线程|workers?)/i); // content-zh
    if (number && Number.isSafeInteger(Number(number[1])) && Number(number[1]) > 0) {
      return { n: Number(number[1]), label: number[1] };
    }
    return variable ? { n: null, label: variable } : null;
  };
  const isGroup = 'children' in item;
  if (!isGroup && item.kind === 'note') return null;
  const label = item.label || '';
  // A later explanatory line mentioning a pool does not make the node a pool.
  const heading = isGroup ? label : label.split('\n')[0];
  if (heading.includes('线程池')) { // content-zh
    const ids = new Set(isGroup ? item.children : []);
    const candidates = lesson.nodes.filter(node => ids.has(node.id) && node.kind !== 'note' && countIn(node.label));
    const countNode = candidates.length === 1 ? candidates[0] : undefined;
    const count = countIn(label, true) ?? (countNode && countIn(countNode.label));
    return { info: { kind: 'pool', n: count?.n ?? null, nLabel: count?.label ?? '?' }, ...(countNode ? { countNode } : {}) };
  }
  if (heading.includes('事件循环')) return { info: { kind: 'loop', n: 1, nLabel: '1' } }; // content-zh
  const thread = /【线程】|线程\s*(?:[（(][^（）()]*[）)])?\s*$/; // content-zh
  if (thread.test(heading) && thread.test(label)) return { info: { kind: 'thread', n: 1, nLabel: '1' } };
  return null;
}

export function parallelInfo(lesson: Lesson, item: Item, infer = parallelInferenceEnabled(lesson)): ParallelInfo | null {
  if (item.parallel) {
    const { kind, label } = item.parallel;
    const n = item.parallel.n ?? (kind === 'pool' ? null : 1);
    return { kind, n, nLabel: label?.trim() || (n === null ? '?' : String(n)) };
  }
  return infer ? inferParallel(lesson, item)?.info ?? null : null;
}

/** The count-bearing child is only relevant to a fully inferred pool. */
export function parallelCountNode(lesson: Lesson, item: Item, infer = parallelInferenceEnabled(lesson)): LessonNode | undefined {
  return infer && !item.parallel ? inferParallel(lesson, item)?.countNode : undefined;
}
