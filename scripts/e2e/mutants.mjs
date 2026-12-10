// Rebuild isolated copies with one deliberate defect apiece; never patch this worktree.
// MUTANT_ROOT / MUTANT_OUT / E2E_OUT isolate parallel worktrees; MUTANT_BASE_CONC limits baseline load.
import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { mutations } from './mutation-cases.mjs';
import { loadSpecs, selectSpecs, e2eTimeoutMs, validateMutationCoverage } from './specs.mjs';


const specs = await loadSpecs();
validateMutationCoverage(specs, mutations);
const checkOnly = process.argv.includes('--check');
const filters = [...process.argv.slice(2).filter(arg => arg !== '--check'), ...(process.env.MUTANT_FILTER || '').split(',').filter(Boolean)];
const selected = filters.length ? mutations.filter(item => filters.some(filter => item.id.includes(filter) || item.spec.includes(filter))) : mutations;
if (!selected.length) throw new Error(`没有匹配的变异：${filters.join(', ')}`);
const selectedSpecNames = [...new Set(selected.map(item => item.spec))];

const root = resolve('.');
const tempRoot = resolve(process.env.MUTANT_ROOT || process.env.MUTANT_TMP || process.env.MUTANT_TEMP_DIR || join(tmpdir(), 'turing-mut'));
const reportDir = resolve(process.env.MUTANT_OUT || process.env.MUTANT_REPORT_DIR || '../review/mutants');
const logDir = join(reportDir, 'logs');
const screenshotDir = resolve(process.env.E2E_OUT || process.env.MUTANT_SCREENSHOT_DIR || '../review/e2e');
const markerName = '.turing-mutant-owner.json';
const requestedConcurrency = Number(process.env.MUTANT_CONC || 3);
if (!Number.isInteger(requestedConcurrency) || requestedConcurrency < 1) throw new Error('MUTANT_CONC 必须是正整数');
const concurrency = Math.min(3, requestedConcurrency);
const baselineConcurrency = Number(process.env.MUTANT_BASE_CONC || 4);
if (!Number.isInteger(baselineConcurrency) || baselineConcurrency < 1) throw new Error('MUTANT_BASE_CONC 必须是正整数');
const baselineTimeoutMs = e2eTimeoutMs(selectSpecs(specs, selectedSpecNames), baselineConcurrency);
const mutantTimeoutMs = new Map(selectedSpecNames.map(name => [name, e2eTimeoutMs(selectSpecs(specs, [name]), 1)]));
if (checkOnly) {
  console.log(`mutation preflight: ${specs.length} specs, ${mutations.length} mutations; selected ${selected.length}; baseline timeout ${baselineTimeoutMs}ms`);
  process.exit(0);
}
const modules = await realpath(resolve('node_modules'));
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG || 'C.UTF-8',
  ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}),
  ...(process.env.PORT_RANGE ? { PORT_RANGE: process.env.PORT_RANGE } : {}),
  TURING_CLOUD_SYNC: '0', VITE_TURING_MODE: 'cloud', E2E_OUT: screenshotDir,
};

const isAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
async function prepare(id) {
  const dir = join(tempRoot, id);
  try { await mkdir(dir, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let marker;
    try { marker = JSON.parse(await readFile(join(dir, markerName), 'utf8')); }
    catch (readError) { throw new Error(`${dir} 已存在但不是本工具创建的目录`, { cause: readError }); }
    if (marker.tool !== 'turing-e2e-mutants' || marker.id !== id) throw new Error(`${dir} 的归属标记无效`, { cause: error });
    if (marker.pid && isAlive(marker.pid)) throw new Error(`${dir} 正由进程 ${marker.pid} 使用`, { cause: error });
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { mode: 0o700 });
  }
  await writeFile(join(dir, markerName), JSON.stringify({ tool: 'turing-e2e-mutants', id, pid: process.pid }), { mode: 0o600 });
  await cp(root, dir, { recursive: true, filter: source => {
    const rel = relative(root, source);
    if (!rel) return true;
    const parts = rel.split(sep), top = parts[0], name = basename(source).toLowerCase();
    if (['.git', 'node_modules', 'dist', 'run', 'backups', 'logs', 'chrome-profile', '.wrangler'].includes(top)) return false;
    if (parts.some(part => part === 'node_modules' || part.startsWith('.env'))) return false;
    if (name === '.dev.vars' || name === '.npmrc' || name === 'auth.json' || name.includes('cookie') || /\.(?:pem|key|log)$/.test(name)) return false;
    return true;
  } });
  await symlink(modules, join(dir, 'node_modules'), 'dir');
  return dir;
}

async function command(cwd, commandName, args, extraEnv = {}, timeoutMs = 120_000) {
  return new Promise(resolveResult => {
    const start = Date.now();
    const child = spawn(commandName, args, { cwd, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stdout = '', stderr = '', timeout = false, killTimer;
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => {
      timeout = true;
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      }, 2_000);
    }, timeoutMs);
    const clearTimers = () => { clearTimeout(timer); clearTimeout(killTimer); };
    child.once('error', error => { clearTimers(); resolveResult({ code: null, ms: Date.now() - start, stdout, stderr: stderr + error.message, timeout }); });
    child.once('close', code => { clearTimers(); resolveResult({ code, ms: Date.now() - start, stdout, stderr, timeout }); });
  });
}

async function build(dir) {
  const vite = await command(dir, 'node_modules/.bin/vite', ['build']);
  if (vite.code !== 0 || vite.timeout) return { ok: false, log: vite.stdout + vite.stderr, error: 'vite build 失败' };
  const data = await command(dir, process.execPath, ['scripts/cloud-export.mjs', '--sample']);
  return { ok: data.code === 0 && !data.timeout, log: vite.stdout + vite.stderr + data.stdout + data.stderr,
    ...(data.code === 0 && !data.timeout ? {} : { error: '样例课程导出失败' }) };
}

function parsedResults(output) {
  return new Map([...output.matchAll(/^(PASS|FAIL) ([\w-]+) \((\d+)ms\)$/gm)].map(match => [match[2], { status: match[1], ms: Number(match[3]) }]));
}

await mkdir(tempRoot, { recursive: true, mode: 0o700 });
await mkdir(logDir, { recursive: true });
const rows = selected.map(({ id, spec, file }) => ({ id, spec, file, mutant: 'ERROR', baseline: 'ERROR' }));
let baselineError;
try {
  const baseDir = await prepare('baseline');
  const built = await build(baseDir);
  await writeFile(join(logDir, 'baseline-build.log'), built.log);
  if (!built.ok) throw new Error(built.error);
  const result = await command(baseDir, process.execPath, ['scripts/e2e/run.mjs', ...selectedSpecNames], { TIER: 'fast', CONC: String(baselineConcurrency) }, baselineTimeoutMs);
  await writeFile(join(logDir, 'baseline-e2e.log'), result.stdout + result.stderr);
  const baseline = parsedResults(result.stdout);
  for (const row of rows) row.baseline = baseline.get(row.spec)?.status || 'ERROR';
  if (result.code !== 0 || result.timeout || rows.some(row => row.baseline !== 'PASS')) baselineError = '未变异基线存在失败，见 baseline-e2e.log';
} catch (error) { baselineError = error.message; }
if (baselineError) console.error(`BASELINE ERROR: ${baselineError}`);
else console.log(`BASELINE PASS (${new Set(rows.map(row => row.spec)).size} specs, ${rows.length} 变异)`);

let index = 0;
async function worker() {
  for (;;) {
    const i = index++, mutation = selected[i], row = rows[i];
    if (!mutation) return;
    const started = Date.now();
    try {
      const dir = await prepare(mutation.id);
      const patches = [{ file: mutation.file, find: mutation.find, replace: mutation.replace }, ...(mutation.also ?? [])];
      for (const patch of patches) {
        const file = join(dir, patch.file);
        const source = await readFile(file, 'utf8');
        const first = source.indexOf(patch.find);
        if (first < 0) throw new Error(`变异文本不存在：${patch.file}`);
        if (source.indexOf(patch.find, first + patch.find.length) >= 0) throw new Error(`变异文本不唯一：${patch.file}`);
        await writeFile(file, source.slice(0, first) + patch.replace + source.slice(first + patch.find.length));
      }
      const built = await build(dir);
      await writeFile(join(logDir, `${mutation.id}-build.log`), built.log);
      if (!built.ok) throw new Error(built.error);
      const result = await command(dir, process.execPath, ['scripts/e2e/run.mjs', mutation.spec], { TIER: 'fast', CONC: '1' }, mutantTimeoutMs.get(mutation.spec));
      const log = result.stdout + result.stderr;
      await writeFile(join(logDir, `${mutation.id}-e2e.log`), log);
      const observed = parsedResults(result.stdout).get(mutation.spec)?.status;
      if (result.timeout) throw new Error('测试运行超时');
      if (result.code === 0 && observed === 'PASS') row.mutant = 'PASS';
      else if (result.code !== 0 && observed === 'FAIL' && log.includes(mutation.expected)) row.mutant = 'FAIL';
      else throw new Error(`没有观察到预期的断言失败：${mutation.expected}`);
    } catch (error) { row.error = error.message; }
    row.ms = Date.now() - started;
    console.log(`${row.mutant === 'FAIL' && row.baseline === 'PASS' ? 'KILLED' : 'ERROR'} ${row.id}: 弄坏=${row.mutant} 原样=${row.baseline} (${row.ms}ms)${row.error ? ` ${row.error}` : ''}`);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));

const markdown = ['| 变异 | spec | 弄坏时 | 原样时 |', '| --- | --- | --- | --- |',
  ...rows.map(row => `| ${row.id} | ${row.spec} | ${row.mutant} | ${row.baseline} |`), ''].join('\n');
await writeFile(join(reportDir, 'report.md'), markdown);
await writeFile(join(reportDir, 'report.json'), JSON.stringify({ baselineError: baselineError || null, results: rows }, null, 2) + '\n');
console.log(`\n${markdown}`);
if (baselineError || rows.some(row => row.mutant !== 'FAIL' || row.baseline !== 'PASS')) process.exitCode = 1;
