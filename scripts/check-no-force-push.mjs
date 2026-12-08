import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

// 护栏，不是安全边界：只拦字面命令里的 git push 加强推标志。
// 不追踪变量拼接或故意混淆。动态拼出来的命令视为已知漏检。
export const forceMessage = '禁止强制推送；改用普通 git push，分支分歧先协调并保留已有历史。确实需要强推请找维护者。';

const isForceFlag = word => {
  if (word === '--force' || /^--force-with-lease(?:=.*)?$/.test(word)) return true;
  // Combined short options such as -uf / -fu. Long options (--force-if-includes) stay excluded.
  return /^-[a-zA-Z]*f[a-zA-Z]*$/.test(word);
};

function tokenize(command) {
  const words = [];
  let i = 0, word = '';
  const flush = () => { if (word) { words.push(word); word = ''; } };
  while (i < command.length) {
    const c = command[i];
    if (c === '\\' && i + 1 < command.length) { word += command[i + 1]; i += 2; continue; }
    if (c === '"' || c === "'") {
      const q = c; i++;
      while (i < command.length && command[i] !== q) {
        if (command[i] === '\\' && q !== "'" && i + 1 < command.length) { word += command[i + 1]; i += 2; }
        else word += command[i++];
      }
      if (i < command.length) i++;
      flush();
      continue;
    }
    if (/[\s()[\]{}]/.test(c)) { flush(); i++; continue; }
    word += c; i++;
  }
  flush();
  return words;
}

function splitCommands(text) {
  const commands = [];
  let start = 0, i = 0, quote = '';
  const emit = end => { const c = text.slice(start, end); if (c.trim()) commands.push({ text: c, index: start }); };
  while (i < text.length) {
    const c = text[i];
    if (c === '\\' && quote !== "'") { i += 2; continue; }
    if (quote) { if (c === quote) quote = ''; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; i++; continue; }
    if (c === '\n' || c === ';') { emit(i); start = i + 1; i++; continue; }
    if (text.startsWith('&&', i) || text.startsWith('||', i)) { emit(i); start = i + 2; i += 2; continue; }
    if (c === '|' || c === '&') { emit(i); start = i + 1; i++; continue; }
    i++;
  }
  emit(text.length);
  return commands;
}

const gitValueOptions = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

function isGitForcePush(words) {
  let i = words.findIndex(w => w === 'git' || /(?:^|\/)git$/.test(w));
  if (i < 0) return false;
  i++;
  while (i < words.length && words[i].startsWith('-')) {
    if (gitValueOptions.has(words[i])) { i += 2; continue; }
    i++;
  }
  if (words[i] !== 'push') return false;
  for (i++; i < words.length; i++) {
    if (words[i] === '--') break;
    if (isForceFlag(words[i])) return true;
  }
  return false;
}

const lineAt = (source, index) => source.slice(0, index).split('\n').length;

function maskShellComments(source) {
  const chars = source.split('');
  let quote = '';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\' && quote !== "'") { i++; continue; }
    if (quote) { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '#' && (i === 0 || /[\s;]/.test(source[i - 1]))) {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? source.length : end;
      for (let j = i; j < stop; j++) if (chars[j] !== '\n') chars[j] = ' ';
      i = stop;
    }
  }
  return chars.join('').replace(/\\\r?\n/g, match => ' '.repeat(match.length));
}

const shellHits = (text, source, index) => splitCommands(maskShellComments(text))
  .filter(cmd => isGitForcePush(tokenize(cmd.text)))
  .map(cmd => ({ line: lineAt(source, index + cmd.index), message: forceMessage }));

const staticString = node => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && !node.expressions?.length) return node.quasis.map(q => q.value.cooked ?? q.value.raw).join('');
  return null;
};

const argvWord = node => {
  const text = staticString(node);
  if (text != null) return text;
  if (node?.type === 'Literal' && node.value != null) return String(node.value);
  if (node?.type === 'Identifier') return `$${node.name}`;
  return '?';
};

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const item of value) walk(item, visit);
    else if (value && typeof value === 'object' && typeof value.type === 'string') walk(value, visit);
  }
}

function checkJs(source, extension) {
  const parsed = parseSync(`script${extension}`, source);
  const hits = [];
  const seen = new Set();
  const add = list => {
    for (const hit of list) {
      const key = `${hit.line}:${hit.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(hit);
    }
  };
  walk(parsed.program, node => {
    if (node.type === 'Literal' || node.type === 'TemplateLiteral') {
      const text = staticString(node);
      if (text != null) add(shellHits(text, source, node.start));
      return;
    }
    if (node.type === 'CallExpression') {
      const words = [];
      for (const arg of node.arguments ?? []) {
        if (arg?.type === 'ArrayExpression') {
          for (const el of arg.elements ?? []) if (el) words.push(argvWord(el));
        } else {
          const text = staticString(arg);
          if (text != null && !/[\s;|&]/.test(text)) words.push(text);
          else if (text == null && arg) words.push(argvWord(arg));
        }
      }
      if (isGitForcePush(words)) add([{ line: lineAt(source, node.start), message: forceMessage }]);
    }
  });
  return hits;
}

export function checkForcePush(source, extension = '.sh') {
  if (extension !== '.sh') return checkJs(source, extension);
  return splitCommands(maskShellComments(source)).filter(cmd => isGitForcePush(tokenize(cmd.text)))
    .map(cmd => ({ line: source.slice(0, cmd.index).split('\n').length, message: forceMessage }));
}

export async function scriptFiles() {
  const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'scripts'], { encoding: 'utf8' });
  return stdout.split('\0').filter(existsSync)
    .filter(file => /\.(?:sh|mjs|cjs|js|ts)$/.test(file) && !file.startsWith('scripts/fixtures/'));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  const errors = (files.length ? files : await scriptFiles()).flatMap(file => checkForcePush(readFileSync(file, 'utf8'), extname(file)).map(e => `${file}:${e.line}: ${e.message}`));
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
  else console.log('PASS no force push');
}
