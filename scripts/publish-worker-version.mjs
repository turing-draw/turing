import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = 'wrangler.stream-production.jsonc';
const dryRun = process.argv.includes('--dry-run');
const versionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function run(args, extraEnv = {}) {
  const result = spawnSync('pnpm', ['exec', 'wrangler', ...args], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', ...extraEnv },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const check = spawnSync(process.execPath, ['scripts/check-deploy-target.mjs', 'production'], {
  cwd: root,
  stdio: 'inherit',
});
if (check.status !== 0) process.exit(check.status ?? 1);

const uploadArgs = ['versions', 'upload', '--config', config, '--keep-vars'];
if (dryRun) {
  run([...uploadArgs, '--dry-run']);
  console.log('publish-worker-version: dry-run did not upload or assign traffic');
  process.exit(0);
}

const directory = mkdtempSync(join(tmpdir(), 'turing-wrangler-output-'));
const outputPath = join(directory, 'wrangler-output.json');
try {
  run(uploadArgs, { WRANGLER_OUTPUT_FILE_PATH: outputPath });
  const entries = readFileSync(outputPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const uploaded = [...entries].reverse().find((entry) => entry.type === 'version-upload');
  const versionId = uploaded?.version_id;
  if (!versionIdPattern.test(versionId ?? '')) {
    console.error('publish-worker-version: versions upload did not record a version id');
    process.exit(1);
  }
  run(['versions', 'deploy', `${versionId}@100%`, '--config', config, '--yes']);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
