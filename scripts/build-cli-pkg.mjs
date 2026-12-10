import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import { buildStreamPreview, checkStreamAssetDirectory } from './build-stream-preview.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT_DIR = join(ROOT, 'dist-cli');
const ENTRY = join(ROOT, 'cli/bin/turing.mjs');

function packageNameOf(spec) {
  const parts = spec.split('/');
  return spec.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
}

async function makeWritable(rootDir) {
  await chmod(rootDir, 0o755);
  for (const entry of await readdir(rootDir, { withFileTypes: true })) {
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) await makeWritable(full);
    else if (entry.isFile()) await chmod(full, 0o644);
  }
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

  const externalPackages = new Set();
  const internalModules = new Set();
  const bundle = await rolldown({
    input: ENTRY,
    platform: 'node',
    external(source) {
      if (source.startsWith('node:')) return true;
      if (!source.startsWith('.') && !source.startsWith('/') && !source.startsWith('\0')) {
        externalPackages.add(packageNameOf(source));
        return true;
      }
      return false;
    },
    plugins: [{
      name: 'turing-cli-module-tracker',
      load(id) {
        if (!id.startsWith('\0')) internalModules.add(id);
      },
    }],
  });

  // Generate in memory and validate all external dependencies BEFORE touching outDir,
  // so a build/dependency error never destroys the previous valid artifact.
  let emitted;
  try {
    const generated = await bundle.generate({
      format: 'esm',
      codeSplitting: false,
    });
    const chunk = generated.output.find(item => item.type === 'chunk');
    if (!chunk?.code) throw new Error('Rolldown produced no CLI chunk');
    emitted = chunk.code;
  } finally {
    await bundle.close();
  }

  const dependencies = {};
  for (const pkgName of [...externalPackages].sort()) {
    const ver = rootPkg.dependencies?.[pkgName];
    if (!ver) {
      throw new Error(`CLI imports external package "${pkgName}" which is not listed in root package.json dependencies.`);
    }
    dependencies[pkgName] = ver;
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, 'cli/bin'), { recursive: true });

  const outBin = join(outDir, 'cli/bin/turing.mjs');
  await writeFile(outBin, emitted.startsWith('#!') ? emitted : `#!/usr/bin/env node\n${emitted}`);
  await chmod(outBin, 0o755);

  await cp(streamDir, join(outDir, 'dist-stream'), { recursive: true });
  await makeWritable(join(outDir, 'dist-stream'));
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
    moduleCount: internalModules.size,
    dependencies,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const reuse = process.argv.includes('--reuse-stream');
  const result = await buildCliPackage({ reuseExistingStream: reuse });
  console.log(
    `Built turing-draw@${result.version} in ${relative(ROOT, result.outDir)} (${result.moduleCount} modules bundled, deps: ${Object.keys(result.dependencies).join(', ') || 'none'}).`,
  );
}
