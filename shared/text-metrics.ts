export const WRAP_W = 360;

// 仅显示层软换行：不改数据；优先在空格/标点/中文字之间断，避免把英文单词拦腰截断
const BREAK_AFTER = new Set([' ', '，', '。', '、', '；', '：', ',', ';', ':', '/', '.', '_', '）', ')', '→', '-', '=']);

export const charW = (ch: string, size: number): number =>
  (ch.charCodeAt(0) > 255 ? size : size * 0.6);

export const textW = (text: string, size = 16): number =>
  Math.max(
    0,
    ...String(text ?? '')
      .split('\n')
      .map(line => Array.from(line).reduce((w, ch) => w + charW(ch, size), 0)),
  );

export function wrapLabel(text: string, maxW = WRAP_W, size = 20): string {
  const out: string[] = [];
  for (const raw of String(text ?? '').split('\n')) {
    let line = Array.from(raw);
    while (line.length) {
      let w = 0, i = 0, lastBreak = -1;
      for (; i < line.length; i++) {
        const cw = charW(line[i], size);
        if (w + cw > maxW && i > 0) break;
        w += cw;
        const cjk = line[i].charCodeAt(0) > 255;
        const nextCjk = (line[i + 1] || '').charCodeAt(0) > 255;
        if (BREAK_AFTER.has(line[i]) || cjk || nextCjk) lastBreak = i;
      }
      if (i >= line.length) { out.push(line.join('')); break; }
      const cut = lastBreak >= Math.floor(i * 0.4) ? lastBreak + 1 : i;
      out.push(line.slice(0, cut).join('').replace(/\s+$/, ''));
      line = line.slice(cut);
      while (line[0] === ' ') line = line.slice(1);
    }
  }
  return out.join('\n');
}

export function estimateNodeWidth(node: { label?: string; shape?: string }): number {
  const wrapped = wrapLabel(String(node.label ?? ''), WRAP_W, 20);
  const tw = textW(wrapped, 20);
  if (node.shape === 'diamond') return Math.max(200, Math.ceil(tw * 1.75 + 40));
  if (node.shape === 'ellipse') return Math.max(180, Math.ceil(tw * 1.42 + 30));
  return Math.max(160, Math.ceil(tw + 44));
}
