/**
 * 讲解正文里的「取景」链接（2026-11-10 作者）：取景不再单独展示，而是把正文里
 * 提到的图中对象标成可点的链接，点一下画布切到对应取景。纯前端映射，不改课程协议：
 * 取景 i 的候选词来自它的标题（语义取景）和它包含的节点名（节点标签首行及其 / 、 + 拆分）。
 * 每景只标第一次；同一对象归最早包含它的景，词义指向不同目标时保留原文。
 */
import type { PointFrame } from './pointFraming';
import type { Lesson } from './types';

export type ViewTerm = { term: string; frame: number | null };
type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

const ASCII = /[A-Za-z0-9_]/;
const clean = (text: string) => text.replace(/^\s*【[^】]*】\s*/u, '').replace(/[*`]/g, '').trim();
const usable = (term: string) => {
  const chars = Array.from(term);
  // 太短的词（单个汉字、两个字母）会误标普通文字。
  return /[\u3400-\u9fff]/u.test(term) ? chars.length >= 2 : chars.length >= 3;
};

export function nodeTerms(label: string): string[] {
  const first = clean(label.split(/\\n|\r?\n/u, 1)[0] ?? '');
  if (!first) return [];
  const parts = first.split(/\s*(?:\/|、|\+|，|,|·|（|）|\(|\))\s*/u).map(part => part.trim()).filter(Boolean);
  return [...new Set([first, ...parts])].filter(usable);
}

export type ViewPlan = { terms: ViewTerm[]; frameIds: readonly (readonly string[])[] };
const EMPTY: ViewPlan = { terms: [], frameIds: [] };

/** 正文中的 node 链接只在同一取景包含全部目标时切景，其他对象沿用直接定位。 */
export function viewPlan(lesson: Lesson, frames: readonly PointFrame[]): ViewPlan {
  if (frames.length < 2) return EMPTY;
  return { terms: viewTerms(lesson, frames), frameIds: frames.map(frame => frame.ids) };
}

export function viewTerms(lesson: Lesson, frames: readonly PointFrame[]): ViewTerm[] {
  if (frames.length < 2) return [];
  const firstFrame = new Map<string, number>();
  const owner = new Map<string, number | null>();
  const register = (term: string, frame: number) => {
    if (!owner.has(term)) owner.set(term, frame);
    else if (owner.get(term) !== frame) owner.set(term, null);
  };
  frames.forEach((frame, index) => {
    const title = frame.id && frame.label && clean(frame.label);
    if (title && usable(title)) register(title, index);
    for (const id of frame.ids) if (!firstFrame.has(id)) firstFrame.set(id, index);
  });
  const unframed = new Set<string>();
  for (const item of [...lesson.nodes, ...(lesson.groups ?? [])]) {
    const frame = firstFrame.get(item.id);
    for (const term of nodeTerms(item.label ?? '')) {
      if (frame === undefined) unframed.add(term);
      else register(term, frame);
    }
  }
  // A conflicting name still occupies its whole span, so a shorter alias cannot link part of it.
  return [...owner].map(([term, frame]) => ({ term, frame: unframed.has(term) ? null : frame }))
    .sort((a, b) => b.term.length - a.term.length);
}

function findNext(text: string, terms: readonly ViewTerm[], linked: ReadonlySet<number>, start: number) {
  let best: { at: number; term: ViewTerm } | null = null;
  for (const term of terms) {
    if (term.frame !== null && linked.has(term.frame)) continue;
    let from = start;
    for (;;) {
      const at = text.indexOf(term.term, from);
      if (at < 0) break;
      const before = text[at - 1], after = text[at + term.term.length];
      const bounded = !(ASCII.test(term.term[0]) && before && ASCII.test(before))
        && !(ASCII.test(term.term.at(-1)!) && after && ASCII.test(after));
      if (bounded) {
        if (!best || at < best.at || (at === best.at && term.term.length > best.term.term.length)) best = { at, term };
        break;
      }
      from = at + 1;
    }
  }
  return best;
}

/** remark 插件：把第一次出现的取景词换成 `view:<序号>` 链接；不进入已有链接和代码。 */
export function remarkViewLinks(plan: ViewPlan) {
  const { terms, frameIds } = plan;
  return () => (tree: MdNode) => {
    if (!terms.length && !frameIds.length) return;
    const linked = new Set<number>();
    const visit = (node: MdNode) => {
      if (node.type === 'link' && node.url && /^node:/i.test(node.url)) {
        // 已有的图中对象链接：对象属于某个取景时，点它切到那个取景。
        const ids = node.url.slice(5).split(',').map(id => { try { return decodeURIComponent(id.trim()); } catch { return id.trim(); } });
        const frame = frameIds.findIndex(subjects => ids.every(id => subjects.includes(id)));
        if (frame >= 0) { node.url = `view:${frame}`; linked.add(frame); }
        return;
      }
      const children = node.children;
      if (!children || node.type === 'link' || node.type === 'linkReference') return;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.type !== 'text') { if (child.type !== 'inlineCode' && child.type !== 'code') visit(child); continue; }
        if (!terms.length) continue;
        const value = child.value ?? '';
        let hit = findNext(value, terms, linked, 0);
        while (hit && hit.term.frame === null) hit = findNext(value, terms, linked, hit.at + hit.term.term.length);
        if (!hit || hit.term.frame === null) continue;
        linked.add(hit.term.frame);
        const end = hit.at + hit.term.term.length;
        const pieces: MdNode[] = [];
        if (hit.at > 0) pieces.push({ type: 'text', value: value.slice(0, hit.at) });
        pieces.push({ type: 'link', url: `view:${hit.term.frame}`, children: [{ type: 'text', value: value.slice(hit.at, end) }] });
        if (end < value.length) pieces.push({ type: 'text', value: value.slice(end) });
        children.splice(i, 1, ...pieces);
        // 继续处理链接之后的剩余文字。
        i += pieces.length - (end < value.length ? 2 : 1);
      }
    };
    visit(tree);
  };
}

export const parseViewHref = (href?: string) => {
  const match = href ? /^view:(\d+)$/.exec(href) : null;
  return match ? Number(match[1]) : null;
};

/** 站外链接：http(s) 且与当前页面不同源。 */
export function isExternalHref(href: string | undefined, origin = globalThis.location?.origin ?? '') {
  if (!href || !/^https?:\/\//i.test(href)) return false;
  try { return new URL(href).origin !== origin; } catch { return false; }
}
