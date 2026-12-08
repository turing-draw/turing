/** 正文和分析在界面上是同一段读物：分析（可能没有）作为普通段落接在正文后面，不加标签、不单独成块（11-11 09:28）。
 * trim 只用来判断是否为空；拼接时保留开头缩进（缩进代码块），只去掉首尾空行和末尾空白。 */
export const readerText = (...parts: (string | null | undefined)[]) =>
  parts.filter((part): part is string => !!part?.trim())
    .map(part => part.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/\s+$/, "")).join("\n\n");
