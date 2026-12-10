import { access, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { reuseStreamBuild } from './lib/stream-build-cache.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));

export async function checkStreamAssetDirectory(directory) {
  const names = await readdir(directory);
  if (names.some(name => name.toLowerCase() === '_data')) throw new Error('Stream assets must not contain exported course data');
  await access(join(directory, 'index.html'));
}

export async function streamBuildKey({ projectRoot = root, environment = process.env, node = process.version, vite }) {
  const hash = createHash('sha256');
  const tracked = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: projectRoot })
    .toString().split('\0').filter(name => name && existsSync(join(projectRoot, name))).sort();
  hash.update(execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: projectRoot }));
  for (const name of tracked) {
    const contents = await readFile(join(projectRoot, name));
    hash.update(JSON.stringify([name, contents.length])); hash.update(contents);
  }
  // Include installed dependency graph as well as the tracked lock; no node_modules are copied between trees.
  for (const name of ['node_modules/.pnpm/lock.yaml', 'node_modules/.modules.yaml']) hash.update(await readFile(join(projectRoot, name)));
  const env = Object.fromEntries(Object.entries({ ...environment, NODE_ENV: environment.NODE_ENV || 'production' }).filter(([k]) => /^(VITE_|NODE_|BACKEND_|BROWSERSLIST)/.test(k)).sort(([a], [b]) => a.localeCompare(b)));
  hash.update(JSON.stringify({ mode: 'stream', envDir: false, node, platform: process.platform, arch: process.arch, vite, env }));
  return hash.digest('hex');
}

export async function buildStreamPreview() {
  // Disable dotenv discovery; every consumer uses the same stream configuration.
  process.env.VITE_TURING_MODE = 'stream';
  const { build, version: vite } = await import('vite');
  const coldBuild = async directory => {
    await build({ root, envDir: false, mode: 'stream', build: { outDir: directory, emptyOutDir: true } });
    await checkStreamAssetDirectory(directory);
    await writeFile(join(directory, 'stream-build.json'), JSON.stringify({ schemaVersion: 1, mode: 'stream',
      courseSource: 'authenticated-publisher', courseAssets: false, kv: false }) + '\n');
    console.log('Stream preview assets built. No deployment or course upload was performed.');
  };
  const cacheRoot = process.env.STREAM_PREVIEW_RUN_CACHE;
  if (!cacheRoot) {
    const directory = join(root, 'dist-stream');
    await coldBuild(directory); // Direct script invocation remains self-contained; never trust SKIP_BUILD.
    return directory;
  }
  const key = await streamBuildKey({ vite });
  return reuseStreamBuild({ cacheRoot, key, build: coldBuild, validate: checkStreamAssetDirectory });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await buildStreamPreview();
