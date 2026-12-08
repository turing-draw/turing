import { elementDiagrams } from './lesson.mjs';
import { edgeSourceStroke } from './lineStyle.ts';
import type { Lesson } from './types';

type MarkdownNode = { value?: string; properties?: { href?: unknown; 'data-reader-node'?: unknown }; children?: MarkdownNode[] };
const textOf = (node: MarkdownNode): string => node.value ?? node.children?.map(textOf).join('') ?? '';

type ListNode = { type?: string; url?: string; data?: { hProperties?: Record<string, unknown> }; children?: ListNode[] };
// Tight lists omit <p>; loose lists retain it. Decorate the <li> once in either case.
export function remarkReaderMetadata() {
  return (tree: ListNode) => {
    const visit = (node: ListNode) => {
      // view links may replace href later; retain only the object reference for matching colors.
      if (node.type === 'link' && node.url && /^node:/i.test(node.url)) {
        node.data ??= {}; node.data.hProperties ??= {}; node.data.hProperties['data-reader-node'] = node.url;
      }
      for (const child of node.children ?? []) {
        if (node.type === 'listItem' && child.type === 'paragraph') {
          child.data ??= {}; child.data.hProperties ??= {}; child.data.hProperties['data-reader-list'] = true;
        }
        visit(child);
      }
    };
    visit(tree);
  };
}

/** Presentation only: explicit prose labels and linked objects, never inferred from arrow geometry. */
export function readerEmphasis(node: MarkdownNode, lesson: Lesson, diagram: string) {
  const label = textOf(node).trim().match(/^(去程|回程|易混点|易混|注意)(?:[：:\s]|$)/u)?.[1]; // content-zh
  if (!label) return null;
  if (label !== '去程' && label !== '回程') return { kind: 'hint' as const, colors: [] }; // content-zh
  const ids = new Set<string>();
  const visit = (item: MarkdownNode) => {
    const href = item.properties?.['data-reader-node'] ?? item.properties?.href;
    if (typeof href === 'string' && /^node:/i.test(href)) {
      for (const id of href.slice(5).split(',')) {
        try { ids.add(decodeURIComponent(id.trim())); } catch { /* malformed links get no swatch */ }
      }
    }
    item.children?.forEach(visit);
  };
  visit(node);
  const diagrams = elementDiagrams(lesson);
  const edges = lesson.edges.filter(edge => diagrams.get(edge.id) === diagram && ids.has(edge.id));
  // A linked edge has an exact displayed stroke. A linked node can have several incident strokes;
  // show all of them rather than inventing one universal outbound/return color.
  const related = edges.length ? edges : lesson.edges.filter(edge => diagrams.get(edge.id) === diagram && (ids.has(edge.from) || ids.has(edge.to)));
  return { kind: label === '去程' ? 'outbound' as const : 'return' as const, // content-zh
    colors: [...new Set(related.map(edge => edgeSourceStroke(lesson, edge)))] };
}
