import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const pinnedWrangler = '4.158.0';
const file = 'wrangler.stream-production.jsonc';
const branch = 'main';
const name = 'turing-stream-production';
const forbidden = [
  'turing-ch1-preview',
  'turing-stream-preview',
  '00000000000000000000000000000b02',
  '00000000000000000000000000000b01',
  '00000000000000000000000000000d01',
  '00000000000000000000000000000c01',
];

function fail(message) {
  console.error(`deploy-target: ${message}`);
  process.exit(1);
}

if (process.argv[2] && process.argv[2] !== 'production') {
  fail('this branch only checks the production stream config');
}

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
if (pkg.devDependencies?.wrangler !== pinnedWrangler) {
  fail(`package.json must pin wrangler ${pinnedWrangler}`);
}
if (pkg.scripts?.['deploy:ch1-preview']) fail('production branch must not define the preview deploy script');
const deployScript = pkg.scripts?.['deploy:stream-production'] ?? '';
if (!deployScript.includes('scripts/publish-worker-version.mjs') || deployScript.includes('wrangler deploy')) {
  fail('deploy:stream-production must call scripts/publish-worker-version.mjs and must not call wrangler deploy');
}
const publisher = await readFile(join(root, 'scripts/publish-worker-version.mjs'), 'utf8');
if (!publisher.includes("'versions', 'upload'") || !publisher.includes("'versions', 'deploy'")) {
  fail('publisher must upload a version and then deploy that version');
}
if (/wrangler['"],\s*'deploy'/.test(publisher)) fail('publisher must not invoke wrangler deploy');

const installed = JSON.parse(await readFile(join(root, 'node_modules/wrangler/package.json'), 'utf8'));
if (installed.version !== pinnedWrangler) fail(`installed wrangler ${installed.version} is not ${pinnedWrangler}`);
const cli = await readFile(join(root, 'node_modules/wrangler/wrangler-dist/cli.js'), 'utf8');
if (!cli.includes('observability: worker.observability ?? { enabled: false }')) {
  fail('pinned wrangler no longer contains the reviewed wrangler deploy observability patch');
}
if (!cli.includes('// logpush and observability are non-versioned settings') || !cli.includes('observability: void 0')) {
  fail('pinned wrangler versions upload no longer omits observability');
}
if (!cli.includes('No non-versioned settings to sync. Skipping...')) {
  fail('pinned wrangler versions deploy no longer skips omitted non-versioned settings');
}

const raw = await readFile(join(root, file), 'utf8');
for (const needle of forbidden) if (raw.includes(needle)) fail(`${file} contains forbidden marker ${needle}`);
const config = JSON.parse(raw);
for (const key of ['account_id', 'routes', 'route', 'observability', 'logpush', 'tail_consumers', 'env', 'd1_databases', 'r2_buckets', 'unsafe', 'kv_namespaces']) {
  if (key in config) fail(`${file} must not set ${key}`);
}
if (config.name !== name) fail(`${file} name is ${config.name}`);
if (config.keep_vars !== true) fail('keep_vars must be true');
if (config.workers_dev !== true || config.preview_urls !== false) fail('subdomain flags drifted');
// 根目录 wrangler.jsonc 是裸 `wrangler deploy` / `wrangler preview` 的默认配置：顶层必须和正式配置一致，
// 不能再指向已删除的旧 Worker（turing / turing-stream-preview / turing-ch1-preview）或旧 KV。
const rootRaw = await readFile(join(root, 'wrangler.jsonc'), 'utf8');
for (const needle of forbidden) if (rootRaw.includes(needle)) fail(`wrangler.jsonc contains forbidden marker ${needle}`);
const { previews, ...rootTop } = JSON.parse(rootRaw);
if (JSON.stringify(rootTop) !== JSON.stringify(config)) fail('wrangler.jsonc top level must match the production stream config');
if (!previews || typeof previews !== 'object') fail('wrangler.jsonc must keep a previews block for wrangler preview');
if (previews.vars?.STREAM_OWNER_ID === config.vars.STREAM_OWNER_ID) fail('previews must not reuse the production stream owner');
if (previews.durable_objects?.bindings?.some(binding => binding.script_name)) fail('previews must not bind another Worker\'s Durable Object');
if (config.main !== 'worker/stream-index.mjs') fail('production main must be the stream entry');
if (config.compatibility_date !== '2026-11-01') fail('compatibility_date drifted');
if (JSON.stringify(config.compatibility_flags) !== JSON.stringify(['enable_request_signal'])) fail('compatibility flag drifted');
if (config.assets?.directory !== './dist-stream' || config.assets.binding !== 'ASSETS' || config.assets.not_found_handling !== 'single-page-application') fail('assets drifted');
if (JSON.stringify(config.assets.run_worker_first) !== JSON.stringify(['/api', '/api/*', '/_data', '/_data/*'])) fail('run_worker_first drifted');
if (JSON.stringify(config.durable_objects) !== JSON.stringify({ bindings: [{ name: 'STREAM_RELAYS', class_name: 'CourseStreamRelay' }] })) fail('DO binding drifted');
if (JSON.stringify(config.migrations) !== JSON.stringify([{ tag: 'stream-relay-v1', new_sqlite_classes: ['CourseStreamRelay'] }])) {
  fail('migrations must stay the single already-applied stream-relay-v1 tag');
}
if (JSON.stringify(config.vars) !== JSON.stringify({ STREAM_OWNER_ID: 'turing-production', STREAM_IDS_JSON: '["default","dealer-router"]' })) fail('non-secret vars drifted');
if (JSON.stringify(config.secrets) !== JSON.stringify({ required: ['STREAM_PUBLISH_KEY'] })) fail('secret requirement must be the name only');

const ciBranch = process.env.WORKERS_CI_BRANCH;
if (process.env.WORKERS_CI === '1' || ciBranch) {
  if (ciBranch !== branch) fail(`WORKERS_CI_BRANCH must be ${branch}, got ${ciBranch ?? '(unset)'}`);
}
const override = process.env.WRANGLER_CI_OVERRIDE_NAME;
if (override && override !== name) fail(`WRANGLER_CI_OVERRIDE_NAME ${override} would retarget ${name}`);
console.log(`deploy-target: production ${file} -> ${name} on ${branch}; wrangler ${pinnedWrangler}`);
