import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const secretMessage = '检测到疑似凭据、私钥或敏感文件；严禁将密钥、Token、JWT 或 .env/.dev.vars 提交到仓库。';

const FORBIDDEN_FILES = /^(?:\.env(?:\..+)?|\.dev\.vars(?:\..+)?|.*\.(?:key|pem|p12|pfx))$/i;
const SAFE_ENV_EXAMPLE = /^\.(?:env|dev\.vars)\.(?:example|sample|template)$/i;
const TEST_FILE = /^(?:scripts\/test-.*\.mjs|scripts\/fixtures\/)/;

const PATTERNS = [
  { name: 'private-key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'github-pat', re: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/ },
  { name: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'api-key', re: /\bsk-(?:proj|ant)-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, skipTests: true },
];

export function checkSecrets(source, file = '') {
  const hits = [];
  const name = basename(file);
  if (name && FORBIDDEN_FILES.test(name) && !SAFE_ENV_EXAMPLE.test(name)) {
    hits.push({ line: 1, rule: 'forbidden-filename', message: secretMessage });
  }
  const isTest = TEST_FILE.test(file);
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const pattern of PATTERNS) {
      if (pattern.skipTests && isTest) continue;
      if (pattern.re.test(line)) {
        hits.push({ line: i + 1, rule: pattern.name, message: secretMessage });
      }
    }
  }
  return hits;
}

export async function trackedFiles() {
  const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout
    .split('\0')
    .filter(Boolean)
    .filter(file => existsSync(file) && !lstatSync(file).isSymbolicLink())
    .filter(file => !/\.(?:png|jpg|jpeg|gif|webp|ico|woff2?|ttf|otf|pdf|zip|gz|tgz|mp4|webm)$/i.test(file))
    .filter(file => !file.startsWith('dist/') && !file.startsWith('dist-stream/') && !file.startsWith('dist-cli/') && !file.startsWith('node_modules/'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2).filter(file => existsSync(file) && !lstatSync(file).isSymbolicLink());
  const targets = files.length ? files : await trackedFiles();
  const errors = targets.flatMap(file => {
    const text = readFileSync(file, 'utf8');
    return checkSecrets(text, file).map(hit => `${file}:${hit.line} [${hit.rule}]: ${hit.message}`);
  });
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`PASS no secrets (${targets.length} files)`);
  }
}
