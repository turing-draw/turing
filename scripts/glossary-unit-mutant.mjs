// 在临时副本中移除未知术语检查，确认单测确实会失败。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve('.');
const dir = await mkdtemp(join(tmpdir(), 'turing-glossary-unit-mutant-'));
const run = cwd => spawnSync(process.execPath, ['scripts/test-glossary.mjs'], {
  cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, TURING_CLOUD_SYNC: '0' },
});
try {
  const baseline = run(root);
  assert.equal(baseline.status, 0, `原始单测失败：${baseline.stderr}`);
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, 'scripts', 'fixtures'), { recursive: true });
  await cp(join(root, 'src', 'lib'), join(dir, 'src', 'lib'), { recursive: true });
  await cp(join(root, 'server'), join(dir, 'server'), { recursive: true });
  await cp(join(root, 'scripts', 'test-glossary.mjs'), join(dir, 'scripts', 'test-glossary.mjs'));
  await cp(join(root, 'scripts', 'fixtures', 'glossary.json'), join(dir, 'scripts', 'fixtures', 'glossary.json'));
  await symlink(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
  const file = join(dir, 'src', 'lib', 'lesson.mjs');
  const source = await readFile(file, 'utf8');
  const target = 'else if (!Object.hasOwn(glossary, link.id))';
  assert.equal(source.split(target).length, 2, '变异代码必须恰好出现一次');
  await writeFile(file, source.replace(target, 'else if (false && !Object.hasOwn(glossary, link.id))'));
  const mutant = run(dir);
  assert.notEqual(mutant.status, 0, '关掉未知术语检查后，单测应失败');
  assert.match(mutant.stderr, /未知和空的术语引用都要报错/, '单测应因预期断言失败');
  console.log('原始单测 PASS；移除未知术语检查后单测按预期 FAIL：未知和空的术语引用都要报错');
} finally {
  await rm(dir, { recursive: true, force: true });
}
