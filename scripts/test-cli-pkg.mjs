import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCliPackage } from './build-cli-pkg.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'turing-cli-pkg-'));

try {
  const result = await buildCliPackage({ outDir: temp, reuseExistingStream: true });
  assert.ok(result.moduleCount > 0, 'CLI package must include resolved runtime modules');

  const pkg = JSON.parse(readFileSync(join(temp, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'turing-draw');
  assert.equal(pkg.type, 'module');
  assert.ok(pkg.bin?.turing, 'CLI package must declare bin.turing');

  // Link ONLY declared runtime dependencies so undeclared imports fail fast.
  const tempNm = join(temp, 'node_modules');
  await mkdir(tempNm, { recursive: true });
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    const src = await realpath(join(ROOT, 'node_modules', dep));
    const dest = join(tempNm, dep);
    await mkdir(dirname(dest), { recursive: true });
    await symlink(src, dest, 'dir');
  }

  const binPath = join(temp, pkg.bin.turing);
  assert.ok(existsSync(binPath), 'built CLI bin must exist');
  assert.ok(existsSync(join(temp, 'dist-stream/index.html')), 'built CLI must bundle dist-stream viewer');
  assert.ok(existsSync(join(temp, 'SKILL.md')), 'built CLI must include SKILL.md');

  const runCli = args => execFileSync(process.execPath, [binPath, ...args], {
    cwd: temp,
    encoding: 'utf8',
    env: { ...process.env, HOME: temp },
  });

  const help = runCli(['--help']);
  assert.match(help, /turing draw/);

  const guide = runCli(['guide']);
  assert.match(guide, /turing validate .*--strict/);

  const fixture = join(ROOT, 'src/static/turing-self.json');
  const validated = runCli(['validate', fixture]);
  assert.match(validated, /valid|OK|nodes/i);

  const serveHelp = runCli(['serve', '--daemon', '--help']);
  assert.match(serveHelp, /turing draw|serve/i);

  console.log(`PASS cli-pkg: built turing-draw@${result.version} (${result.moduleCount} modules) & verified help/guide/validate/serve`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
