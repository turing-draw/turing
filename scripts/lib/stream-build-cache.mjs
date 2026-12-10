// Run-scoped, content-verified publication. No stale-lock stealing and no global cache.
import { mkdir, readdir, readFile, writeFile, rename, rm, rmdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const digest = b => createHash('sha256').update(b).digest('hex');
export async function assetInventory(root, prefix = '') {
  const rows = [];
  for (const item of (await readdir(join(root, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) rows.push(...await assetInventory(root, name));
    else if (item.isFile()) rows.push([name, digest(await readFile(join(root, name)))]);
    else throw new Error(`Unexpected non-regular stream asset: ${name}`);
  }
  return rows;
}
async function readonly(root) {
  for (const item of await readdir(root, { withFileTypes: true })) {
    const path = join(root, item.name);
    if (item.isDirectory()) await readonly(path); else await chmod(path, 0o444);
  }
  await chmod(root, 0o555);
}
export async function reuseStreamBuild({ cacheRoot, key, build, validate }) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid stream build key');
  await mkdir(cacheRoot, { recursive: true });
  const lock = join(cacheRoot, '.publication-lock'), target = join(cacheRoot, key);
  const deadline = Date.now() + 60000;
  for (;;) {
    try { await mkdir(lock); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() > deadline) throw new Error('Stream build publication lock did not clear; use a new run, do not steal it', { cause: error });
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  let stage;
  try {
    let manifest;
    try { manifest = JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (manifest) {
      const directory = join(target, 'assets');
      if (manifest.key !== key || JSON.stringify(manifest.files) !== JSON.stringify(await assetInventory(directory)))
        throw new Error('Stream build cache integrity mismatch; refusing stale or modified assets');
      await validate(directory);
      console.log(`STREAM_BUILD HIT ${key}`);
      return directory;
    }
    stage = join(cacheRoot, `.stage-${randomUUID()}`);
    const directory = join(stage, 'assets');
    await mkdir(directory, { recursive: true });
    await build(directory);
    await validate(directory);
    await writeFile(join(stage, 'manifest.json'), JSON.stringify({ key, files: await assetInventory(directory) }) + '\n');
    await readonly(directory);
    await rename(stage, target); stage = undefined;
    console.log(`STREAM_BUILD COLD ${key}`);
    return join(target, 'assets');
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
    await rmdir(lock);
  }
}
