/**
 * CommonMark treats `**` before `[` as punctuation: in Chinese prose such as
 * 再开一个**[监听任务](node:disc)** it cannot open emphasis. Recover only the
 * exact text / link / text pattern, after parsing, without touching URLs, code,
 * escaped stars, or ordinary strong nodes. The source check distinguishes
 * escaped literal stars from delimiters already decoded by the parser.
 */
export function remarkLinkedStrong() {
  return (tree, file) => {
    const source = String(file);
    const visit = node => {
      const children = node.children;
      if (!children || node.type === 'strong') return;
      const raw = item => source.slice(item.position?.start.offset, item.position?.end.offset);
      const isLink = item => item && ['link', 'linkReference'].includes(item.type);
      for (let i = 1; i < children.length - 1; i++) {
        const before = children[i - 1];
        if (before.type !== 'text' || !before.value.endsWith('**')
          || !/(?<![\\*])\*\*$/.test(raw(before)) || !isLink(children[i])) continue;
        const recovered = [];
        let end = i;
        while (isLink(children[end])) {
          recovered.push({ type: 'strong', children: [children[end]] });
          const after = children[end + 1];
          if (after?.type === 'text' && after.value.startsWith('**') && /^\*\*(?!\*)/.test(raw(after))) {
            before.value = before.value.slice(0, -2);
            after.value = after.value.slice(2);
            children.splice(i, end - i + 1, ...recovered);
            i += recovered.length;
            break;
          }
          // With two adjacent emphasized links CommonMark may pair the middle
          // markers, making only the prose BETWEEN the links strong. Undo that
          // pairing only after finding the complete outer pair above.
          if (after?.type !== 'strong' || !/^\*\*(?!\*)[\s\S]*(?<![\\*])\*\*$/.test(raw(after))
            || !isLink(children[end + 2])) break;
          recovered.push(...after.children);
          end += 2;
        }
      }
      children.forEach(visit);
    };
    visit(tree);
  };
}
