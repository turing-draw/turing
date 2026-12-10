import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/utils';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const LIB_DIR = join(ROOT, 'src/lib');

function collectPatternNames(pattern, out) {
  if (!pattern) return;
  if (pattern.type === 'Identifier') { out.add(pattern.name); return; }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties ?? []) {
      collectPatternNames(prop.type === 'RestElement' ? prop.argument : prop.value, out);
    }
  } else if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements ?? []) collectPatternNames(el, out);
  } else if (pattern.type === 'AssignmentPattern') {
    collectPatternNames(pattern.left, out);
  } else if (pattern.type === 'RestElement') {
    collectPatternNames(pattern.argument, out);
  }
}

function runtimeExports(filePath, source) {
  const parsed = parseSync(filePath, source);
  const names = new Set();
  for (const stmt of parsed.program.body) {
    if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.exportKind === 'type') continue;
      if (stmt.declaration) {
        const d = stmt.declaration;
        if (['TSInterfaceDeclaration', 'TSTypeAliasDeclaration', 'TSModuleDeclaration'].includes(d.type)) continue;
        if (d.id?.name) names.add(d.id.name);
        if (d.type === 'VariableDeclaration') {
          for (const decl of d.declarations ?? []) collectPatternNames(decl.id, names);
        }
      }
      for (const spec of stmt.specifiers ?? []) {
        if (spec.exportKind === 'type') continue;
        const exported = spec.exported?.name ?? spec.exported?.value;
        if (exported) names.add(exported);
      }
    } else if (stmt.type === 'ExportAllDeclaration') {
      if (stmt.exportKind === 'type') continue;
      if (stmt.exported) {
        const exported = stmt.exported.name ?? stmt.exported.value;
        if (exported) names.add(exported);
      } else {
        names.add(`*:${stmt.source?.value ?? ''}`);
      }
    } else if (stmt.type === 'ExportDefaultDeclaration') {
      names.add('default');
    }
  }
  return names;
}

export function checkDtsParity(dir = LIB_DIR) {
  const entries = readdirSync(dir).sort();
  const mjsFiles = entries.filter(f => f.endsWith('.mjs'));
  const dtsFiles = new Set(entries.filter(f => f.endsWith('.d.mts')));
  const errors = [];

  for (const mjs of mjsFiles) {
    const base = mjs.slice(0, -4);
    const dts = `${base}.d.mts`;
    const mjsPath = join(dir, mjs);
    const dtsPath = join(dir, dts);
    if (!existsSync(dtsPath)) {
      errors.push(`src/lib/${mjs}: 缺少同名类型声明 src/lib/${dts}`);
      continue;
    }
    dtsFiles.delete(dts);
    const impl = runtimeExports(mjsPath, readFileSync(mjsPath, 'utf8'));
    const decl = runtimeExports(dtsPath, readFileSync(dtsPath, 'utf8'));
    const missingInDts = [...impl].filter(n => !decl.has(n)).sort();
    const extraInDts = [...decl].filter(n => !impl.has(n)).sort();
    if (missingInDts.length) {
      errors.push(`src/lib/${dts}: 漏声明导出 ${missingInDts.join(', ')}`);
    }
    if (extraInDts.length) {
      errors.push(`src/lib/${dts}: 声明了实现中不存在的导出 ${extraInDts.join(', ')}`);
    }
  }

  for (const orphan of [...dtsFiles].sort()) {
    errors.push(`src/lib/${orphan}: 存在无对应 .mjs 实现的孤立 .d.mts`);
  }

  return { checked: mjsFiles.length, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { checked, errors } = checkDtsParity();
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`PASS dts-parity: ${checked} src/lib/*.mjs <-> *.d.mts pairs match 1:1`);
  }
}
