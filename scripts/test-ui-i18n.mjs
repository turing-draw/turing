import assert from 'node:assert/strict';
import { parseSync } from 'rolldown/utils';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { validateLesson, lessonDiagrams, compactDiagramLabels } from '../src/lib/lesson.mjs';
import { validateCourseSession } from '../src/lib/course-cache-schema.mjs';
import { sessionResponse } from '../server/session-response.mjs';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
import { messages, detectLocale, readLocale, writeLocale, t, applyDocumentLocale, LOCALE_KEY } from '../src/lib/i18n.mjs';

const han = /\p{Script=Han}/u;
const numericControls = new TextDecoder('windows-1252');

// TypeScript 7 has no JavaScript parser API. Keep source intact and mask only
// comments, respecting strings, nested templates, regex literals and JSX text.
export function scanSource(source, extension = '.ts') {
  const chars = source.split('');
  const marked = new Set();
  let i = 0;
  const mask = (start, end) => {
    const firstLine = source.slice(0, start).split('\n').length;
    source.slice(start, end).split('\n').forEach((line, offset) => {
      if (/\bcontent-zh\b/.test(line)) marked.add(firstLine + offset);
    });
    for (let p = start; p < end; p++) if (chars[p] !== '\n' && chars[p] !== '\r') chars[p] = ' ';
  };
  const comment = () => {
    const start = i;
    if (source.startsWith('//', i)) {
      i = source.indexOf('\n', i + 2);
      if (i < 0) i = source.length;
    } else {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
    }
    mask(start, i);
  };
  const quoted = quote => {
    i++;
    while (i < source.length) {
      if (source[i] === '\\') i += 2;
      else if (source[i++] === quote) break;
    }
  };
  const regexEnd = start => {
    let p = start + 1, inClass = false;
    while (p < source.length && !/[\r\n]/.test(source[p])) {
      const ch = source[p++];
      if (ch === '\\') p++;
      else if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) {
        while (/[a-z]/i.test(source[p] ?? '') && p < source.length) p++;
        return p;
      }
    }
    return null;
  };
  const template = () => {
    i++;
    while (i < source.length) {
      if (source[i] === '\\') i += 2;
      else if (source[i] === '`') { i++; return; }
      else if (source.startsWith('${', i)) { i += 2; code(true); }
      else i++;
    }
  };
  const jsx = () => {
    i++; // Opening '<', including fragments.
    while (i < source.length) {
      if (source.startsWith('/>', i)) { i += 2; return; }
      if (source[i] === '>') { i++; break; }
      if (source[i] === '"' || source[i] === "'") quoted(source[i]);
      else if (source[i] === '{') { i++; code(true); }
      else i++;
    }
    while (i < source.length) {
      if (source.startsWith('</', i)) {
        const end = source.indexOf('>', i + 2);
        i = end < 0 ? source.length : end + 1;
        return;
      }
      if (source[i] === '<' && /[A-Za-z>]/.test(source[i + 1] ?? '')) jsx();
      else if (source[i] === '{') { i++; code(true); }
      else i++;
    }
  };
  const code = (interpolation = false, script = false) => {
    let canRegex = true, braces = 0, word = '';
    const parens = [];
    while (i < source.length) {
      if (script && /^<\/script\s*>/i.test(source.slice(i))) return;
      const ch = source[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (source.startsWith('//', i) || source.startsWith('/*', i)) { comment(); continue; }
      if (ch === '"' || ch === "'") { quoted(ch); canRegex = false; continue; }
      if (ch === '`') { template(); canRegex = false; continue; }
      if (ch === '/' && canRegex) {
        const end = regexEnd(i);
        if (end !== null) { i = end; canRegex = false; continue; }
      }
      const generic = /^<[A-Za-z_$][\w$]*(?:\s+extends\b|\s*,\s*>)/.test(source.slice(i));
      if (extension === '.tsx' && ch === '<' && canRegex && !generic && /[A-Za-z>]/.test(source[i + 1] ?? '')) {
        jsx(); canRegex = false; continue;
      }
      if (/[\w$]/.test(ch)) {
        const start = i++;
        while (i < source.length && /[\w$]/.test(source[i])) i++;
        word = source.slice(start, i);
        canRegex = /^(return|throw|case|delete|void|typeof|yield|await|in|of|else|do|instanceof)$/.test(word);
        continue;
      }
      i++;
      if (ch === '(') { parens.push(/^(if|while|for|with|switch|catch)$/.test(word)); canRegex = true; }
      else if (ch === ')') canRegex = parens.pop() ?? false;
      else if (ch === '{') { braces++; canRegex = true; }
      else if (ch === '}') {
        if (!braces && interpolation) return;
        braces--; canRegex = true;
      } else if (ch === ']') canRegex = false;
      else if (ch === '.' || ((ch === '+' || ch === '-') && source[i] === ch)) {
        if (source[i] === ch) i++;
        canRegex = false;
      } else canRegex = true;
      word = '';
    }
  };
  const css = endTag => {
    while (i < source.length) {
      if (endTag && /^<\/style\s*>/i.test(source.slice(i))) return;
      if (source.startsWith('/*', i)) comment();
      else if (source[i] === '"' || source[i] === "'") quoted(source[i]);
      else i++;
    }
  };
  if (extension === '.css') css(false);
  else if (extension === '.html') {
    while (i < source.length) {
      if (source.startsWith('<!--', i)) {
        const start = i, end = source.indexOf('-->', i + 4);
        i = end < 0 ? source.length : end + 3; mask(start, i);
      } else if (/^<(script|style)\b/i.test(source.slice(i))) {
        const tag = /^<(script|style)\b/i.exec(source.slice(i))[1].toLowerCase();
        i = source.indexOf('>', i) + 1;
        if (!i) break;
        if (tag === 'script') code(false, true); else css(true);
      } else if (source[i] === '"' || source[i] === "'") quoted(source[i]);
      else i++;
    }
  } else code();
  const hanLines = chars.join('').split('\n').flatMap((line, index) => han.test(line) && !marked.has(index + 1) ? [index + 1] : []);
  const masked = chars.join('');
  const lang = { '.tsx': 'tsx', '.ts': 'ts', '.mjs': 'js', '.js': 'js' }[extension];
  // content-zh 标记的行是内容数据（如校验补出的缺省标题），不当作 UI 文案。
  const uiLiterals = (lang ? jsxLiterals(source, lang) : plainUiLiterals(masked, extension)).filter(item => !marked.has(item.line));
  return { hanLines, uiLiterals };
}

// Use the TSX parser already shipped with rolldown. No runtime dependency is added.
function jsxLiterals(source, lang = 'tsx') {
  const parsed = parseSync(`ui.${lang}`, source, { lang });
  assert.deepEqual(parsed.errors, [], `${lang.toUpperCase()} scanner requires valid syntax`);
  const problems = [];
  const attributes = new Set(['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'data-tip']);
  const domProps = new Set(['textContent', 'innerText', 'innerHTML', 'outerHTML', 'title', 'ariaLabel', 'ariaDescription', 'placeholder', 'alt']);
  const add = (node, value, kind, html = false) => {
    // Reuse the full named entity table without parsing surrounding Markdown.
    // Numeric HTML references also allow leading zeros and remap C1 controls.
    const decoded = (value ?? '').replace(/&(?:#(?:[xX]([\da-fA-F]+)|(\d+))|[A-Za-z][A-Za-z\d]*);/g,
      (reference, hex, decimal) => {
        if (hex !== undefined || decimal !== undefined) {
          const codepoint = parseInt(hex ?? decimal, hex !== undefined ? 16 : 10);
          if (!codepoint || codepoint > 0x10ffff || codepoint >= 0xd800 && codepoint <= 0xdfff) return '\uFFFD';
          return codepoint >= 0x80 && codepoint <= 0x9f
            ? numericControls.decode(Uint8Array.of(codepoint)) : String.fromCodePoint(codepoint);
        }
        return fromMarkdown(reference).children[0]?.children[0]?.value ?? reference;
      });
    if (html && !value) return; // innerHTML = '' 或 `${markup}` 的空静态片段：没有写死内容
    if (html) {
      // 规则：UI 代码不用静态 HTML 字符串拼界面（用 JSX 或 DOM API + 字典），所以任何字面量/模板都算违规，不做 HTML 解析。
      problems.push({ line: source.slice(0, node.start).split('\n').length, kind });
      return;
    }
    if (/\p{L}/u.test(decoded)) problems.push({ line: source.slice(0, node.start).split('\n').length, kind });
  };
  const rendered = (node, kind, html = false) => {
    if (!node) return;
    if (node.type === 'Literal' && typeof node.value === 'string') { if (!html || node.value !== '') add(node, node.value, kind, html); }
    else if (node.type === 'TemplateLiteral') {
      for (const part of node.quasis) add(part, part.value.cooked, kind, html);
      for (const part of node.expressions) rendered(part, kind, html);
    } else if (node.type === 'ConditionalExpression') {
      rendered(node.consequent, kind, html); rendered(node.alternate, kind, html);
    } else if (node.type === 'LogicalExpression' || node.type === 'BinaryExpression' && node.operator === '+') {
      rendered(node.left, kind, html); rendered(node.right, kind, html);
    } else if (node.type === 'ArrayExpression') {
      for (const item of node.elements) rendered(item, kind, html);
    } else if (['JSXExpressionContainer', 'ParenthesizedExpression', 'TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression'].includes(node.type)) {
      rendered(node.expression, kind, html);
    }
    // Calls (t/translate, authored-content formatters) and variable references
    // resolve at runtime; conditions and schema literals are not displayed copy.
  };
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    if (node.type === 'JSXText') add(node, node.value, 'JSX text');
    // DOM 文案输出：el.textContent/title/ariaLabel… = 字面量，el.setAttribute('title', 字面量)。
    if (node.type === 'AssignmentExpression' && node.operator === '=' && node.left?.type === 'MemberExpression' && !node.left.computed
      && domProps.has(node.left.property?.name)) {
      const prop = node.left.property.name;
      const html = prop === 'innerHTML' || prop === 'outerHTML';
      rendered(node.right, html ? 'static HTML' : ['textContent', 'innerText'].includes(prop) ? 'DOM text' : 'DOM attribute', html);
    }
    if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && node.callee.property?.name === 'setAttribute'
      && node.arguments?.[0]?.type === 'Literal' && attributes.has(node.arguments[0].value)) rendered(node.arguments[1], 'DOM attribute');
    if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && node.callee.property?.name === 'insertAdjacentHTML') rendered(node.arguments?.[1], 'static HTML', true);
    if (node.type === 'JSXAttribute' && attributes.has(node.name.name)) rendered(node.value, node.name.name);
    if (node.type === 'JSXElement' || node.type === 'JSXFragment') {
      for (const child of node.children) if (child.type === 'JSXExpressionContainer') rendered(child, 'JSX expression');
    }
    for (const child of Object.values(node)) if (child && typeof child === 'object') visit(child);
  };
  visit(parsed.program);
  return problems;
}



// 非 TSX 的 UI 输出位置：CSS content、HTML 文本与可访问性属性、DOM 文案赋值。只看去掉注释后的源码。
const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const hasWords = value => /\p{L}/u.test(value.replace(/&[a-z]+;|&#x?[0-9a-f]+;/gi, ''));
export function plainUiLiterals(masked, extension) {
  const found = [];
  const add = (index, kind) => found.push({ line: lineAt(masked, index), kind });
  if (extension === '.css') {
    for (const m of masked.matchAll(/(?<![\w-])content\s*:\s*(["'])((?:\\.|(?!\1).)*)\1/g)) if (hasWords(m[2])) add(m.index, 'CSS content');
  } else if (extension === '.html') {
    for (const m of masked.matchAll(/\s(aria-label|aria-description|title|alt|placeholder)\s*=\s*(["'])(.*?)\2/gi)) if (hasWords(m[3])) add(m.index, `HTML ${m[1]}`);
    const body = masked.replace(/<(script|style|title)\b[\s\S]*?<\/\1>/gi, m => m.replace(/[^\n]/g, ' '));
    for (const m of body.matchAll(/>([^<]+)</g)) if (hasWords(m[1])) add(m.index, 'HTML text');
  }
  return found;
}

function plainUiTest() {
  const bad = [
    ['.hint::after { content: "Settings"; }', '.css'],
    ['<button aria-label="Settings">x</button>', '.html'],
    ['<div>Settings</div>', '.html'],
    ['button.textContent = "Settings";', '.ts'],
    ["el.setAttribute('title', 'Settings');", '.mjs'],
    ['button.title = "Settings";', '.ts'],
    ['button.ariaLabel = "Close";', '.ts'],
    ['input.placeholder = "Search";', '.ts'],
    ["icon.innerHTML = '<span>Close</span>';", '.ts'],
    ["icon.innerHTML = '<span aria-label=\"Close\">×</span>';", '.ts'],
    ['icon.innerHTML = "<span aria-label=\\"Close\\">×</span>";', '.ts'],
    ["icon.innerHTML = '<span aria-label=Close>×</span>';", '.ts'],
    ["icon.innerHTML = '<span aria-label=\"&#67;&#108;&#111;&#115;&#101;\">×</span>';", '.ts'],
    ['const quote = /"/; button.textContent = "Settings";', '.ts'],
    ['const result = `${button.textContent = "Settings"}`;', '.ts'],
    ['const q = /`/; el.setAttribute("title", "Settings");', '.mjs'],
    ['icon.innerHTML = `<span class="${c}">Close</span>`;', '.ts'],
    ['icon.innerHTML = `<button title=Close class="${c}">×</button>`;', '.ts'],
    // 规则：UI 代码不写静态 HTML 字符串（纯图标也不例外），用 JSX 或 DOM API。
    ["icon.innerHTML = '<span aria-hidden=\"true\">×</span>';", '.ts'],
    ['icon.innerHTML = `<span class="${className}" aria-hidden="true">×</span>`;', '.ts'],
    ['icon.innerHTML = `<svg width="${w}" viewBox="0 0 ${w} 10"><path d="M0 0"/></svg>`;', '.ts'],
    ['icon.innerHTML = `<span title="${t(locale, "close")}">×</span>`;', '.ts'],
    ["icon.innerHTML = '<span data-info=\" title=Close\">×</span>';", '.ts'],
    ['icon.innerHTML = "<!-- title=Close -->×";', '.ts'],
    ["icon.innerHTML = '<span title=\"<!--Close-->\">×</span>';", '.ts'],
    ["icon.innerHTML = '<?xml version=\"1.0\"?><svg aria-hidden=\"true\"></svg>';", '.ts'],
    ["el.insertAdjacentHTML('beforeend', '<b>Close</b>');", '.ts'],
    ["el.outerHTML = '<i>×</i>';", '.ts'],
  ];
  for (const [source, ext] of bad) assert.ok(scanSource(source, ext).uiLiterals.length, `${ext}: ${source}`);
  const good = [
    ['.a::after { content: ""; } .b::before { content: "×"; } .c { justify-content: center; }', '.css'],
    ['/* content: "Settings" */', '.css'],
    ['<html><head><title>Turing</title><script>window.x = "Settings";</script></head><body><div id="root"></div></body></html>', '.html'],
    ['<!-- <div>Settings</div> -->', '.html'],
    ['tip.textContent = text; el.setAttribute("title", label);', '.ts'],
    ['// button.textContent = "Settings";', '.ts'],
    ['const diagnosticExample = \'el.textContent = "Settings";\';', '.ts'],
    ['button.title = label; input.placeholder = t(locale, "search");', '.ts'],
    ['const example = `code: ${String.raw`el.textContent = "Settings";`}`;', '.ts'],
    ['lesson.title = lesson.title || "Untitled"; // content-zh', '.mjs'],
    ["el.innerHTML = ''; el.innerHTML = html; el.insertAdjacentHTML('beforeend', markup);", '.ts'],
    ['el.innerHTML = `${markup}`;', '.ts'],
  ];
  for (const [source, ext] of good) assert.deepEqual(scanSource(source, ext).uiLiterals, [], `${ext}: ${source}`);
}

export const unmarkedHanLines = (source, extension = '.ts') => scanSource(source, extension).hanLines;

function selfTest() {
  assert.deepEqual(unmarkedHanLines('// 中文\nconst a = 1; /* 中文 */'), []);
  assert.deepEqual(unmarkedHanLines('const a = "中文"; // content-zh\nconst b = /回程/; /* content-zh */'), []);
  assert.deepEqual(unmarkedHanLines('const a = "中文";\nconst b = `中文 ${"文字"}`;'), [1, 2]);
  assert.deepEqual(unmarkedHanLines('const url = "https://example.test/中文"; // 注释'), [1]);
  assert.deepEqual(unmarkedHanLines('const a = "/* 中文 */"; const b = "// 中文";'), [1]);
  assert.deepEqual(unmarkedHanLines('const a = /[/*]中文[//]/u; // 注释'), [1]);
  assert.deepEqual(unmarkedHanLines('if (ok) /[//]/.test(x); // 中文\nconst a = x / 2; // 中文'), []);
  assert.deepEqual(unmarkedHanLines('const a = `ok ${1 /* 中文 */ + `${2 // 中文\n}`} end`;'), []);
  assert.deepEqual(unmarkedHanLines('const a = <div>{/* 中文 */}<b title="// 中文">ok</b>// 中文</div>;', '.tsx'), [1]);
  assert.deepEqual(unmarkedHanLines('const a = <div>{/* 中文 */}ok</div>;', '.tsx'), []);
  assert.deepEqual(unmarkedHanLines('const fn = <P extends { title?: string }>(p: P) => p; // 中文\nconst a = <div>中文</div>;', '.tsx'), [2]);
  assert.deepEqual(unmarkedHanLines('const a = "中文 content-zh";'), [1]);
  assert.deepEqual(unmarkedHanLines('/* content-zh\n中文 */\nconst a = "中文";'), [3]);
  assert.deepEqual(unmarkedHanLines('/* 中文 */\na::after { content: "// 中文"; }', '.css'), [2]);
  assert.deepEqual(unmarkedHanLines('a[data-direction="回程"] {} /* content-zh */', '.css'), []);
  assert.deepEqual(unmarkedHanLines('<!-- 中文 -->\n<p title="https://example.test">中文</p>', '.html'), [2]);
  assert.deepEqual(unmarkedHanLines('<script>const a = "// 中文";</script>\n<style>/* 中文 */</style>', '.html'), [1]);
}

function filesUnder(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const full = join(path, entry.name), name = relative(root, full).replaceAll('\\', '/');
    if (name === 'src/samples' || name === 'src/lib/i18n.mjs') return [];
    return entry.isDirectory() ? filesUnder(full) : /\.(?:tsx?|mjs|css)$/.test(entry.name) ? [full] : [];
  });
}

function fileEnumerationTest() {
  const dir = mkdtempSync(join(tmpdir(), 'turing-ui-i18n-'));
  try {
    for (const file of ['base.css', 'nested/hint.css', 'nested/view.tsx', 'logic.ts', 'module.mjs', 'ignored.json']) {
      const full = join(dir, file);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, file === 'nested/hint.css' ? '.hint::after { content: "设置"; }' : '');
    }
    const files = filesUnder(dir);
    assert.deepEqual(files.map(file => relative(dir, file).replaceAll('\\', '/')).sort(),
      ['base.css', 'logic.ts', 'module.mjs', 'nested/hint.css', 'nested/view.tsx']);
    const violations = files.flatMap(file => scanSource(readFileSync(file, 'utf8'), extname(file)).hanLines);
    assert.deepEqual(violations, [1], 'enumerated CSS must reach the source scanner');
    const sources = filesUnder(join(root, 'src'));
    assert.ok(sources.includes(join(root, 'src/style.css')), 'the real browser stylesheet must be scanned');
    assert.ok(!sources.includes(join(root, 'src/lib/i18n.mjs')), 'the dictionary stays outside UI source scanning');
    assert.ok(!sources.some(file => relative(root, file).replaceAll('\\', '/').startsWith('src/samples/')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function dictionaryTest() {
  const zhKeys = Object.keys(messages.zh).sort(), enKeys = Object.keys(messages.en).sort();
  assert.deepEqual(zhKeys, enKeys, 'dictionary keys must match');
  const placeholders = value => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const key of zhKeys) {
    for (const locale of ['zh', 'en']) {
      assert.equal(typeof messages[locale][key], 'string', `${locale}.${key}`);
      assert.ok(messages[locale][key].trim(), `${locale}.${key} must not be empty`);
    }
    assert.deepEqual(placeholders(messages.zh[key]), placeholders(messages.en[key]), `${key}: interpolation mismatch`);
    assert.ok(!han.test(messages.en[key]), `en.${key} must not contain Han characters`);
    if (key.endsWith('_one')) {
      const base = key.slice(0, -4);
      assert.ok(zhKeys.includes(base), `${key} needs a plural/default message`);
      assert.deepEqual(placeholders(messages.en[key]), placeholders(messages.en[base]), `${key}: plural interpolation mismatch`);
    }
  }
  return zhKeys.length;
}

function runtimeTest() {
  for (const [language, expected] of [['zh-CN', 'zh'], ['zh-TW', 'zh'], ['en-US', 'en'], ['fr', 'en'], ['', 'en']]) {
    assert.equal(detectLocale([language]), expected);
    assert.equal(detectLocale([], language), expected);
    assert.equal(readLocale(() => undefined, { languages: [language], language }), expected);
  }
  assert.equal(detectLocale(), 'en');
  assert.equal(detectLocale(['en-US', 'zh-CN']), 'en', 'preferred language takes priority');
  assert.equal(detectLocale(['', 'zh-TW']), 'zh');
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const browser = { languages: ['zh-CN'], language: 'en-US' };
  assert.equal(readLocale(() => storage, browser), 'zh');
  writeLocale('en', () => storage);
  assert.equal(data.get(LOCALE_KEY), 'en');
  assert.equal(readLocale(() => storage, browser), 'en');
  writeLocale('zh', () => storage);
  assert.equal(readLocale(() => storage, { language: 'en-US' }), 'zh');
  for (const invalid of ['ZH', 'fr', '', 'null', '{broken']) {
    data.set(LOCALE_KEY, invalid);
    assert.equal(readLocale(() => storage, browser), 'zh');
    assert.equal(readLocale(() => storage, { language: 'en-US' }), 'en');
  }
  const denied = () => { throw new Error('storage unavailable'); };
  assert.equal(readLocale(denied, browser), 'zh');
  assert.doesNotThrow(() => writeLocale('en', denied));
  const throwingStorage = { getItem: denied, setItem: denied };
  assert.equal(readLocale(() => throwingStorage, browser), 'zh');
  assert.doesNotThrow(() => writeLocale('en', () => throwingStorage));
  assert.equal(t('en', 'stepTitle', { step: 2, title: '作者标题' }), 'Step 2 · 作者标题');
  assert.equal(t('zh', 'stepTitle', { step: 2, title: 'Author title' }), '第 2 步 · Author title');
  assert.equal(t('en', 'stepCount', { count: 1 }), '1 step');
  assert.equal(t('en', 'stepCount', { count: 0 }), '0 steps');
  assert.equal(t('en', 'stepCount', { count: 3 }), '3 steps');
  assert.equal(t('zh', 'stepCount', { count: 1 }), '1 步');
  assert.equal(t('zh', 'stepCount', { count: 3 }), '3 步');
  assert.equal(t('en', 'queuedSteps', { count: 1 }), '1 step queued');
  assert.equal(t('en', 'filterStatus', { name: '$& {count}', count: 2 }), '$& {count} appears in 2 steps', 'insertions are not re-interpolated');
  const doc = { documentElement: { lang: '' }, title: '' };
  applyDocumentLocale('zh', 'pageTitle', doc);
  assert.deepEqual(doc, { documentElement: { lang: 'zh-CN' }, title: messages.zh.pageTitle });
  applyDocumentLocale('en', 'snapshotTitle', doc);
  assert.deepEqual(doc, { documentElement: { lang: 'en' }, title: messages.en.snapshotTitle });
}

function contentTitleTest() {
  const raw = { nodes: [{ id: 'n', label: '作者节点', step: 1 }], edges: [],
    steps: [{ id: 1, points: [{ id: 'p', focus: ['n'] }] }] };
  const normalized = validateLesson(raw);
  assert.equal(normalized.title, '未命名图解', 'server defaults stay Chinese');
  assert.equal(normalized.steps[0].title, '第 1 步');
  assert.equal(normalized.steps[0].points[0].title, '第 1 点');
  const response = JSON.parse(JSON.stringify(sessionResponse({ sessionId: 'title-test', lesson: raw })));
  assert.equal(response.lessonError, null);
  const streamed = validateCourseSession({ sessionId: 'title-test', lesson: raw });
  const cached = JSON.parse(JSON.stringify(streamed));
  for (const lesson of [validateLesson(normalized), validateLesson(JSON.parse(JSON.stringify(normalized))),
    response.lesson, validateLesson(response.lesson), streamed.lesson, validateCourseSession(cached).lesson]) {
    assert.equal(JSON.stringify(lesson), JSON.stringify(normalized), 'normalization and JSON boundaries preserve content titles byte for byte');
  }
  const before = JSON.stringify(normalized);
  for (const locale of ['zh', 'en']) {
    assert.equal(normalized.title, '未命名图解');
    assert.equal(normalized.steps[0].title, '第 1 步');
    assert.equal(normalized.steps[0].points[0].title, '第 1 点');
    assert.equal(lessonDiagrams(normalized, locale)[0].title, locale === 'en' ? 'Diagram' : '图');
  }
  assert.equal(JSON.stringify(normalized), before, 'rendering never edits lesson content or revision bytes');
  const authored = validateLesson({ ...raw, title: '未命名图解', steps: [{ id: 1, title: '第 1 步',
    points: [{ id: 'p', title: '第 1 点', focus: ['n'] }] }] });
  assert.equal(authored.title, '未命名图解');
  assert.equal(authored.steps[0].title, '第 1 步');
  assert.equal(authored.steps[0].points[0].title, '第 1 点');
  normalized.title = '作者后来修改的标题';
  assert.equal(validateLesson(normalized).title, normalized.title, 'authored edits remain content');
  assert.deepEqual(lessonDiagrams(normalized), [{ id: 'main', title: '图' }]);
  assert.deepEqual(lessonDiagrams(normalized, 'en'), [{ id: 'main', title: 'Diagram' }]);
  const diagrams = [{ kind: 'module' }, { kind: 'detail' }, {}];
  assert.deepEqual(compactDiagramLabels(diagrams), ['模块图', '链路图', '图3']);
  assert.deepEqual(compactDiagramLabels(diagrams, 'en'), ['Module map', 'Flow', 'Diagram 3']);
}

function jsxScannerTest() {
  const violations = [
    '<button>Settings</button>', '<div aria-label="Settings" />',
    '<div title="中文" />', '<input placeholder="Search" />', '<img alt="Diagram" />',
    '<button aria-description="Next point" />', '<button data-tip="Settings" />',
    '<button aria-label={"Settings"} />', '<div>{"Settings"}</div>',
    '<div title={`Step ${n}`} />', '<span>Fran&#231;ais</span>',
    '<div aria-label="&#83;ettings" />', '<div>中文</div>',
    '<div aria-label={on ? t("start") : "Close"} />', '<div>{on && "Settings"}</div>',
    '<div title={"Step " + n} />', '<div title={t("start") + " now"} />',
    '<span>&eacute; &Alpha; &#x41;</span>', '<span>&amp;copy;</span>',
    '<div title="&eacute;" />', '<span>&#131;</span>', '<span>&#x1d400;</span>',
  ];
  for (const source of violations) assert.ok(scanSource(`const v = ${source};`, '.tsx').uiLiterals.length, source);
  for (const source of [
    '<button aria-label={t("settings")}>{t("settings")}</button>',
    '<div>{/* Settings 中文 */}<span>☀ × · →</span>{title}</div>',
    '<span>&times; &middot; &#215;</span>',
    '<span>&hellip;</span>', '<span>&mdash;</span>', '<span>&copy; 2026</span>',
    '<span>&NotEqualTilde; &NewLine; &Tab; &#x1f680; &#169; &#X2026;</span>',
    '<span>&#x00000002026; &#0000000000169; &#0; &#xD800; &#x110000;</span>',
    '<div title="&hellip; &mdash; &copy; 2026" />',
    '<a href="https://example.test" className="foo">{authorTitle}</a>',
    '<div title={title} aria-label={on ? t("start") : t("close")} />',
    '<div title={mode === "module" ? title : t("start")} />',
    '<div title={"×"}>{"·"}</div>',
  ]) assert.deepEqual(scanSource(`const v = ${source};`, '.tsx').uiLiterals, [], source);
  assert.deepEqual(scanSource('// <button>Settings</button>\nconst a = "<div>Settings</div>";', '.tsx').uiLiterals, []);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  selfTest(); fileEnumerationTest(); jsxScannerTest(); plainUiTest(); runtimeTest(); contentTitleTest();
  const keyCount = dictionaryTest();
  const files = filesUnder(join(root, 'src'));
  files.push(join(root, 'index.html'), join(root, 'snapshot.html'));
  const errors = files.sort().flatMap(file => {
    const result = scanSource(readFileSync(file, 'utf8'), extname(file));
    return [...result.hanLines.map(line => `${relative(root, file)}:${line}: unmarked Han`),
      ...result.uiLiterals.map(({ line, kind }) => `${relative(root, file)}:${line}: hardcoded ${kind}`)];
  });
  if (errors.length) {
    console.error(`UI i18n violations: use useT() / t(locale, key, vars); put UI copy in src/lib/i18n.mjs (authored content: content-zh).\n${errors.join('\n')}`);
    process.exitCode = 1;
  } else console.log(`PASS UI i18n: ${keyCount} keys per locale; runtime/scanner self-tests; ${files.length} source files`);
}
