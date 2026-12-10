import { existsSync, lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const preCommit = resolve(root, 'scripts/githooks/pre-commit');

if (process.env.CI || !existsSync(preCommit) || !existsSync(resolve(root, '.git'))) {
  process.exit(0);
}

const runGit = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const getConfig = args => {
  try { return runGit(['config', ...args]); }
  catch { return ''; }
};

try {
  const isLinkedWorktree = lstatSync(resolve(root, '.git')).isFile();
  const worktreeCount = runGit(['worktree', 'list', '--porcelain'])
    .split('\n')
    .filter(line => line.startsWith('worktree '))
    .length;

  if (isLinkedWorktree || worktreeCount > 1) {
    // Only enable worktreeConfig when shared config has no legacy core.worktree / core.bare=true
    // that Git requires migrating first, and scope hooksPath strictly to this worktree.
    const alreadyEnabled = getConfig(['--get', 'extensions.worktreeConfig']) === 'true';
    if (!alreadyEnabled) {
      const hasLegacyWorktree = Boolean(getConfig(['--local', '--get', 'core.worktree']));
      const isBare = getConfig(['--local', '--get', 'core.bare']) === 'true';
      if (hasLegacyWorktree || isBare) process.exit(0);
      runGit(['config', 'extensions.worktreeConfig', 'true']);
    }
    runGit(['config', '--worktree', 'core.hooksPath', 'scripts/githooks']);
  } else {
    runGit(['config', '--local', 'core.hooksPath', 'scripts/githooks']);
  }
} catch {
  // Never fail pnpm install in read-only or non-git environments (e.g. tarball snapshots).
  process.exit(0);
}
