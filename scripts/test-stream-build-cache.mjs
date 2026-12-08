import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, access, rm, chmod, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { reuseStreamBuild } from './lib/stream-build-cache.mjs';
import { streamBuildKey } from './build-stream-preview.mjs';
const exec = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), 'stream-build-cache-test-'));
const cacheRoot = join(root, 'cache'), key = 'a'.repeat(64), other = 'b'.repeat(64);
const moduleUrl = new URL('./lib/stream-build-cache.mjs', import.meta.url).href;
const count = join(root, 'build-count');
const worker = `
import { reuseStreamBuild } from ${JSON.stringify(moduleUrl)};
import { access, appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
await reuseStreamBuild({ cacheRoot: ${JSON.stringify(cacheRoot)}, key: ${JSON.stringify(key)},
build: async directory => { await appendFile(${JSON.stringify(count)}, 'build\\n'); await writeFile(join(directory,'index.html'),'cold artifact'); },
validate: directory => access(join(directory,'index.html')) });`;
const validate = directory => access(join(directory, 'index.html'));
async function writable(directory) { for (const x of await readdir(directory, { withFileTypes: true })) { const p = join(directory, x.name); if (x.isDirectory()) await writable(p); else await chmod(p, 0o644); } await chmod(directory, 0o755); }
try {
  const fixture = join(root, 'source');
  await mkdir(join(fixture, 'node_modules/.pnpm'), { recursive: true });
  const git = (...args) => exec('git', args, { cwd: fixture, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  await writeFile(join(fixture, 'input.txt'), 'source-one'); await writeFile(join(fixture, 'pnpm-lock.yaml'), 'lock-one');
  await writeFile(join(fixture, 'node_modules/.pnpm/lock.yaml'), 'installed-one'); await writeFile(join(fixture, 'node_modules/.modules.yaml'), 'pnpm-fixture');
  await git('init', '--quiet', '--template='); await git('add', 'input.txt', 'pnpm-lock.yaml');
  await git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture');
  const identity = { projectRoot: fixture, environment: { VITE_TURING_MODE: 'stream' }, vite: 'fixture-vite' };
  const initial = await streamBuildKey(identity);
  for (const [name, previous] of [['input.txt', 'source-one'], ['pnpm-lock.yaml', 'lock-one'], ['node_modules/.pnpm/lock.yaml', 'installed-one'], ['node_modules/.modules.yaml', 'pnpm-fixture']]) {
    await writeFile(join(fixture, name), 'changed');
    assert.notEqual(await streamBuildKey(identity), initial, `${name} must invalidate stream reuse`);
    await writeFile(join(fixture, name), previous);
  }
  assert.notEqual(await streamBuildKey({ ...identity, environment: { ...identity.environment, VITE_BUILD_PROBE: 'changed' } }), initial, 'build environment must invalidate reuse');
  assert.notEqual(await streamBuildKey({ ...identity, node: 'different-node' }), initial, 'Node version must invalidate reuse');
  assert.notEqual(await streamBuildKey({ ...identity, vite: 'different-vite' }), initial, 'Vite version must invalidate reuse');
  await Promise.all(Array.from({ length: 4 }, () => exec(process.execPath, ['--input-type=module', '-e', worker])));
  assert.equal((await readFile(count, 'utf8')).trim().split('\n').length, 1, 'same-key concurrent callers must build exactly once');
  const original = await reuseStreamBuild({ cacheRoot, key, build: () => assert.fail('cache hit must not rebuild'), validate });
  assert.equal(await readFile(join(original, 'index.html'), 'utf8'), 'cold artifact');
  const changed = await reuseStreamBuild({ cacheRoot, key: other, build: directory => writeFile(join(directory, 'index.html'), 'changed key artifact'), validate });
  assert.notEqual(changed, original, 'changed source/config/dependency key must publish a distinct directory');
  assert.equal(await readFile(join(changed, 'index.html'), 'utf8'), 'changed key artifact');
  assert.equal(await readFile(join(original, 'index.html'), 'utf8'), 'cold artifact', 'new-key build must not overwrite existing readers');
  await chmod(join(original, 'index.html'), 0o644);
  await writeFile(join(original, 'index.html'), 'corrupted artifact');
  await assert.rejects(reuseStreamBuild({ cacheRoot, key, build: () => assert.fail('corruption must not trigger destructive rebuild'), validate }), /integrity mismatch/, 'modified cache must be rejected rather than silently reused');
  const failedKey = 'c'.repeat(64);
  await assert.rejects(reuseStreamBuild({ cacheRoot, key: failedKey, build: () => { throw new Error('synthetic build failure'); }, validate }), /synthetic build failure/);
  await assert.rejects(access(join(cacheRoot, failedKey)), { code: 'ENOENT' }, 'a failed build must never publish an artifact');
  console.log('PASS stream build cache: cross-process exactly-once, key isolation, old-reader preservation, corruption rejection, atomic failed publication');
} finally { await writable(root); await rm(root, { recursive: true, force: true }); }
