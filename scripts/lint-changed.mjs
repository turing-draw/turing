import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { extname } from 'node:path';
import { scanSource } from './test-ui-i18n.mjs';
import { checkForcePush } from './check-no-force-push.mjs';
import { checkSecrets } from './check-no-secrets.mjs';
export const uiMessage = 'UI 文案请使用 useT() / t(locale, key, vars)，字典放在 src/lib/i18n.mjs；课程正文使用 content-zh 标记。';
export const uiErrors = (source, extension) => {
  const { hanLines, uiLiterals } = scanSource(source, extension);
  return [...new Set([...hanLines, ...uiLiterals.map(x => x.line)])].map(line => ({ line, message: uiMessage }));
};
export function checkChanged(files) {
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { stdio: 'inherit' });
    if (r.error) console.error(r.error.message);
    if (r.status !== 0) throw new Error(`检查失败：${cmd}（${r.status ?? r.error?.code}）`);
  };
  const source = files.filter(f => /\.(?:[cm]?js|[cm]?ts|tsx)$/.test(f) && !f.startsWith('scripts/fixtures/'));
  if (source.length) run(process.execPath, ['scripts/run-eslint.mjs', '--no-warn-ignored', '--', ...source]);
  const css = files.filter(f => f.startsWith('src/') && f.endsWith('.css'));
  if (css.length) run('pnpm', ['exec', 'stylelint', '--', ...css]);
  const errors = files.flatMap(file => {
    const text = readFileSync(file, 'utf8'), ext = extname(file);
    const ui = ((file.startsWith('src/') && !file.startsWith('src/samples/') && file !== 'src/lib/i18n.mjs' && /\.(?:tsx?|mjs|css)$/.test(file)) || ['index.html', 'snapshot.html'].includes(file)) ? uiErrors(text, ext) : [];
    const force = file.startsWith('scripts/') && !file.startsWith('scripts/fixtures/') && /\.(?:sh|mjs|cjs|js|ts)$/.test(file) ? checkForcePush(text, ext) : [];
    const secrets = checkSecrets(text, file);
    return [...ui, ...force, ...secrets].map(e => `${file}:${e.line}: ${e.message}`);
  });
  if (errors.length) throw new Error(errors.join('\n'));
}
if (process.argv[1]?.endsWith('/lint-changed.mjs')) {
  const git = async args => (await promisify(execFile)('git', args, { encoding: 'utf8' })).stdout.split('\0').filter(Boolean);
  const files = (await git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])).filter(existsSync);
  const unstaged = new Set(await git(['diff', '--name-only', '-z']));
  if (files.some(f => unstaged.has(f))) throw new Error('暂存文件还有未暂存改动；请先暂存要提交的完整版本，再运行 hook，确保检查内容与提交一致。');
  checkChanged(files);
}
