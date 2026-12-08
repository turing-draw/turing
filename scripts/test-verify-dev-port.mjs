// Exercise the gate's own port selection without starting a nested verification.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./verify.mjs', import.meta.url), 'utf8');
const declaration = source.match(/^\s*const devPort = .+;$/m)?.[0];
assert.ok(declaration, 'verify must select its optional dev server');
const dir = mkdtempSync(join(tmpdir(), 'turing-verify-port-'));
const port = env => runInNewContext(declaration + '\ndevPort', {
  process: { env }, statSync: (path, options) => statSync(join(dir, path), options),
});
try {
  assert.equal(port({}), '', 'an archive without .git has no default dev server');
  assert.equal(port({ DEV_PORT: '5190' }), '5190');
  writeFileSync(join(dir, '.git'), 'gitdir: elsewhere\n');
  assert.equal(port({}), '', 'a linked worktree does not probe the main checkout');
  rmSync(join(dir, '.git'));
  mkdirSync(join(dir, '.git'));
  assert.equal(port({}), '5180');
} finally { rmSync(dir, { recursive: true, force: true }); }
