// 每个变异只改临时副本；原 worktree 始终保持不变。
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const cases = [
  { id: 'legacy-code-validation', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: 'if (names.length < 1 || names.length > 6 || names.some(name => typeof name !== "string" || !name.trim() || length(name) > 80 || hasControls(name) || !encodable(name))) {', replace: 'if (false) {', expected: 'Missing expected exception' },
  { id: 'legacy-src-validation', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: 'if (item.src !== undefined && !parseSourceLocation(item.src))', replace: 'if (false)', expected: 'Missing expected exception' },
  { id: 'per-operation-update-validation', file: 'src/lib/lesson.mjs', test: 'scripts/test-source-fields.mjs',
    find: '      if (lesson.nodes.includes(target)) checkSourceFields("节点", { id: target.id, ...op.patch });\n      else if (lesson.edges.includes(target)) checkSourceFields("边", { id: target.id, ...op.patch });\n', replace: '', expected: '不能被后续更新掩盖' },
  { id: 'per-operation-add-node-validation', file: 'src/lib/lesson.mjs', test: 'scripts/test-source-fields.mjs',
    find: '          checkSourceFields("节点", op.node);', replace: '', expected: '不能被后续操作掩盖' },
  { id: 'per-operation-add-edge-validation', file: 'src/lib/lesson.mjs', test: 'scripts/test-source-fields.mjs',
    find: '} else checkSourceFields("边", op.edge);', replace: '}', expected: '不能被后续操作掩盖' },
  { id: 'windows-drive-root', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: 'return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}/` : trimmed || "/";', replace: 'return trimmed || "/";', expected: 'Windows 盘符根目录须保留斜杠' },
  { id: 'refs-validation', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: 'if (item.refs !== undefined) {', replace: 'if (false) {', expected: 'Missing expected exception' },
  { id: 'repository-commit-validation', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: 'if (typeof repo.commit !== "string" || !/^[a-fA-F0-9]{7,40}$/.test(repo.commit))', replace: 'if (false)', expected: 'Missing expected exception' },
  { id: 'repository-owner-hyphens', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: '!/^(?=.{1,39}$)[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/.test(repo.owner)', replace: '!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(repo.owner)', expected: 'Missing expected exception' },
  { id: 'github-path-escaping', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: 'const path = location.path.split("/").map(encode).join("/");', replace: 'const path = location.path;', expected: 'Expected values to be strictly equal' },
  { id: 'unsafe-https-host', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: 'if (url.protocol === "https:") return url.hostname === "github.com";', replace: 'if (url.protocol === "https:") return true;', expected: 'https://github.com.evil.test' },
  { id: 'ide-path-escaping', file: 'src/lib/sourceLinks.mjs', test: 'scripts/test-source-fields.mjs',
    find: 'const encodedPath = absolute.split("/").map((part, index) => index === 0 && /^[A-Za-z]:$/.test(part) ? part : encode(part)).join("/");', replace: 'const encodedPath = absolute;', expected: 'Expected values to be strictly equal' },
  { id: 'node-code-height', file: 'src/lib/groupLayoutCore.ts', test: 'scripts/test-code-layout.mjs',
    find: "const th = lines * 25 + (code ? CODE_GAP + code.split('\\n').length * 18 : 0);", replace: 'const th = lines * 25;', expected: '须为源码名留空间' },
  { id: 'edge-code-height', file: 'src/lib/groupLayoutCore.ts', test: 'scripts/test-code-layout.mjs',
    find: "const codeHeight = code ? code.split('\\n').length * 18 : 0;", replace: 'const codeHeight = 0;', expected: '边标签必须给所有源码名留高度' },
  { id: 'layout-cache-key', file: 'src/lib/groupLayoutCore.ts', test: 'scripts/test-code-layout.mjs',
    find: '...(lesson.__showCodeNames ? [sourceLabel(n.refs)] : [])', replace: '...(lesson.__showCodeNames ? [""] : [])', expected: '打开源码名时名称应进入几何缓存键' },
];
const files = ['src/lib/lesson.mjs', 'src/lib/sourceLinks.mjs', 'src/lib/types.ts', 'src/lib/groupLayoutCore.ts',
  'src/lib/groupLayout.ts', 'src/lib/layout.ts', 'src/lib/routeFix.ts', 'scripts/test-source-fields.mjs', 'scripts/test-code-layout.mjs'];
const root = resolve('.'), output = resolve(process.env.MUTANT_REPORT_DIR || '../review/code-names/mutants');
const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG || 'C.UTF-8' };
const command = (cwd, test) => spawnSync(process.execPath, [test], { cwd, env, encoding: 'utf8', timeout: 30000 });
for (const test of new Set(cases.map(item => item.test))) {
  const result = command(root, test);
  if (result.status !== 0) throw new Error(`原样测试失败：${test}\n${result.stdout}${result.stderr}`);
}
const temp = await mkdtemp(join(tmpdir(), 'turing-code-names-mutants-'));
const results = [];
try {
  for (const mutant of cases) {
    const dir = join(temp, mutant.id);
    for (const file of files) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await copyFile(join(root, file), join(dir, file));
    }
    await symlink(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
    const target = join(dir, mutant.file);
    const source = await readFile(target, 'utf8');
    if (source.split(mutant.find).length !== 2) throw new Error(`变异文本不存在或不唯一：${mutant.id}`);
    await writeFile(target, source.replace(mutant.find, mutant.replace));
    const result = command(dir, mutant.test), log = `${result.stdout}${result.stderr}`;
    const killed = result.status !== 0 && log.includes('AssertionError') && log.includes(mutant.expected);
    results.push({ id: mutant.id, test: mutant.test, result: killed ? 'KILLED' : 'ERROR' });
    console.log(`${killed ? 'KILLED' : 'ERROR'} ${mutant.id}`);
    if (!killed) console.error(log.slice(-3000));
  }
} finally { await rm(temp, { recursive: true, force: true }); }
await mkdir(output, { recursive: true });
await writeFile(join(output, 'unit-mutants.json'), JSON.stringify(results, null, 2) + '\n');
if (results.some(item => item.result !== 'KILLED')) process.exitCode = 1;
