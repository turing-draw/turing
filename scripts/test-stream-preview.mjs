import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';
import { createStreamPreviewHandler, EMBED_ANY_SITE } from '../worker/stream-preview-handler.mjs';
import { checkStreamAssetDirectory } from './build-stream-preview.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(await readFile(join(root, 'wrangler.stream-preview.jsonc'), 'utf8'));
assert.equal(config.name, 'turing-stream-preview');
assert.notEqual(config.name, JSON.parse(await readFile(join(root, 'wrangler.jsonc'), 'utf8')).name);
assert.equal(config.main, 'worker/stream-index.mjs');
assert.deepEqual(config.compatibility_flags, ['enable_request_signal'], 'DO SSE disconnects must reach the existing request.signal cleanup');
assert.equal(config.assets.directory, './dist-stream');
assert.ok(config.assets.run_worker_first.includes('/api/*'));
assert.ok(config.assets.run_worker_first.includes('/_data/*'));
assert.equal(config.workers_dev, false); assert.equal(config.preview_urls, false);
for (const key of ['kv_namespaces', 'd1_databases', 'r2_buckets', 'routes', 'route', 'account_id']) assert.equal(key in config, false, `${key} must not default to an existing cloud resource`);
assert.deepEqual(config.durable_objects.bindings, [{ name: 'STREAM_RELAYS', class_name: 'CourseStreamRelay' }]);
assert.deepEqual(config.migrations, [{ tag: 'stream-relay-v1', new_sqlite_classes: ['CourseStreamRelay'] }]);
assert.equal(config.vars.STREAM_OWNER_ID, '');
assert.deepEqual(JSON.parse(config.vars.STREAM_IDS_JSON), []);
assert.deepEqual(Object.keys(config.vars).sort(), ['STREAM_IDS_JSON', 'STREAM_OWNER_ID'], 'Only non-secret public scope belongs in the config template');

let assetReads = 0;
const env = { ...config.vars, ASSETS: { fetch: async () => { assetReads++; return new Response('<html>Empty application shell</html>'); } },
  SESSIONS: { get() { assert.fail('Stream preview must never read old course KV'); } } };
const handler = createStreamPreviewHandler();
const req = (path, method = 'GET') => new Request(`https://isolated.example${path}`, { method });
for (const path of ['/api', '/api/events', '/api/rev', '/api/session/current', '/api/sessions', '/api/health', '/api/unknown']) {
  const response = await handler(req(path), env); assert.equal(response.status, 404); assert.equal(response.headers.get('cache-control'), 'no-store');
}
for (const path of ['/_data', '/_data/current.json', '/_data%2Fcurrent.json']) assert.equal((await handler(req(path), env)).status, 404);
assert.equal(assetReads, 0, 'APIs and course data cannot fall through to SPA assets');
assert.equal((await handler(req('/api/streams/course/context'), env)).status, 503, 'empty config fails closed');
const configured = { ...env, STREAM_OWNER_ID: 'public-owner', STREAM_IDS_JSON: '["course"]' };
const context = await handler(req('/api/streams/course/context'), configured);
assert.equal(context.status, 200);
assert.deepEqual(await context.json(), { ok: true, schemaVersion: 1, ownerId: 'public-owner', streamId: 'course', permissions: { read: true, publish: false } });
assert.equal((await handler(req('/api/streams/course/publish', 'POST'), configured)).status, 503, 'Unconfigured key closes writes, not public reading');
assert.equal((await handler(req('/api/streams/unknown/context'), configured)).status, 404);
const publishing = { ...configured, STREAM_PUBLISH_KEY: 'synthetic-preview-publishing-key-only' };
assert.equal((await handler(req('/api/streams/course/publish', 'POST'), publishing)).status, 401, 'Public page access does not grant publishing');
assert.equal(assetReads, 0);
const shell = await handler(req('/'), env); assert.equal(shell.status, 200);
// 2026-11-13：允许任意网站 iframe 嵌入，页面既不发 X-Frame-Options 也不发 frame-ancestors。
assert.equal(EMBED_ANY_SITE, true);
assert.equal(shell.headers.get('x-frame-options'), null, 'pages may be framed by any site');
assert.equal(shell.headers.get('content-security-policy'), null, 'no frame-ancestors restriction'); assert.equal(assetReads, 1);
const framed = await createStreamPreviewHandler()(req('/'), { ...env, ASSETS: { fetch: async () => new Response('x', { headers: {
  'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" } }) } });
assert.equal(framed.headers.get('x-frame-options'), null, 'an upstream DENY is dropped');
assert.equal(framed.headers.get('content-security-policy'), "default-src 'self'", 'an upstream frame-ancestors is dropped, other directives kept');
const onlyFrame = await createStreamPreviewHandler()(req('/'), { ...env, ASSETS: { fetch: async () => new Response('x', { headers: { 'content-security-policy': "frame-ancestors 'self'" } }) } });
assert.equal(onlyFrame.headers.get('content-security-policy'), null);
// public/_headers serves pages and assets directly (run_worker_first only covers /api and /_data) and must agree.
const rules = await readFile(join(root, 'public/_headers'), 'utf8');
assert.doesNotMatch(rules, /frame-ancestors/i);
assert.doesNotMatch(rules, /X-Frame-Options/i);
assert.equal((await handler(req('/', 'POST'), env)).status, 405);
assert.equal((await handler(req('/'), {})).status, 503);
const eventResponse = new Response('event: turing-stream\ndata: {}\n\n', { headers: { 'content-type': 'text/event-stream' } });
assert.equal(await createStreamPreviewHandler({ routeStream: async () => eventResponse })(req('/api/streams/course/events'), env), eventResponse, 'stream response is passed through, not buffered');

const temp = await mkdtemp(join(tmpdir(), 'turing-stream-preview-test-'));
try {
  await writeFile(join(temp, 'index.html'), '<html>Fixture</html>');
  await checkStreamAssetDirectory(temp);
  await mkdir(join(temp, '_data'));
  await assert.rejects(checkStreamAssetDirectory(temp), /must not contain exported course data/);
  const bundle = join(temp, 'worker.mjs');
  await build({ input: join(root, config.main), platform: 'neutral', external: ['cloudflare:workers'], output: { file: bundle, format: 'es' } });
  const source = await readFile(bundle, 'utf8');
  assert.match(source, /CourseStreamRelay/);
  assert.match(source, /cloudflare:workers/);
  assert.doesNotMatch(source, /env\.SESSIONS|\/api\/session\/current|cloud-export/);
} finally { await rm(temp, { recursive: true, force: true }); }
console.log('PASS isolated stream preview: distinct non-secret config, no KV/legacy fallback, public context, fail-closed publishing, static shell, DO bundle, asset guard; not a runtime or deployment test');
