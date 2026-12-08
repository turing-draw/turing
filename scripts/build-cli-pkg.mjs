import { chmod, cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildStreamPreview, checkStreamAssetDirectory } from './build-stream-preview.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT_DIR = join(ROOT, 'dist-cli');
const ENTRY = join(ROOT, 'cli/bin/turing.mjs');

const IMPORT_RE = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

async function collectModuleGraph(entryFile) {
  const visited = new Set();
  const externalPackages = new Set();
  const queue = [resolve(entryFile)];

  while (queue.length) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);

    const source = await readFile(current, 'utf8');
    for (const match of source.matchAll(IMPORT_RE)) {
      const spec = match[1] || match[2];
      if (!spec || spec.startsWith('node:')) continue;
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const target = resolve(dirname(current), spec);
        const info = await stat(target).catch(() => null);
        if (!info || !info.isFile()) {
          throw new Error(`Unresolved relative import "${spec}" from ${relative(ROOT, current)}`);
        }
        queue.push(target);
      } else {
        const parts = spec.split('/');
        const pkgName = spec.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
        externalPackages.add(pkgName);
      }
    }
  }
  return { files: [...visited].sort(), externalPackages: [...externalPackages].sort() };
}

export async function buildCliPackage({ outDir = OUT_DIR, reuseExistingStream = false } = {}) {
  const rootPkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));

  let streamDir = join(ROOT, 'dist-stream');
  if (reuseExistingStream) {
    try {
      await checkStreamAssetDirectory(streamDir);
    } catch {
      streamDir = await buildStreamPreview();
    }
  } else {
    streamDir = await buildStreamPreview();
  }

  const { files, externalPackages } = await collectModuleGraph(ENTRY);
  const dependencies = {};
  for (const pkgName of externalPackages) {
    const ver = rootPkg.dependencies?.[pkgName];
    if (!ver) {
      throw new Error(`CLI imports external package "${pkgName}" which is not listed in root package.json dependencies.`);
    }
    dependencies[pkgName] = ver;
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  for (const file of files) {
    const rel = relative(ROOT, file);
    const dest = join(outDir, rel);
    await mkdir(dirname(dest), { recursive: true });
    await cp(file, dest);
  }
  await chmod(join(outDir, 'cli/bin/turing.mjs'), 0o755);

  await cp(streamDir, join(outDir, 'dist-stream'), { recursive: true });
  await cp(join(ROOT, 'cli/README.md'), join(outDir, 'README.md'));
  await cp(join(ROOT, 'cli/SKILL.md'), join(outDir, 'SKILL.md'));
  await cp(join(ROOT, 'LICENSE'), join(outDir, 'LICENSE'));
  await cp(join(ROOT, 'THIRD_PARTY_NOTICES.md'), join(outDir, 'THIRD_PARTY_NOTICES.md'));

  const cliPkg = {
    name: 'turing-draw',
    version: rootPkg.version,
    description: 'CLI for Turing — break down complex structures into step-by-step hand-drawn Excalidraw diagrams in your browser.',
    license: rootPkg.license || 'MIT',
    type: 'module',
    homepage: 'https://turing.cztcode.com/',
    repository: {
      type: 'git',
      url: 'git+https://github.com/turing-draw/turing.git',
    },
    bugs: {
      url: 'https://github.com/turing-draw/turing/issues',
    },
    keywords: ['turing', 'excalidraw', 'diagram', 'whiteboard', 'ai-agent', 'cli', 'code-explainer'],
    engines: {
      node: '>=22',
    },
    bin: {
      turing: './cli/bin/turing.mjs',
    },
    files: [
      'cli',
      'dist-stream',
      'scripts',
      'server',
      'src',
      'worker',
      'README.md',
      'SKILL.md',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
    ],
    dependencies,
  };

  await writeFile(join(outDir, 'package.json'), JSON.stringify(cliPkg, null, 2) + '\n');

  return {
    outDir,
    version: cliPkg.version,
    moduleCount: files.length,
    dependencies,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const reuse = process.argv.includes('--reuse-stream');
  const result = await buildCliPackage({ reuseExistingStream: reuse });
  console.log(
    `Built turing-draw@${result.version} in ${relative(ROOT, result.outDir)} (${result.moduleCount} modules, deps: ${Object.keys(result.dependencies).join(', ') || 'none'}).`,
  );
}
